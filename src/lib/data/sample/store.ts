import { joinNames, t } from "@/i18n";
import { DRAWN_FIELD_VALUE, hasDrawingInk, type DrawnAdoption, type DrawingInput } from "@/lib/domain/drawn-signature";
import {
  validateFieldTextForPdf,
  validatePrintableNameForPdf,
} from "@/lib/pdf/fit";
import {
  getAutoFilledSignerValue,
  getInitials,
  isAgreementVisibleToMember,
  isFieldValueFilled,
  isReadOnlySignerField,
  normalizeDraftFields,
  normalizeDraftSigners,
  normalizeEmail,
  summarizeAgreementState,
  validateDraftBeforeSend,
} from "../../domain/rules";
import type {
  AgreementsRepository,
  InwitnessDataStore,
  MemberRepository,
  SigningRepository,
} from "../interfaces";
import type {
  Agreement,
  AgreementDocument,
  AgreementField,
  AgreementSigner,
  AgreementView,
  AgreementViewCounts,
  CreateDraftInput,
  Member,
  Organization,
  PeerSignerSummary,
  SampleDocumentPreset,
  SampleDocumentPresetId,
  SampleWorkspaceId,
  SampleWorkspaceOption,
  SignatureStyle,
  SigningAccess,
  SigningFieldSave,
  SigningSession,
  SigningSessionLookup,
  UpdateDraftInput,
  UploadDocumentInput,
} from "../types";
import {
  SAMPLE_DOCUMENT_PRESETS,
  SAMPLE_DOCUMENT_PRESET_STORAGE,
  DEMO_NAME_FIELD_ID,
  createInitialSampleDocumentRegistry,
  createInitialSampleTokenRegistry,
  createInitialSampleWorkspaces,
  createStandaloneSigningSeeds,
  type SampleTokenEntry,
  type SampleWorkspaceSeed,
  type StandaloneSigningSeed,
  type StoredDocumentRecord,
} from "./fixtures";
import {
  clearStoredPdfBytes,
  loadStoredPdfBytes,
  saveStoredPdfBytes,
} from "./pdf-storage";

const STORAGE_KEY = "inwitness-phase1a-sample-v4";
const ACTIVE_WORKSPACE_KEY = "inwitness-phase1a-workspace-v4";
const SIGNING_DRAFT_KEY_PREFIX = "inwitness-phase1a-signing-draft-v4-";

interface PersistedDatabase {
  workspaces: Record<SampleWorkspaceId, SampleWorkspaceSeed>;
  standaloneSigning: StandaloneSigningSeed[];
  signerTokens: Record<string, SampleTokenEntry>;
  documents: Record<string, StoredDocumentRecord>;
}

interface PersistedSigningDraft {
  values: Record<string, string | boolean>;
  adoptedStyle?: SignatureStyle;
  drawnAdoption?: DrawnAdoption;
  updatedAt: string;
}

type SampleAgreementWithDrawings = Agreement & { committedDrawings?: Record<string, DrawnAdoption> };

function sampleCommittedField(agreement: SampleAgreementWithDrawings, field: AgreementField): AgreementField {
  if (!field.filledAt || field.value !== DRAWN_FIELD_VALUE ||
      (field.type !== "signature" && field.type !== "initials")) return field;
  const mark = agreement.committedDrawings?.[field.signerId]?.[field.type];
  return mark ? { ...field, committedStrokes: mark.strokes } : field;
}

async function sampleMark(input: DrawingInput) {
  const { strokes, pointerType } = input;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(strokes)));
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { strokes, pointerType, sha256 };
}

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeCode(seedCount: number): string {
  const suffix = String(1000 + seedCount * 137).slice(-4);
  return `AGR-1A${suffix.slice(0, 2)}-${suffix}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function makeDraftKey(agreementId: string, signerId: string): string {
  return `${agreementId}:${signerId}`;
}

function toPublicDocument(record: StoredDocumentRecord): AgreementDocument {
  return {
    id: record.id,
    fileName: record.fileName,
    originalFileName: record.originalFileName,
    pageCount: record.pageCount,
    fileSizeLabel: record.fileSizeLabel,
    sha256: record.sha256,
  };
}

/**
 * Generates an independently random 128-bit base64url bearer token (22 chars),
 * never derived from agreementId or signerId (AGENTS.md § 2.6).
 */
export function generateRandomBearerToken(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function generateUniqueId(prefix: string): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}-${hex}`;
}

function createSeedDatabase(signingDemo = false): PersistedDatabase {
  return {
    workspaces: createInitialSampleWorkspaces(),
    standaloneSigning: createStandaloneSigningSeeds(signingDemo),
    signerTokens: createInitialSampleTokenRegistry(),
    documents: createInitialSampleDocumentRegistry(signingDemo),
  };
}

export interface CreateSampleStoreOptions {
  initialWorkspace?: SampleWorkspaceId;
  persist?: boolean;
  signingDemo?: boolean;
}

export function createSampleDataStore(
  options: CreateSampleStoreOptions = {}
): InwitnessDataStore {
  const persist = !options.signingDemo && (options.persist ?? typeof window !== "undefined");
  const listeners = new Set<() => void>();
  let version = 0;

  // Per-signer in-progress drafts kept strictly isolated from committed agreement state.
  const inMemoryDrafts = new Map<string, PersistedSigningDraft>();

  let activeWorkspace: SampleWorkspaceId = options.initialWorkspace ?? "brightline";
  if (
    !options.initialWorkspace &&
    persist &&
    typeof window !== "undefined"
  ) {
    try {
      const savedWs = window.localStorage.getItem(ACTIVE_WORKSPACE_KEY);
      if (savedWs === "brightline" || savedWs === "first-run") {
        activeWorkspace = savedWs;
      }
    } catch {
      // Ignore storage read errors.
    }
  }

  let db: PersistedDatabase = createSeedDatabase(options.signingDemo);

  /**
   * Reads the freshest persisted database snapshot from localStorage (in persist mode)
   * so concurrent browser tabs never overwrite each other's mutations.
   */
  function readFreshDb(): PersistedDatabase {
    if (!persist || typeof window === "undefined") {
      return db;
    }
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return db;
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      if (
        parsed &&
        parsed.workspaces &&
        parsed.workspaces.brightline &&
        parsed.workspaces["first-run"]
      ) {
        const initialStandalone = createStandaloneSigningSeeds();
        const persistedStandalone = parsed.standaloneSigning ?? [];
        const persistedStandaloneIds = new Set(
          persistedStandalone.map((entry) => entry.agreement.id)
        );
        const mergedStandalone = [
          ...persistedStandalone,
          ...initialStandalone.filter(
            (entry) => !persistedStandaloneIds.has(entry.agreement.id)
          ),
        ];

        db = {
          workspaces: parsed.workspaces,
          standaloneSigning: mergedStandalone,
          signerTokens: {
            ...createInitialSampleTokenRegistry(),
            ...(parsed.signerTokens ?? {}),
          },
          documents: {
            ...createInitialSampleDocumentRegistry(),
            ...(parsed.documents ?? {}),
          },
        };
      }
    } catch {
      // Ignore corrupt storage and keep current database.
    }
    return db;
  }

  function writeDb(nextDb: PersistedDatabase): void {
    db = nextDb;
    if (!persist || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch {
      // Ignore quota errors in restricted browsers.
    }
  }

  function emitChange(): void {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  }

  /**
   * Transactional read-modify-write: reads fresh state, executes a single scoped
   * mutation, writes back, and notifies listeners (matching Phase 1b DB transactions).
   */
  function runTransaction<T>(mutator: (current: PersistedDatabase) => T): T {
    const fresh = readFreshDb();
    const result = mutator(fresh);
    writeDb(fresh);
    emitChange();
    return result;
  }

  // Hydrate once on startup so reads immediately reflect existing browser state.
  readFreshDb();

  function currentSeed(current: PersistedDatabase): SampleWorkspaceSeed {
    return current.workspaces[activeWorkspace];
  }

  function visibleAgreementsForActiveWorkspace(
    current: PersistedDatabase
  ): Agreement[] {
    const seed = currentSeed(current);
    return seed.agreements.filter((agreement) =>
      isAgreementVisibleToMember(
        agreement,
        seed.organization.id,
        seed.member.email
      )
    );
  }

  function authorizeDocumentForOrg(
    current: PersistedDatabase,
    documentId: string,
    orgId: string
  ): StoredDocumentRecord {
    const record = current.documents[documentId];
    if (!record || record.orgId !== orgId) {
      throw new Error("Document not found in active organization");
    }
    return record;
  }

  function registerOrgSampleDocument(
    current: PersistedDatabase,
    orgId: string,
    presetId: SampleDocumentPresetId
  ): StoredDocumentRecord {
    const spec = SAMPLE_DOCUMENT_PRESET_STORAGE[presetId];
    const id = generateUniqueId(`doc-sample-${presetId}`);
    const record: StoredDocumentRecord = {
      id,
      orgId,
      storageRef: spec.storageRef,
      fileName: spec.fileName,
      pageCount: spec.pageCount,
      fileSizeLabel: spec.fileSizeLabel,
    };
    current.documents[id] = record;
    return record;
  }

  function readSigningDraft(
    agreementId: string,
    signerId: string
  ): PersistedSigningDraft | null {
    const key = makeDraftKey(agreementId, signerId);
    if (persist && typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(
          `${SIGNING_DRAFT_KEY_PREFIX}${key}`
        );
        if (raw) {
          const parsed = JSON.parse(raw) as PersistedSigningDraft;
          if (parsed && typeof parsed === "object" && parsed.values) {
            inMemoryDrafts.set(key, parsed);
            return cloneState(parsed);
          }
        } else {
          inMemoryDrafts.delete(key);
          return null;
        }
      } catch {
        // Fall back to in-memory cache.
      }
    }
    const cached = inMemoryDrafts.get(key);
    return cached ? cloneState(cached) : null;
  }

  function writeSigningDraft(
    agreementId: string,
    signerId: string,
    draft: PersistedSigningDraft
  ): void {
    const key = makeDraftKey(agreementId, signerId);
    const snapshot = cloneState(draft);
    inMemoryDrafts.set(key, snapshot);
    if (!persist || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        `${SIGNING_DRAFT_KEY_PREFIX}${key}`,
        JSON.stringify(snapshot)
      );
    } catch {
      // Ignore storage errors.
    }
  }

  function clearSigningDraft(agreementId: string, signerId: string): void {
    const key = makeDraftKey(agreementId, signerId);
    inMemoryDrafts.delete(key);
    if (!persist || typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(`${SIGNING_DRAFT_KEY_PREFIX}${key}`);
    } catch {
      // Ignore storage errors.
    }
  }

  function findAgreementByIdAcrossAll(
    current: PersistedDatabase,
    agreementId: string
  ): {
    organization: Organization;
    member?: Member;
    agreement: Agreement;
  } | null {
    for (const seed of Object.values(current.workspaces)) {
      const agreement = seed.agreements.find((a) => a.id === agreementId);
      if (agreement) {
        return {
          organization: seed.organization,
          member: seed.member,
          agreement,
        };
      }
    }
    for (const standalone of current.standaloneSigning) {
      if (standalone.agreement.id === agreementId) {
        return {
          organization: standalone.organization,
          agreement: standalone.agreement,
        };
      }
    }
    return null;
  }

  function resolveSigningAccess(
    current: PersistedDatabase,
    access: SigningAccess
  ): {
    organization: Organization;
    member?: Member;
    agreement: Agreement;
    signer: AgreementSigner;
  } | null {
    if (access.kind === "token") {
      const entry = current.signerTokens[access.token];
      if (!entry) return null;
      const found = findAgreementByIdAcrossAll(current, entry.agreementId);
      if (!found || found.agreement.status === "draft") return null;
      const signer = found.agreement.signers.find(
        (s) => s.id === entry.signerId
      );
      if (!signer) return null;
      return {
        organization: found.organization,
        member: found.member,
        agreement: found.agreement,
        signer,
      };
    }

    // Member identity access: strictly scoped to the active organization and member email.
    const seed = currentSeed(current);
    const agreement =
      seed.agreements.find(
        (a) =>
          a.id === access.agreementId &&
          a.orgId === seed.organization.id &&
          a.status !== "draft"
      ) ??
      current.standaloneSigning.find(
        (s) =>
          s.agreement.id === access.agreementId &&
          s.agreement.orgId === seed.organization.id &&
          s.agreement.status !== "draft"
      )?.agreement;

    if (!agreement) return null;
    const signer = agreement.signers.find(
      (s) => normalizeEmail(s.email) === normalizeEmail(seed.member.email)
    );
    if (!signer) return null;
    return {
      organization: seed.organization,
      member: seed.member,
      agreement,
      signer,
    };
  }

  function resolveMemberSavedStyle(match: {
    member?: Member;
    signer: AgreementSigner;
  }): SignatureStyle | null {
    if (!match.signer.isOrgMember) return null;
    if (
      match.member &&
      normalizeEmail(match.member.email) === normalizeEmail(match.signer.email)
    ) {
      return match.member.savedSignatureStyle;
    }
    if (normalizeEmail(match.signer.email) === "tomasz@brightline.example") {
      return "serif";
    }
    return null;
  }

  function buildSignerMyFields(
    agreement: Agreement,
    signer: AgreementSigner,
    draft: PersistedSigningDraft | null
  ): { fields: AgreementField[]; restoredAny: boolean } {
    let restoredAny = false;
    const fields = agreement.fields
      .filter((f) => f.signerId === signer.id)
      .map((field) => {
        const copy = cloneState(field);
        const autoVal = getAutoFilledSignerValue(copy.type, signer);
        if (autoVal !== undefined) {
          // Read-only identity fields always reflect what the sender entered.
          copy.value = autoVal;
          return copy;
        }
        if (signer.status !== "signed") {
          // Before this signer commits, values come strictly from their own session draft.
          delete copy.value;
          delete copy.filledAt;
          if (
            draft &&
            Object.prototype.hasOwnProperty.call(draft.values, copy.id)
          ) {
            copy.value = draft.values[copy.id];
            restoredAny = true;
          }
        }
        return copy;
      });

    return { fields, restoredAny };
  }

  function buildSessionObject(
    match: {
      organization: Organization;
      member?: Member;
      agreement: Agreement;
      signer: AgreementSigner;
    },
    includeDraftRestoreFlag: boolean
  ): SigningSession {
    const draft =
      match.signer.status !== "signed"
        ? readSigningDraft(match.agreement.id, match.signer.id)
        : null;

    const { fields: myFields, restoredAny } = buildSignerMyFields(
      match.agreement,
      match.signer,
      draft
    );

    const committedSignerIds = new Set(
      match.agreement.signers
        .filter((s) => s.status === "signed")
        .map((s) => s.id)
    );

    // Strictly committed fields from other signers who have finished — never peer drafts.
    const otherCommittedFields = match.agreement.fields
      .filter(
        (field) =>
          field.signerId !== match.signer.id &&
          committedSignerIds.has(field.signerId) &&
          isFieldValueFilled(field)
      )
      .map((field) => cloneState(sampleCommittedField(match.agreement, field)));

    // Strictly non-sensitive peer summaries — zero tokens, zero peer emails, zero peer drafts.
    const peerSigners: PeerSignerSummary[] = match.agreement.signers.map(
      (s) => ({
        id: s.id,
        name: s.name,
        initials: s.initials,
        colorSlot: s.colorSlot,
        status: s.status,
        signedAt: s.signedAt,
        adoptedStyle: s.status === "signed" ? s.adoptedStyle : undefined,
      })
    );

    const signerCopy = cloneState(match.signer);
    if (match.signer.status !== "signed") {
      signerCopy.adoptedStyle = draft?.adoptedStyle;
    }

    const copyRecipientNames = match.agreement.copyRecipients
      .map((c) => c.name?.trim())
      .filter((name): name is string => Boolean(name));

    return {
      agreement: {
        id: match.agreement.id,
        code: match.agreement.code,
        title: match.agreement.title,
        status: match.agreement.status,
        isSample: match.agreement.isSample,
        senderName: match.agreement.senderName,
        senderFirstName: match.agreement.senderFirstName,
        senderEmail: match.agreement.senderEmail,
        document: cloneState(match.agreement.document),
        signers: peerSigners,
        copyRecipientNames,
      },
      organization: cloneState(match.organization),
      signer: signerCopy,
      myFields,
      otherCommittedFields,
      restoredDraftFields: includeDraftRestoreFlag && restoredAny,
      signerSavedStyle: resolveMemberSavedStyle(match),
      drawnAdoption: draft?.drawnAdoption,
      sampleCommittedDrawings: (match.agreement as SampleAgreementWithDrawings).committedDrawings,
    };
  }

  function registerTokensForAgreement(
    current: PersistedDatabase,
    agreement: Agreement
  ): void {
    for (const signer of agreement.signers) {
      const existing = Object.entries(current.signerTokens).find(
        ([, entry]) =>
          entry.agreementId === agreement.id && entry.signerId === signer.id
      );
      if (!existing) {
        let token = generateRandomBearerToken();
        while (current.signerTokens[token]) {
          token = generateRandomBearerToken();
        }
        current.signerTokens[token] = {
          agreementId: agreement.id,
          signerId: signer.id,
        };
      }
    }
  }

  const memberRepo: MemberRepository = {
    async getCurrentMember(): Promise<{
      member: Member;
      organization: Organization;
    }> {
      const current = readFreshDb();
      const seed = currentSeed(current);
      return {
        member: cloneState(seed.member),
        organization: cloneState(seed.organization),
      };
    },

    async saveSignatureStyle(style: SignatureStyle): Promise<Member> {
      return runTransaction((current) => {
        const seed = currentSeed(current);
        seed.member.savedSignatureStyle = style;
        seed.member.savedSignaturePickedAt = new Date().toISOString();
        return cloneState(seed.member);
      });
    },

    async renameOrganization(name: string): Promise<Organization> {
      const trimmed = name.trim();
      if (!trimmed) {
        throw new Error("Organization name cannot be empty");
      }
      return runTransaction((current) => {
        const seed = currentSeed(current);
        seed.organization.name = trimmed;
        seed.organization.initials = getInitials(trimmed);
        return cloneState(seed.organization);
      });
    },

    async listSampleWorkspaces(): Promise<SampleWorkspaceOption[]> {
      const current = readFreshDb();
      return (["brightline", "first-run"] as SampleWorkspaceId[]).map((id) => ({
        id,
        member: cloneState(current.workspaces[id].member),
        organization: cloneState(current.workspaces[id].organization),
      }));
    },

    getActiveSampleWorkspaceId(): SampleWorkspaceId {
      return activeWorkspace;
    },

    async switchSampleWorkspace(
      id: SampleWorkspaceId
    ): Promise<{ member: Member; organization: Organization }> {
      activeWorkspace = id;
      if (persist && typeof window !== "undefined") {
        try {
          window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
        } catch {
          // Ignore.
        }
      }
      const current = readFreshDb();
      emitChange();
      const seed = currentSeed(current);
      return {
        member: cloneState(seed.member),
        organization: cloneState(seed.organization),
      };
    },
  };

  const agreementsRepo: AgreementsRepository = {
    async listAgreements(filter?: {
      view?: AgreementView;
      query?: string;
    }): Promise<Agreement[]> {
      const current = readFreshDb();
      const seed = currentSeed(current);
      const view = filter?.view ?? "all";
      const query = (filter?.query ?? "").trim().toLowerCase();

      const visible = visibleAgreementsForActiveWorkspace(current);

      const byView = visible.filter((agreement) => {
        if (view === "all") return true;
        const summary = summarizeAgreementState(agreement, seed.member.email);
        return summary.bucket === view;
      });

      const byQuery = query
        ? byView.filter((agreement) => {
            const haystack = [
              agreement.title,
              agreement.code,
              agreement.senderName,
              agreement.senderEmail,
              ...agreement.signers.flatMap((s) => [s.name, s.email]),
              ...agreement.copyRecipients.flatMap((c) => [
                c.name ?? "",
                c.email,
              ]),
            ]
              .join(" ")
              .toLowerCase();
            return haystack.includes(query);
          })
        : byView;

      return cloneState(byQuery);
    },

    async getViewCounts(): Promise<AgreementViewCounts> {
      const current = readFreshDb();
      const seed = currentSeed(current);
      const visible = visibleAgreementsForActiveWorkspace(current).filter(
        (agreement) => agreement.status !== "draft"
      );
      const counts: AgreementViewCounts = {
        "needs-signature": 0,
        waiting: 0,
        completed: 0,
        drafts: 0,
        all: visible.length,
      };
      for (const agreement of visible) {
        const summary = summarizeAgreementState(agreement, seed.member.email);
        if (summary.bucket !== "all") counts[summary.bucket] += 1;
      }
      return counts;
    },

    async getAgreement(id: string): Promise<Agreement | null> {
      const current = readFreshDb();
      const seed = currentSeed(current);
      const found =
        seed.agreements.find(
          (agreement) =>
            agreement.id === id &&
            isAgreementVisibleToMember(
              agreement,
              seed.organization.id,
              seed.member.email
            )
        ) ??
        current.standaloneSigning.find(
          (entry) =>
            entry.agreement.id === id &&
            isAgreementVisibleToMember(
              entry.agreement,
              seed.organization.id,
              seed.member.email
            )
        )?.agreement;
      return found ? cloneState({ ...found, fields: found.fields.map((field) => sampleCommittedField(found, field)) }) : null;
    },

    async listSampleDocuments(): Promise<SampleDocumentPreset[]> {
      return cloneState([...SAMPLE_DOCUMENT_PRESETS]);
    },

    async createSampleDocument(
      presetId: SampleDocumentPresetId
    ): Promise<AgreementDocument> {
      return runTransaction((current) => {
        const seed = currentSeed(current);
        const record = registerOrgSampleDocument(
          current,
          seed.organization.id,
          presetId
        );
        return toPublicDocument(record);
      });
    },

    async uploadDocument(input: UploadDocumentInput): Promise<AgreementDocument> {
      const bytes = input.file ? new Uint8Array(await input.file.arrayBuffer()) : input.bytes;
      if (!bytes) throw new Error("Missing document");
      const { freezePdfDocument } = await import("@/lib/pdf/freeze");
      const frozen = await freezePdfDocument(bytes);
      const docId = generateUniqueId("doc-up");
      const storageRef = await saveStoredPdfBytes(docId, frozen.bytes, persist);

      return runTransaction((current) => {
        const seed = currentSeed(current);
        const record: StoredDocumentRecord = {
          id: docId,
          orgId: seed.organization.id,
          storageRef,
          fileName: input.fileName,
          originalFileName: input.originalFileName,
          pageCount: frozen.pageCount,
          fileSizeLabel: formatFileSize(frozen.bytes.byteLength),
          sha256: frozen.sha256,
        };
        current.documents[docId] = record;
        return toPublicDocument(record);
      });
    },

    async getDocumentBytes(documentId: string): Promise<Uint8Array | null> {
      const current = readFreshDb();
      const seed = currentSeed(current);
      const record = current.documents[documentId];
      // Strictly authorize document reads against the active organization.
      if (!record || record.orgId !== seed.organization.id) {
        return null;
      }
      return loadStoredPdfBytes(record.storageRef);
    },

    async createDraft(input: CreateDraftInput): Promise<Agreement> {
      return runTransaction((current) => {
        const seed = currentSeed(current);
        const docRecord = input.documentId
          ? authorizeDocumentForOrg(
              current,
              input.documentId,
              seed.organization.id
            )
          : registerOrgSampleDocument(
              current,
              seed.organization.id,
              "fernhill"
            );

        const now = new Date().toISOString();
        const id = generateUniqueId("agr-draft");
        const code = makeCode(seed.agreements.length + 1);
        const selfSigner: AgreementSigner = {
          id: generateUniqueId("sig-self"),
          name: seed.member.name,
          email: seed.member.email,
          initials: seed.member.initials,
          colorSlot: 1,
          isOrgMember: true,
          status: "waiting",
        };

        const draft: Agreement = {
          id,
          code,
          orgId: seed.organization.id,
          title: input.title,
          status: "draft",
          senderId: seed.member.id,
          senderName: seed.member.name,
          senderFirstName: seed.member.firstName,
          senderEmail: seed.member.email,
          createdAt: now,
          subject: input.subject ?? `${seed.member.name} sent you "${input.title}" to sign`,
          message: input.message ?? "",
          document: toPublicDocument(docRecord),
          signers:
            input.signers ? normalizeDraftSigners(input.signers) :
              input.selfOnly || seed.member.addSelfAsSignerByDefault ? [selfSigner] : [],
          copyRecipients: input.copyRecipients ?? [],
          fields: normalizeDraftFields(input.fields ?? []),
          events: [
            {
              id: `ev-${id}-created`,
              kind: "created",
              at: now,
              actorName: seed.member.name,
              detail: `Created by ${seed.member.name}`,
            },
          ],
        };

        seed.agreements.unshift(draft);
        return cloneState(draft);
      });
    },

    async updateDraft(
      id: string,
      patch: UpdateDraftInput
    ): Promise<Agreement> {
      return runTransaction((current) => {
        const seed = currentSeed(current);
        const target = seed.agreements.find(
          (agreement) =>
            agreement.id === id && agreement.orgId === seed.organization.id
        );
        if (!target) {
          throw new Error(`Agreement not found: ${id}`);
        }
        if (target.status !== "draft") {
          throw new Error("Sent agreements are frozen and cannot be modified");
        }

        let documentChanged = false;
        if (patch.documentId !== undefined) {
          const authorizedDoc = authorizeDocumentForOrg(
            current,
            patch.documentId,
            seed.organization.id
          );
          documentChanged = authorizedDoc.id !== target.document.id;
          target.document = toPublicDocument(authorizedDoc);
        }

        if (patch.title !== undefined) target.title = patch.title;
        if (patch.subject !== undefined) target.subject = patch.subject;
        if (patch.message !== undefined) target.message = patch.message;
        if (patch.signers !== undefined) {
          // Draft signers hold identity metadata only (strips any smuggled signing state).
          target.signers = normalizeDraftSigners(patch.signers);
        }
        if (patch.copyRecipients !== undefined) {
          target.copyRecipients = patch.copyRecipients;
        }

        if (patch.fields !== undefined) {
          // Draft fields hold definitions only (strips any smuggled value/filledAt, forces signature required).
          target.fields = normalizeDraftFields(patch.fields);
        } else if (documentChanged) {
          target.fields = [];
        }

        return cloneState(target);
      });
    },

    async sendAgreement(id: string): Promise<Agreement> {
      return runTransaction((current) => {
        const seed = currentSeed(current);
        const target = seed.agreements.find(
          (agreement) =>
            agreement.id === id && agreement.orgId === seed.organization.id
        );
        if (!target) {
          throw new Error(`Agreement not found: ${id}`);
        }

        // Refuse invalid state transition (completed -> waiting).
        if (target.status === "completed") {
          throw new Error("Completed agreements cannot be sent again");
        }

        // Idempotent when already waiting.
        if (target.status === "waiting") {
          return cloneState(target);
        }

        // Verify document belongs to this organization.
        authorizeDocumentForOrg(
          current,
          target.document.id,
          seed.organization.id
        );

        // Strip any client-smuggled signer state or field values before freezing.
        target.signers = normalizeDraftSigners(target.signers);
        target.fields = normalizeDraftFields(target.fields);

        const validation = validateDraftBeforeSend(target);
        if (!validation.ok) {
          throw new Error(validation.message);
        }

        // Auto-fill ONLY read-only signer identity fields from sender-entered details.
        const signerById = new Map(target.signers.map((s) => [s.id, s]));
        for (const field of target.fields) {
          const owner = signerById.get(field.signerId);
          if (!owner) continue;
          const autoVal = getAutoFilledSignerValue(field.type, owner);
          if (autoVal !== undefined) {
            field.value = autoVal;
          }
        }

        const now = new Date().toISOString();
        target.status = "waiting";
        target.sentAt = now;
        registerTokensForAgreement(current, target);

        const emailedSigners = target.signers.filter(
          (s) => normalizeEmail(s.email) !== normalizeEmail(seed.member.email)
        );
        target.events.push({
          id: `ev-${id}-sent-${target.events.length + 1}`,
          kind: "sent",
          at: now,
          actorName: seed.member.name,
          detail:
            emailedSigners.length > 0
              ? `Sent to ${joinNames(emailedSigners.map((s) => s.name))}`
              : "Ready for your signature (no invitation email sent)",
        });
        return cloneState(target);
      });
    },

    async createSelfSampleAgreement(): Promise<{ agreement: Agreement }> {
      return runTransaction((current) => {
        const seed = currentSeed(current);
        const now = new Date().toISOString();
        const existing = seed.agreements.find(
          (agreement) =>
            agreement.isSample &&
            agreement.orgId === seed.organization.id &&
            agreement.status === "waiting"
        );
        if (existing) {
          return { agreement: cloneState(existing) };
        }

        const id = `agr-sample-self-${seed.id}`;
        const signerId = `sig-sample-self-${seed.id}`;
        const docId = `doc-sample-self-${seed.id}`;
        const docRecord: StoredDocumentRecord = {
          id: docId,
          orgId: seed.organization.id,
          storageRef: "/samples/sample-practice-agreement.pdf",
          fileName: "Sample_Agreement.pdf",
          pageCount: 1,
          fileSizeLabel: "2 KB",
        };
        current.documents[docId] = docRecord;

        const sample: Agreement = {
          id,
          code: "AGR-SMPL-0001",
          orgId: seed.organization.id,
          title: "Sample agreement",
          status: "waiting",
          isSample: true,
          senderId: seed.member.id,
          senderName: seed.member.name,
          senderFirstName: seed.member.firstName,
          senderEmail: seed.member.email,
          createdAt: now,
          sentAt: now,
          subject: `${seed.member.name} sent you "Sample agreement" to sign`,
          message: "Practice agreement sent to yourself.",
          document: toPublicDocument(docRecord),
          signers: [
            {
              id: signerId,
              name: seed.member.name,
              email: seed.member.email,
              initials: seed.member.initials,
              colorSlot: 1,
              isOrgMember: true,
              status: "waiting",
            },
          ],
          copyRecipients: [],
          fields: [
            {
              id: `fld-${id}-sig`,
              type: "signature",
              signerId,
              required: true,
              rect: { page: 1, x: 56, y: 185, width: 210, height: 46 },
            },
            {
              id: `fld-${id}-date`,
              type: "date_signed",
              signerId,
              required: true,
              rect: { page: 1, x: 56, y: 96, width: 150, height: 28 },
            },
          ],
          events: [
            {
              id: `ev-${id}-created`,
              kind: "created",
              at: now,
              actorName: seed.member.name,
              detail: "Practice sample created",
            },
          ],
        };

        seed.agreements.unshift(sample);
        registerTokensForAgreement(current, sample);
        return { agreement: cloneState(sample) };
      });
    },

    async getSamplePreviewToken(
      agreementId: string,
      signerId: string
    ): Promise<string | null> {
      const current = readFreshDb();
      const seed = currentSeed(current);
      const agreement = seed.agreements.find(
        (a) =>
          a.id === agreementId &&
          isAgreementVisibleToMember(a, seed.organization.id, seed.member.email)
      );
      if (!agreement || agreement.status === "completed") return null;
      const signerExists = agreement.signers.some((s) => s.id === signerId);
      if (!signerExists) return null;

      const existing = Object.entries(current.signerTokens).find(
        ([, entry]) =>
          entry.agreementId === agreementId && entry.signerId === signerId
      );
      if (existing) return existing[0];

      return runTransaction((fresh) => {
        const freshAgreement = currentSeed(fresh).agreements.find(
          (a) => a.id === agreementId
        );
        if (!freshAgreement) return null;
        registerTokensForAgreement(fresh, freshAgreement);
        const created = Object.entries(fresh.signerTokens).find(
          ([, entry]) =>
            entry.agreementId === agreementId && entry.signerId === signerId
        );
        return created ? created[0] : null;
      });
    },

    async resetSampleData(): Promise<void> {
      inMemoryDrafts.clear();
      await clearStoredPdfBytes(persist);
      const freshSeed = createSeedDatabase(options.signingDemo);
      if (persist && typeof window !== "undefined") {
        try {
          window.localStorage.removeItem(STORAGE_KEY);
          const keysToRemove: string[] = [];
          for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);
            if (key && key.startsWith(SIGNING_DRAFT_KEY_PREFIX)) {
              keysToRemove.push(key);
            }
          }
          for (const key of keysToRemove) {
            window.localStorage.removeItem(key);
          }
        } catch {
          // Ignore.
        }
      }
      writeDb(freshSeed);
      emitChange();
    },
  };

  const signingRepo: SigningRepository = {
    async getSession(access: SigningAccess): Promise<SigningSessionLookup> {
      const current = readFreshDb();
      const match = resolveSigningAccess(current, access);
      if (!match) {
        return { state: "not-found" };
      }

      // AGENTS.md § 2.6: a signer's personal token stops working once the agreement is complete.
      if (access.kind === "token" && match.agreement.status === "completed") {
        return {
          state: "completed",
          agreementTitle: match.agreement.title,
          organization: cloneState(match.organization),
          completedAt: match.agreement.completedAt,
        };
      }

      return {
        state: "active",
        session: buildSessionObject(match, true),
      };
    },

    async getDocumentBytes(access: SigningAccess): Promise<Uint8Array | null> {
      const current = readFreshDb();
      const match = resolveSigningAccess(current, access);
      if (!match) return null;

      // Completed bearer tokens cannot fetch the document (AGENTS.md § 2.6).
      if (access.kind === "token" && match.agreement.status === "completed") {
        return null;
      }

      const record = current.documents[match.agreement.document.id];
      if (!record || record.orgId !== match.agreement.orgId) {
        return null;
      }
      return loadStoredPdfBytes(record.storageRef);
    },

    async recordConsent(access: SigningAccess): Promise<SigningSession> {
      return runTransaction((current) => {
        const match = resolveSigningAccess(current, access);
        if (!match) throw new Error("Signing session not found");
        if (match.agreement.status === "completed") {
          throw new Error("This agreement is complete");
        }
        if (match.agreement.status !== "waiting") {
          throw new Error("Agreement is not open for signing");
        }
        if (match.signer.status === "signed") {
          throw new Error("You have already signed this agreement");
        }

        // Idempotent if consent was already recorded.
        if (!match.signer.consentedAt) {
          const now = new Date().toISOString();
          if (!match.signer.openedAt) {
            match.signer.openedAt = now;
            if (match.signer.status === "waiting") {
              match.signer.status = "opened";
            }
          }
          match.signer.consentedAt = now;
          match.agreement.events.push({
            id: `ev-consent-${match.agreement.events.length + 1}`,
            kind: "consented",
            at: now,
            actorName: match.signer.name,
            detail: `${match.signer.name} agreed to sign electronically`,
          });
        }

        return buildSessionObject(match, false);
      });
    },

    async saveFieldValue(
      access: SigningAccess,
      fieldId: string,
      value: string | boolean
    ): Promise<SigningFieldSave> {
      return runTransaction((current) => {
        const match = resolveSigningAccess(current, access);
        if (!match) throw new Error("Signing session not found");
        if (match.agreement.status === "completed") {
          throw new Error("This agreement is complete");
        }
        if (match.agreement.status !== "waiting") {
          throw new Error("Agreement is not open for signing");
        }
        if (match.signer.status === "signed") {
          throw new Error("You have already signed this agreement");
        }
        if (!match.signer.consentedAt) {
          throw new Error("Consent is required before filling fields");
        }

        const field = match.agreement.fields.find(
          (f) => f.id === fieldId && f.signerId === match.signer.id
        );
        if (!field) throw new Error("Field not found for signer");

        if (isReadOnlySignerField(field.type)) {
          throw new Error(
            "This field is filled from what the sender entered and cannot be changed"
          );
        }

        if (field.type === "signature" || field.type === "initials") {
          throw new Error("Use signature adoption to fill signature fields");
        }

        let normalizedValue: string | boolean = value;
        if (field.type === "checkbox") {
          if (typeof value !== "boolean") {
            throw new Error("Checkbox fields require a boolean value");
          }
        } else {
          if (typeof value !== "string") {
            throw new Error("Text fields require a string value");
          }
          const trimmed = value.trim();
          const check = validateFieldTextForPdf(field, trimmed);
          if (!check.ok) {
            if (check.reason === "unsupported_chars") {
              throw new Error(
                `This value includes characters we can't print on the PDF (${check.chars.join(" ")}).`
              );
            }
            throw new Error("Too long for this field.");
          }
          normalizedValue = trimmed;
        }

        // Write strictly to this signer's isolated draft — never mutate committed agreement fields.
        const existingDraft = readSigningDraft(
          match.agreement.id,
          match.signer.id
        ) ?? {
          values: {},
          updatedAt: new Date().toISOString(),
        };
        existingDraft.values[fieldId] = normalizedValue;
        if (options.signingDemo && fieldId === DEMO_NAME_FIELD_ID && typeof normalizedValue === "string" &&
            normalizedValue !== match.signer.name) {
          match.signer.name = normalizedValue;
          match.signer.initials = getInitials(normalizedValue);
          if (existingDraft.adoptedStyle) {
            delete existingDraft.adoptedStyle;
            for (const assigned of match.agreement.fields) {
              if (assigned.signerId === match.signer.id &&
                  (assigned.type === "signature" || assigned.type === "initials" || assigned.type === "date_signed")) {
                delete existingDraft.values[assigned.id];
              }
            }
          }
        }
        existingDraft.updatedAt = new Date().toISOString();
        writeSigningDraft(match.agreement.id, match.signer.id, existingDraft);

        return { fieldId, value: normalizedValue };
      });
    },

    async adoptSignature(
      access: SigningAccess,
      style: SignatureStyle
    ): Promise<SigningSession> {
      return runTransaction((current) => {
        const match = resolveSigningAccess(current, access);
        if (!match) throw new Error("Signing session not found");
        if (match.agreement.status === "completed") {
          throw new Error("This agreement is complete");
        }
        if (match.agreement.status !== "waiting") {
          throw new Error("Agreement is not open for signing");
        }
        if (match.signer.status === "signed") {
          throw new Error("You have already signed this agreement");
        }
        if (!match.signer.consentedAt) {
          throw new Error("Consent is required before adopting a signature");
        }

        const nameCheck = validatePrintableNameForPdf(match.signer.name);
        if (!nameCheck.ok) {
          throw new Error(
            nameCheck.reason === "blank"
              ? "Signer name cannot be blank"
              : "Inwitness can't print some characters in this name yet."
          );
        }
        const initialsCheck = validatePrintableNameForPdf(
          match.signer.initials
        );
        if (!initialsCheck.ok) {
          throw new Error(
            initialsCheck.reason === "blank"
              ? "Signer initials cannot be blank"
              : "Inwitness can't print some characters in this name yet."
          );
        }

        const now = new Date().toISOString();
        const existingDraft = readSigningDraft(
          match.agreement.id,
          match.signer.id
        ) ?? {
          values: {},
          updatedAt: now,
        };
        existingDraft.adoptedStyle = style;
        delete existingDraft.drawnAdoption;
        existingDraft.updatedAt = now;

        // Store signature, initials, and preview date strictly inside this signer's own draft.
        for (const field of match.agreement.fields) {
          if (field.signerId !== match.signer.id) continue;
          if (field.type === "signature") {
            existingDraft.values[field.id] = nameCheck.value;
          } else if (field.type === "initials") {
            existingDraft.values[field.id] = initialsCheck.value;
          } else if (field.type === "date_signed") {
            existingDraft.values[field.id] = now;
          }
        }

        writeSigningDraft(match.agreement.id, match.signer.id, existingDraft);
        return buildSessionObject(match, false);
      });
    },

    async adoptDrawnSignature(access, { signature, initials }) {
      if (!hasDrawingInk(signature.strokes) || (initials && !hasDrawingInk(initials.strokes))) {
        throw new Error(t("sign.drawing.tooSmall"));
      }
      const signatureMark = await sampleMark(signature);
      const initialsMark = initials ? await sampleMark(initials) : undefined;
      return runTransaction((current) => {
        const match = resolveSigningAccess(current, access);
        if (!match || match.agreement.status !== "waiting" || match.signer.status === "signed" || !match.signer.consentedAt) {
          throw new Error(t("auth.actionFailed"));
        }
        const fields = match.agreement.fields.filter(({ signerId }) => signerId === match.signer.id);
        if (fields.some(({ type }) => type === "initials") !== Boolean(initialsMark)) {
          throw new Error(t(initialsMark ? "sign.drawing.initialsUnexpected" : "sign.drawing.initialsRequired"));
        }
        const now = new Date().toISOString();
        const draft = readSigningDraft(match.agreement.id, match.signer.id) ?? { values: {}, updatedAt: now };
        delete draft.adoptedStyle;
        draft.drawnAdoption = initialsMark ? { signature: signatureMark, initials: initialsMark } : { signature: signatureMark };
        draft.updatedAt = now;
        for (const { id, type } of fields) {
          if (type === "signature" || type === "initials") draft.values[id] = DRAWN_FIELD_VALUE;
          else if (type === "date_signed") draft.values[id] = now;
        }
        writeSigningDraft(match.agreement.id, match.signer.id, draft);
        return buildSessionObject(match, false);
      });
    },

    async completeSigning(access: SigningAccess): Promise<SigningSession> {
      return runTransaction((current) => {
        const match = resolveSigningAccess(current, access);
        if (!match) throw new Error("Signing session not found");

        // Token links stop working once the agreement has completed (AGENTS.md § 2.6).
        if (access.kind === "token" && match.agreement.status === "completed") {
          throw new Error("This agreement is complete");
        }

        // Idempotent when already signed (member identity retry, or peer still waiting).
        if (match.signer.status === "signed") {
          return buildSessionObject(match, false);
        }

        if (match.agreement.status !== "waiting") {
          throw new Error("Agreement is not open for signing");
        }

        if (!match.signer.consentedAt) {
          throw new Error("Consent is required before finishing");
        }

        const draft = readSigningDraft(match.agreement.id, match.signer.id);
        if (!draft || (!draft.adoptedStyle && !draft.drawnAdoption)) {
          throw new Error("Adopt your signature before finishing");
        }

        const signerNameCheck = validatePrintableNameForPdf(match.signer.name);
        if (!signerNameCheck.ok && !draft.drawnAdoption) {
          throw new Error(
            signerNameCheck.reason === "blank"
              ? "Signature cannot be blank"
              : "Inwitness can't print some characters in this name yet."
          );
        }

        const myAgreementFields = match.agreement.fields.filter(
          (f) => f.signerId === match.signer.id
        );
        const seenFieldIds = new Set<string>();
        for (const field of myAgreementFields) {
          if (seenFieldIds.has(field.id)) {
            throw new Error(`Duplicate field id: ${field.id}`);
          }
          seenFieldIds.add(field.id);
        }

        const mySignatureFields = myAgreementFields.filter(
          (f) => f.type === "signature"
        );
        if (mySignatureFields.length === 0) {
          throw new Error("Signer has no signature field on this agreement");
        }

        // Every non-read-only required field (and every signature field) must come from
        // this signer's own draft values — never from pre-filled draft/agreement values.
        for (const field of myAgreementFields) {
          if (isReadOnlySignerField(field.type)) continue;
          const draftValue = Object.prototype.hasOwnProperty.call(
            draft.values,
            field.id
          )
            ? draft.values[field.id]
            : undefined;
          const mustFill = field.required || field.type === "signature";

          if (draft.drawnAdoption && (field.type === "signature" || field.type === "initials")) {
            if (!draft.drawnAdoption[field.type] || draftValue !== DRAWN_FIELD_VALUE) {
              throw new Error(t("b3.signatureRequired"));
            }
            continue;
          }

          if (field.type === "signature") {
            if (typeof draftValue !== "string") {
              throw new Error("Adopt your signature before finishing");
            }
            const sigCheck = validatePrintableNameForPdf(draftValue);
            if (!sigCheck.ok) {
              throw new Error(
                sigCheck.reason === "blank"
                  ? "Signature cannot be blank"
                  : "Inwitness can't print some characters in this name yet."
              );
            }
            if (!signerNameCheck.ok || sigCheck.value !== signerNameCheck.value) {
              throw new Error("Adopt your signature before finishing");
            }
            continue;
          }

          if (
            mustFill &&
            !isFieldValueFilled({ type: field.type, value: draftValue })
          ) {
            throw new Error("Complete all required fields before finishing");
          }

          if (
            field.type === "initials" &&
            typeof draftValue === "string" &&
            draftValue.trim().length > 0
          ) {
            const initCheck = validatePrintableNameForPdf(draftValue);
            if (!initCheck.ok) {
              throw new Error(
                "Inwitness can't print some characters in this name yet."
              );
            }
            continue;
          }

          if (
            typeof draftValue === "string" &&
            draftValue.trim().length > 0 &&
            field.type !== "initials"
          ) {
            const check = validateFieldTextForPdf(field, draftValue);
            if (!check.ok) {
              throw new Error("A field value cannot be stamped onto the PDF");
            }
          }
        }

        const now = new Date().toISOString();

        // Atomically commit ONLY this signer's own adopted style, draft values, identity, and date_signed.
        for (const field of match.agreement.fields) {
          if (field.signerId !== match.signer.id) continue;
          if (field.type === "date_signed") {
            field.value = now;
            field.filledAt = now;
            continue;
          }
          const autoVal = getAutoFilledSignerValue(field.type, match.signer);
          if (autoVal !== undefined) {
            field.value = autoVal;
            field.filledAt = now;
            continue;
          }
          if (Object.prototype.hasOwnProperty.call(draft.values, field.id)) {
            field.value = draft.values[field.id];
            field.filledAt = now;
          }
        }

        match.signer.adoptedStyle = draft.adoptedStyle;
        if (draft.drawnAdoption) {
          const sample = match.agreement as SampleAgreementWithDrawings;
          (sample.committedDrawings ??= {})[match.signer.id] = draft.drawnAdoption;
        }
        match.signer.status = "signed";
        match.signer.signedAt = now;

        match.agreement.events.push({
          id: `ev-signed-${match.agreement.events.length + 1}`,
          kind: "signed",
          at: now,
          actorName: match.signer.name,
          detail: `Signed by ${match.signer.name}`,
        });

        const allSigned = match.agreement.signers.every(
          (s) => s.status === "signed"
        );
        if (allSigned) {
          match.agreement.status = "completed";
          match.agreement.completedAt = now;
          for (const copy of match.agreement.copyRecipients) {
            copy.sentAt = now;
          }
          match.agreement.events.push({
            id: `ev-completed-${match.agreement.events.length + 1}`,
            kind: "completed",
            at: now,
            detail:
              "Completed and emailed to all signers and copy recipients",
          });
        }

        clearSigningDraft(match.agreement.id, match.signer.id);
        return buildSessionObject(match, false);
      });
    },
  };

  return {
    isSampleData: true,
    member: memberRepo,
    agreements: agreementsRepo,
    signing: signingRepo,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getVersion(): number {
      return version;
    },
  };
}
