import { t } from "@/i18n";
import { DRAWN_FIELD_VALUE } from "@/lib/domain/drawn-signature";
import type { EvidenceSigner } from "@/lib/data/agreement-evidence";
import type { AgreementField, AgreementSigner, CopyRecipient, Member } from "@/lib/data/types";
import { getInitials } from "@/lib/domain/rules";
import type { CopyRecipientRow, EventRow, FieldRow, SignerRow } from "@/lib/supabase/types";

export const signerAssignmentColumns = "id, workspace_id, agreement_id, position, member_id, name, email, display_email, color_slot, signed_at, adopted_style, identity_version, invited_at, bounced_at, last_reminder_at, last_manual_reminder_at";
export const publicSignerColumns = `${signerAssignmentColumns}, signed_member_identity` as const;

export type SignerIdentityRow = Pick<SignerRow, "member_id" | "name" | "email" | "display_email" | "signed_member_identity">;

export function signerIdentityMemberId(row: SignerIdentityRow) {
  return !row.signed_member_identity && (row.name === null || (row.display_email === null && row.email === null))
    ? row.member_id : null;
}

export function signerView(
  row: Omit<SignerRow, "token_hash" | "drawn_adoption">, member: Pick<Member, "id" | "name" | "email"> | undefined,
  events: Pick<EventRow, "at" | "signer_id" | "kind" | "identity_version">[] = [],
): AgreementSigner {
  const identity = member?.id === row.member_id ? member : undefined;
  const name = row.signed_member_identity?.name ?? row.name ?? identity?.name ?? t("evidence.memberUnavailable");
  const email = row.signed_member_identity?.email ?? row.display_email ?? row.email ?? identity?.email ?? "";
  const ownEvent = (kind: EventRow["kind"]) => events.find((e) => e.signer_id === row.id && e.kind === kind &&
    (e.identity_version ?? 0) === (row.identity_version ?? 0))?.at;
  const openedAt = ownEvent("opened");
  return {
    id: row.id, name, email, initials: getInitials(name, email), colorSlot: row.color_slot,
    isOrgMember: row.member_id !== null, memberId: row.member_id ?? undefined,
    status: row.signed_at ? "signed" : openedAt ? "opened" : "waiting",
    openedAt, consentedAt: ownEvent("consented"),
    signedAt: row.signed_at ?? undefined, adoptedStyle: row.adopted_style ?? undefined,
    identityVersion: row.identity_version, invitedAt: row.invited_at ?? undefined, bouncedAt: row.bounced_at ?? undefined,
    lastReminderAt: row.last_reminder_at ?? undefined, lastManualReminderAt: row.last_manual_reminder_at ?? undefined,
  };
}

export function copyRecipientView(copy: CopyRecipientRow, sentAt?: string): CopyRecipient {
  const email = copy.display_email ?? copy.email;
  return { id: copy.id, email, name: copy.name ?? undefined, initials: getInitials(copy.name ?? undefined, email), sentAt };
}

/** Use the first committed value of each type in field order for the completion PDFs. */
export function withCommittedSignerMarks(
  signers: readonly EvidenceSigner[], fields: readonly Pick<FieldRow, "type" | "signer_id" | "value">[],
): EvidenceSigner[] {
  return signers.map((signer) => {
    const mark = (type: "signature" | "initials") => {
      const field = fields.find((field) => field.signer_id === signer.id && field.type === type &&
        typeof field.value === "string" && field.value.length > 0 && field.value !== DRAWN_FIELD_VALUE);
      return typeof field?.value === "string" ? field.value : undefined;
    };
    return { ...signer, name: mark("signature") ?? signer.name, committedInitials: mark("initials") };
  });
}

export function fieldView(field: FieldRow): AgreementField {
  return {
    id: field.id, type: field.type, label: field.label ?? undefined, signerId: field.signer_id, required: field.required,
    rect: { page: field.page, x: field.x, y: field.y, width: field.width, height: field.height },
    value: field.value === DRAWN_FIELD_VALUE ? undefined : field.value ?? undefined, filledAt: field.filled_at ?? undefined,
  };
}
