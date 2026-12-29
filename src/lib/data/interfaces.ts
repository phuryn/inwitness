import type {
  Agreement,
  AgreementDocument,
  AgreementView,
  AgreementViewCounts,
  CreateDraftInput,
  Member,
  Organization,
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
} from "./types";

export interface MemberRepository {
  getCurrentMember(): Promise<{ member: Member; organization: Organization }>;
  saveSignatureStyle(style: SignatureStyle): Promise<Member>;
  renameOrganization(name: string): Promise<Organization>;
  listSampleWorkspaces?(): Promise<SampleWorkspaceOption[]>;
  getActiveSampleWorkspaceId?(): SampleWorkspaceId;
  switchSampleWorkspace?(
    id: SampleWorkspaceId
  ): Promise<{ member: Member; organization: Organization }>;
}

export interface AgreementsRepository {
  deleteAgreement?(id: string, confirmed: boolean): Promise<boolean>;
  listAgreements(filter?: {
    view?: AgreementView;
    query?: string;
  }): Promise<Agreement[]>;
  getViewCounts(): Promise<AgreementViewCounts>;
  getAgreement(id: string, view?: "review"): Promise<Agreement | null>;
  /**
   * Freezes an uploaded PDF (flattens forms, strips active content, normalizes
   * rotation and crop box), registers it as an organization-owned document in the
   * active workspace, persists its bytes, and returns its immutable metadata.
   */
  uploadDocument(input: UploadDocumentInput): Promise<AgreementDocument>;
  /**
   * Loads the frozen PDF bytes for an organization-owned document id.
   * Returns null if the document does not exist or belongs to another workspace.
   */
  getDocumentBytes(documentId: string): Promise<Uint8Array | null>;
  getSignedPdfBytes?(agreementId: string): Promise<Uint8Array | null>;
  createDraft(input: CreateDraftInput): Promise<Agreement>;
  updateDraft(id: string, patch: UpdateDraftInput, revision?: number): Promise<Agreement>;
  sendAgreement(id: string, revision?: number, schedule?: import("@/lib/domain/agreement-schedule").SigningSchedule): Promise<Agreement>;
  remindSigner?(id: string, signerId: string): Promise<null>;
  correctSigner?(id: string, signerId: string, input: { name: string; email: string; identityVersion: number }): Promise<null>;
  updateSchedule?(id: string, input: import("@/lib/domain/agreement-schedule").SigningSchedule): Promise<null>;
  voidAgreement?(id: string, reason: string): Promise<null>;
  copyAgreementDraft?(id: string): Promise<string>;
  takeOverAgreement?(id: string, previousSender: string): Promise<void>;
  createSelfSampleAgreement(): Promise<{ agreement: Agreement }>;
  /**
   * Sample-preview-only helpers for choosing built-in sample contracts through
   * the same organization-owned document seam. Not implemented in Phase 1b.
   */
  listSampleDocuments?(): Promise<SampleDocumentPreset[]>;
  createSampleDocument?(
    presetId: SampleDocumentPresetId
  ): Promise<AgreementDocument>;
  /**
   * Sample-preview-only helper so reviewers can open another signer's link from
   * the detail screen in Phase 1a. Not implemented in Phase 1b (which stores only token hashes).
   */
  getSamplePreviewToken?(
    agreementId: string,
    signerId: string
  ): Promise<string | null>;
  resetSampleData?(): Promise<void>;
}

export interface SigningRepository {
  decline?(access: SigningAccess, reason: string): Promise<import("../domain/agreement-closure").SigningClosure>;
  getSession(access: SigningAccess): Promise<SigningSessionLookup>;
  recordOpened?(access: SigningAccess): Promise<void>;
  getDocumentBytes(access: SigningAccess): Promise<Uint8Array | null>;
  recordConsent(access: SigningAccess): Promise<SigningSession>;
  getTypingStyles?(access: SigningAccess): Promise<import("../domain/signature-styles").HandwritingStyle[]>;
  saveFieldValue(
    access: SigningAccess,
    fieldId: string,
    value: string | boolean,
    revision?: number
  ): Promise<SigningFieldSave>;
  adoptSignature(
    access: SigningAccess,
    style: SignatureStyle,
    revision?: number
  ): Promise<SigningSession>;
  adoptDrawnSignature?(access: SigningAccess, drawing: import("../domain/drawn-signature").DrawnAdoptionInput,
    revision: number): Promise<SigningSession>;
  completeSigning(access: SigningAccess, revision?: number): Promise<SigningSession>;
}

export interface InwitnessDataStore {
  readonly isSampleData: boolean;
  readonly member: MemberRepository;
  readonly agreements: AgreementsRepository;
  readonly signing: SigningRepository;
  subscribe(listener: () => void): () => void;
  getVersion(): number;
}
