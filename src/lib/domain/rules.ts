import type {
  Agreement,
  AgreementField,
  AgreementSigner,
  AgreementView,
  CopyRecipient,
  DraftFieldInput,
  DraftSignerInput,
  FieldType,
} from "../data/types";
import { validatePrintableNameForPdf } from "../pdf/fit";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function defaultSigningOrder<T extends { email: string }>(signers: T[], senderEmail: string): T[] {
  const isSender = (signer: T) => normalizeEmail(signer.email) === normalizeEmail(senderEmail);
  return [...signers.filter((signer) => !isSender(signer)), ...signers.filter(isSender)];
}

export function signingTurn<T extends { id: string; status: AgreementSigner["status"] }>(
  ordered: boolean | undefined, signers: T[], signerId: string,
): T[] {
  if (!ordered) return [];
  const position = signers.findIndex((signer) => signer.id === signerId);
  if (signers[position]?.status === "signed") return [];
  return position > 0 ? signers.slice(0, position).filter((signer) => signer.status !== "signed") : [];
}

export function matchVerifiedMemberEmails(
  emails: string[],
  members: { id: string; emailAddresses: { emailAddress: string; verification?: { status: string } | null }[] }[],
) {
  const wanted = new Set(emails.map(normalizeEmail));
  const matches = new Map<string, string>();
  for (const member of members) {
    for (const address of member.emailAddresses) {
      const email = normalizeEmail(address.emailAddress);
      if (address.verification?.status === "verified" && wanted.has(email)) matches.set(email, member.id);
    }
  }
  return matches;
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function getInitials(name?: string, fallbackEmail?: string): string {
  const cleaned = (name ?? "").trim();
  if (cleaned.length > 0) {
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }
  const emailLocal = (fallbackEmail ?? "").trim().split("@")[0] ?? "";
  if (emailLocal.length >= 2) {
    return emailLocal.slice(0, 2).toUpperCase();
  }
  return (emailLocal[0] ?? "?").toUpperCase();
}

/**
 * Signature fields are always required; a signer can never finish an agreement unsigned.
 */
export function isFieldAlwaysRequired(type: FieldType): boolean {
  return type === "signature";
}

/**
 * Fields that are auto-filled by the system from sender-entered signer details or
 * signing timestamp, and are strictly read-only for the signer.
 */
export function isReadOnlySignerField(type: FieldType): boolean {
  return type === "full_name" || type === "email" || type === "date_signed";
}

/**
 * Returns the canonical sender-supplied value for identity fields (`full_name`, `email`).
 */
export function getAutoFilledSignerValue(
  type: FieldType,
  signer: Pick<AgreementSigner, "name" | "email">
): string | undefined {
  if (type === "full_name") return signer.name;
  if (type === "email") return signer.email;
  return undefined;
}

/**
 * Normalizes draft fields to enforce domain invariants:
 * - Signature fields are always required.
 * - Drafts hold field definitions ONLY — any client-supplied value or filledAt is stripped.
 */
export function normalizeDraftFields(
  fields: readonly DraftFieldInput[]
): AgreementField[] {
  return fields.map((field) => ({
    id: field.id,
    type: field.type,
    signerId: field.signerId,
    required: isFieldAlwaysRequired(field.type)
      ? true
      : Boolean(field.required),
    rect: {
      page: field.rect.page,
      x: field.rect.x,
      y: field.rect.y,
      width: field.rect.width,
      height: field.rect.height,
    },
  }));
}

/**
 * Normalizes draft signers to strip any client-supplied signing state (consent,
 * status, signedAt, adoptedStyle) before send.
 */
export function normalizeDraftSigners(
  signers: readonly DraftSignerInput[]
): AgreementSigner[] {
  return signers.map((signer) => ({
    id: signer.id,
    name: signer.name.trim(),
    email: signer.email.trim(),
    initials: signer.initials.trim(),
    colorSlot: signer.colorSlot,
    isOrgMember: signer.isOrgMember,
    status: "waiting",
  }));
}

export type DraftSendValidationResult =
  | { ok: true }
  | { ok: false; message: string };

/**
 * Validates every invariant required before freezing and sending an agreement:
 * - At least one signer, with unique ids and non-blank PDF-printable names/initials.
 * - Unique non-blank field ids, every field owned by a signer on the agreement.
 * - Every signer has at least one required signature field.
 */
export function validateDraftBeforeSend(
  agreement: Pick<Agreement, "signers" | "fields">
): DraftSendValidationResult {
  if (agreement.signers.length === 0) {
    return { ok: false, message: "Add at least one signer before sending" };
  }

  const signerIds = new Set<string>();
  for (const signer of agreement.signers) {
    if (!signer.id.trim()) {
      return { ok: false, message: "Every signer must have a valid id" };
    }
    if (signerIds.has(signer.id)) {
      return { ok: false, message: `Duplicate signer id: ${signer.id}` };
    }
    signerIds.add(signer.id);

    const nameCheck = validatePrintableNameForPdf(signer.name);
    if (!nameCheck.ok) {
      return {
        ok: false,
        message:
          nameCheck.reason === "blank"
            ? "Every signer must have a non-blank name before sending"
            : "Inwitness can't print some characters in this name yet.",
      };
    }

    const initialsCheck = validatePrintableNameForPdf(signer.initials);
    if (!initialsCheck.ok) {
      return {
        ok: false,
        message:
          initialsCheck.reason === "blank"
            ? "Every signer must have non-blank initials before sending"
            : "Inwitness can't print some characters in this name yet.",
      };
    }
  }

  const fieldIds = new Set<string>();
  for (const field of agreement.fields) {
    if (!field.id.trim()) {
      return { ok: false, message: "Every field must have a valid id" };
    }
    if (fieldIds.has(field.id)) {
      return { ok: false, message: `Duplicate field id: ${field.id}` };
    }
    fieldIds.add(field.id);

    if (!signerIds.has(field.signerId)) {
      return {
        ok: false,
        message: `Field ${field.id} belongs to someone who is not a signer`,
      };
    }
  }

  const sigCheck = checkRequiredSignatureFields(agreement);
  if (!sigCheck.canProceed) {
    return {
      ok: false,
      message:
        "Every signer must have a required signature field before sending",
    };
  }

  return { ok: true };
}

export function isFieldValueFilled(
  field: Pick<AgreementField, "type" | "value">
): boolean {
  if (field.type === "checkbox") {
    return field.value === true;
  }
  return typeof field.value === "string" && field.value.trim().length > 0;
}

/**
 * Single source of truth for agreement status across sidebar counts,
 * list badges, row actions, and detail headers.
 */
export interface AgreementStateSummary {
  bucket: Exclude<AgreementView, "everyone">;
  badgeTone: "good" | "wait" | "draft";
  signedCount: number;
  totalSigners: number;
  waitingSigners: AgreementSigner[];
  signedSigners: AgreementSigner[];
  currentMemberSigner: AgreementSigner | null;
  currentTurn: AgreementSigner | null;
  needsCurrentMemberSignature: boolean;
}

export function summarizeAgreementState(
  agreement: Agreement,
  currentMemberEmail: string,
  currentMemberId?: string,
): AgreementStateSummary {
  const me = normalizeEmail(currentMemberEmail);
  const signedSigners = agreement.signers.filter((s) => s.status === "signed");
  const waitingSigners = agreement.signers.filter((s) => s.status !== "signed");
  const currentMemberSigner =
    agreement.signers.find((s) => s.memberId && currentMemberId && s.memberId === currentMemberId) ??
    agreement.signers.find((s) => (!s.memberId || !currentMemberId) && normalizeEmail(s.email) === me) ?? null;
  const currentTurn = agreement.status === "waiting" && agreement.signInOrder ? waitingSigners[0] ?? null : null;
  const needsCurrentMemberSignature =
    agreement.status === "waiting" &&
    currentMemberSigner !== null &&
    currentMemberSigner.status !== "signed" &&
    (!currentTurn || currentTurn.id === currentMemberSigner.id);

  if (agreement.status === "completed") {
    return {
      bucket: "completed",
      badgeTone: "good",
      signedCount: signedSigners.length,
      totalSigners: agreement.signers.length,
      waitingSigners,
      signedSigners,
      currentMemberSigner,
      currentTurn,
      needsCurrentMemberSignature: false,
    };
  }

  if (needsCurrentMemberSignature) {
    return {
      bucket: "needs-signature",
      badgeTone: "wait",
      signedCount: signedSigners.length,
      totalSigners: agreement.signers.length,
      waitingSigners,
      signedSigners,
      currentMemberSigner,
      currentTurn,
      needsCurrentMemberSignature: true,
    };
  }

  return {
    bucket: agreement.status === "draft" ? "drafts" : agreement.status === "waiting" ? "waiting" : "all",
    badgeTone: agreement.status === "draft" ? "draft" : "wait",
    signedCount: signedSigners.length,
    totalSigners: agreement.signers.length,
    waitingSigners,
    signedSigners,
    currentMemberSigner,
    currentTurn,
    needsCurrentMemberSignature: false,
  };
}

/**
 * Visibility rule (AGENTS.md § 2.4):
 * Every row belongs to one organization; until org visibility is decided,
 * a member sees the agreements in their organization that they sent or must sign.
 */
export function isAgreementVisibleToMember(
  agreement: Agreement,
  orgId: string,
  memberEmail: string
): boolean {
  if (agreement.orgId !== orgId) return false;
  const me = normalizeEmail(memberEmail);
  if (normalizeEmail(agreement.senderEmail) === me) return true;
  return agreement.signers.some((s) => normalizeEmail(s.email) === me);
}

/**
 * Rule: Next in the field editor (and sendAgreement in the repository) is blocked
 * while any signer has no required signature field.
 */
export function checkRequiredSignatureFields<Signer extends Pick<AgreementSigner, "id">>(
  agreement: { signers: readonly Signer[]; fields: readonly Pick<AgreementField, "type" | "required" | "signerId">[] }
): {
  canProceed: boolean;
  missingSigners: Signer[];
} {
  const signersWithRequiredSignature = new Set(
    agreement.fields
      .filter((field) => field.type === "signature" && field.required)
      .map((field) => field.signerId)
  );
  const missingSigners = agreement.signers.filter(
    (signer) => !signersWithRequiredSignature.has(signer.id)
  );
  return {
    canProceed: agreement.signers.length > 0 && missingSigners.length === 0,
    missingSigners,
  };
}

/**
 * Rule: When the sender is the only signer, Review shows "Sign now" instead of "Send"
 * and no invitation email goes out.
 */
export function isOnlySelfSigning(
  signers: AgreementSigner[],
  currentMemberEmail: string
): boolean {
  if (signers.length !== 1) return false;
  return normalizeEmail(signers[0].email) === normalizeEmail(currentMemberEmail);
}

export type CopyRecipientCheck =
  | { ok: true }
  | { ok: false; reason: "invalid_email" }
  | { ok: false; reason: "duplicate_signer"; signer: AgreementSigner }
  | { ok: false; reason: "duplicate_copy" };

/**
 * Rule: The copy section never duplicates a signer (everyone who signs gets a copy automatically).
 */
export function validateCopyRecipient(
  email: string,
  signers: AgreementSigner[],
  copyRecipients: CopyRecipient[]
): CopyRecipientCheck {
  if (!isValidEmail(email)) {
    return { ok: false, reason: "invalid_email" };
  }
  const normalized = normalizeEmail(email);
  const existingSigner = signers.find(
    (signer) => normalizeEmail(signer.email) === normalized
  );
  if (existingSigner) {
    return { ok: false, reason: "duplicate_signer", signer: existingSigner };
  }
  const existingCopy = copyRecipients.find(
    (copy) => normalizeEmail(copy.email) === normalized
  );
  if (existingCopy) {
    return { ok: false, reason: "duplicate_copy" };
  }
  return { ok: true };
}
