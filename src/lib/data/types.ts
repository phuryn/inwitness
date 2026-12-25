import type { DrawingStrokes, DrawnAdoption } from "@/lib/domain/drawn-signature";
import type { SignatureStyle } from "@/lib/domain/signature-styles";

export type { SignatureStyle } from "@/lib/domain/signature-styles";

export type SampleWorkspaceId = "brightline" | "first-run";

export type OrgLogoKind = "monogram" | "brightline";

export interface Organization {
  id: string;
  name: string;
  initials: string;
  logoKind: OrgLogoKind;
  logoUrl?: string;
  companyAddress?: string | null;
  companyNumber?: string | null;
  timezone: string;
  timezoneInitialized?: boolean;
}

export interface Member {
  id: string;
  name: string;
  firstName: string;
  email: string;
  emailVerified?: boolean;
  initials: string;
  orgId: string;
  savedSignatureStyle: SignatureStyle | null;
  savedSignaturePickedAt: string | null;
  addSelfAsSignerByDefault: boolean;
}

export type FieldType =
  | "signature"
  | "initials"
  | "full_name"
  | "email"
  | "company"
  | "job_title"
  | "date_signed"
  | "date"
  | "text"
  | "checkbox";

/**
 * Field rectangle stored in PDF points (1 pt = 1/72 inch, ISO 32000 user space).
 * Origin (x = 0, y = 0) is the bottom-left corner of the PDF page;
 * x increases right, y increases upward, and (x, y) is the field's bottom-left corner.
 */
export interface FieldRectPdfPoints {
  /** 1-based PDF page index. */
  page: number;
  /** Distance from left edge of page in PDF points. */
  x: number;
  /** Distance from bottom edge of page in PDF points. */
  y: number;
  /** Width of field in PDF points. */
  width: number;
  /** Height of field in PDF points. */
  height: number;
}

export interface AgreementField {
  id: string;
  type: FieldType;
  label?: string;
  signerId: string;
  required: boolean;
  rect: FieldRectPdfPoints;
  value?: string | boolean;
  filledAt?: string;
  committedStrokes?: DrawingStrokes;
}

/**
 * Field definition accepted on drafts before send: geometry, type, owner, and
 * required flag only — never signer values or fill timestamps.
 */
export type DraftFieldInput = Omit<AgreementField, "value" | "filledAt" | "committedStrokes">;

export type SignerColorSlot = 1 | 2 | 3 | 4;

export type SignerStatus = "waiting" | "opened" | "signed";

/**
 * Signer record exposed to members in their organization.
 * Never carries a raw bearer signing token (Phase 1b stores only token hashes).
 */
export interface AgreementSigner {
  id: string;
  name: string;
  email: string;
  initials: string;
  colorSlot: SignerColorSlot;
  isOrgMember: boolean;
  memberId?: string;
  status: SignerStatus;
  openedAt?: string;
  consentedAt?: string;
  signedAt?: string;
  adoptedStyle?: SignatureStyle;
  identityVersion?: number;
  invitedAt?: string;
  invitationUnconfirmed?: boolean;
  bouncedAt?: string;
  lastReminderAt?: string;
  lastManualReminderAt?: string;
}

/**
 * Signer definition accepted on drafts before send: identity and display
 * metadata only — never consent, status, signedAt, or adoptedStyle.
 */
export type DraftSignerInput = Pick<
  AgreementSigner,
  "id" | "name" | "email" | "initials" | "colorSlot" | "isOrgMember"
>;

export interface CopyRecipient {
  id: string;
  email: string;
  name?: string;
  initials: string;
  sentAt?: string;
}

export type AgreementStatus = "draft" | "waiting" | "completed" | "declined" | "voided" | "expired";

export type AgreementView =
  | "needs-signature"
  | "waiting"
  | "completed"
  | "drafts"
  | "all"
  | "everyone";

export type AgreementViewCounts = Record<Exclude<AgreementView, "everyone">, number>;

export type AgreementEventKind =
  | "created"
  | "sent"
  | "delivered"
  | "opened"
  | "consented"
  | "copy_requested"
  | "order_set"
  | "declined"
  | "voided"
  | "expired"
  | "reminded"
  | "bounced"
  | "corrected"
  | "sender_taken_over"
  | "field_filled"
  | "signed"
  | "completed"
  | "emailed";

export interface AgreementEvent {
  id: string;
  kind: AgreementEventKind;
  at: string;
  actorName?: string;
  detail: string;
  ip?: string;
  userAgent?: string;
}

/**
 * Immutable metadata for an organization-owned frozen PDF document.
 * Bytes are retrieved only via authorized repository calls keyed by `id` (never raw URLs).
 */
export interface AgreementDocument {
  id: string;
  fileName: string;
  originalFileName?: string;
  hasUploadedOriginal?: boolean;
  pageCount: number;
  fileSizeLabel: string;
  sha256?: string;
}

export type SampleDocumentPresetId = "fernhill" | "nordhavn";

export interface SampleDocumentPreset {
  presetId: SampleDocumentPresetId;
  labelKey: "wizard.people.sampleFernhill" | "wizard.people.sampleNordhavn";
  defaultTitle: string;
  fileName: string;
  pageCount: number;
  fileSizeLabel: string;
}

export interface Agreement {
  sourceTemplateId?: string;
  senderValues?: import("@/lib/domain/templates").SenderValue[];
  id: string;
  revision?: number;
  code: string;
  orgId: string;
  title: string;
  status: AgreementStatus;
  isSample?: boolean;
  senderId: string;
  senderName: string;
  senderFirstName: string;
  senderEmail: string;
  sentByName?: string;
  createdAt: string;
  sentAt?: string;
  completedAt?: string;
  expiresAt?: string;
  deadlineDays?: number;
  reminderDays?: number;
  reminderState?: { paused: boolean; pendingSignerIds: string[] };
  subject: string;
  message: string;
  document: AgreementDocument;
  signers: AgreementSigner[];
  signInOrder?: boolean;
  copyRecipients: CopyRecipient[];
  fields: AgreementField[];
  events: AgreementEvent[];
  hasCertificate?: boolean;
  closure?: { at: string; name: string; reason?: string };
  completionPending?: boolean;
  copiedFromId?: string;
  folderId?: string | null;
  libraryDocumentId?: string;
  companies?: string[];
  evidence?: import("./agreement-evidence").AgreementEvidence;
}

export interface SampleWorkspaceOption {
  id: SampleWorkspaceId;
  member: Member;
  organization: Organization;
}

/**
 * How a signer opens or acts on a signing session:
 * - `token`: an external signer via their personal email link (/sign/[token]);
 *   Phase 1b hashes the token server-side and never returns raw tokens.
 * - `member`: an authenticated organization member signing their own agreement
 *   (/agreements/[id]/sign) via their session identity.
 */
export type SigningAccess =
  | { kind: "token"; token: string }
  | { kind: "member"; agreementId: string };

/**
 * Non-sensitive peer signer summary exposed inside a SigningSession.
 * Contains zero tokens, zero peer emails, and zero unfinished draft state.
 */
export interface PeerSignerSummary {
  id: string;
  name: string;
  initials: string;
  colorSlot: SignerColorSlot;
  status: SignerStatus;
  signedAt?: string;
  /** Present only once this signer has committed (status === "signed"). */
  adoptedStyle?: SignatureStyle;
}

/**
 * Signer-scoped agreement view returned by SigningRepository.
 * Omits peer credentials, peer emails, audit events, and unfinished peer drafts.
 */
export interface SigningSessionAgreement {
  id: string;
  code: string;
  title: string;
  status: AgreementStatus;
  isSample?: boolean;
  senderName: string;
  senderFirstName: string;
  senderEmail: string;
  document: AgreementDocument;
  signers: PeerSignerSummary[];
  signInOrder?: boolean;
  /** Browser-only sample recipients displayed on the demo Done screen. */
  copyRecipientNames?: string[];
}

export interface SigningSession {
  agreement: SigningSessionAgreement;
  organization: Organization;
  signer: AgreementSigner;
  /** This signer's own fields, merged with their own draft values and read-only identity fields. */
  myFields: AgreementField[];
  /** Other signers' committed fields only (status === "signed"). Never includes unfinished drafts. */
  otherCommittedFields: AgreementField[];
  restoredDraftFields: boolean;
  /** Non-null when the signer is an organization member who already saved a signature style. */
  signerSavedStyle?: SignatureStyle | null;
  drawnAdoption?: DrawnAdoption;
  /** Browser-only sample documents need the locally committed marks to produce their demo PDF. */
  sampleCommittedDrawings?: Record<string, DrawnAdoption>;
  revision?: number;
  downloadUrl?: string;
  hasCertificate?: boolean;
  completionPending?: boolean;
}

/**
 * Result of resolving a signing entry point.
 * When a signing token belongs to a completed agreement, returns `{ state: "completed" }`
 * with no document, fields, or peer details (AGENTS.md § 2.6).
 */
export interface SigningFieldSave {
  fieldId: string;
  value?: string | boolean;
  revision?: number;
}

export type SigningHeaderDetails = Pick<SigningSessionAgreement, "title" | "senderName"> & {
  organization: Pick<Organization, "name" | "logoKind" | "logoUrl" | "companyAddress" | "companyNumber">;
};

export type SigningTurnDetails = SigningHeaderDetails & { predecessors: string[] };

export type SigningSessionLookup =
  | { state: "active"; session: SigningSession }
  | ({ state: "waiting-turn" } & SigningTurnDetails)
  | { state: "closed"; closure?: import("../domain/agreement-closure").SigningClosure }
  | {
      state: "completed";
      agreementTitle: string;
      organization: Organization;
      completedAt?: string;
    }
  | { state: "not-found" };

export interface UploadDocumentInput {
  fileName: string;
  bytes?: Uint8Array;
  file?: File;
  originalFileName?: string;
}

export interface CreateDraftInput extends UpdateDraftInput {
  title: string;
  selfOnly?: boolean;
  /** Organization-owned document id returned by uploadDocument or createSampleDocument. */
  documentId?: string;
}

export interface UpdateDraftInput {
  title?: string;
  folderId?: string | null;
  signInOrder?: boolean;
  subject?: string;
  message?: string;
  /** Organization-owned document id to attach (authorized against active organization). */
  documentId?: string;
  signers?: DraftSignerInput[];
  copyRecipients?: CopyRecipient[];
  fields?: DraftFieldInput[];
}
