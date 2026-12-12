import { t } from "@/i18n";
import type { AgreementRow, CopyRecipientRow, EventRow, SignerRow } from "@/lib/supabase/types";
import type { AgreementEvidence, EvidenceEvent } from "../agreement-evidence";
import type { Member } from "../types";
import { evidenceDevice } from "./evidence-device";
import { copyRecipientView, signerView } from "./signing-projection";

type Person = { id: string; name: string; email: string };

function newestFirst(left: EventRow, right: EventRow) {
  return Date.parse(right.at) - Date.parse(left.at) || right.at.localeCompare(left.at) ||
    Number(left.kind === "field_filled") - Number(right.kind === "field_filled") ||
    right.id.localeCompare(left.id);
}

const signerActs = new Set<EventRow["kind"]>(["opened", "consented", "copy_requested", "declined", "field_filled", "signed"]);

export function signedMemberForEvent(
  event: EventRow, signer: Pick<SignerRow, "signed_member_identity" | "identity_version"> | undefined,
) {
  const member = signer?.signed_member_identity;
  return member && event.actor_method === "member" && event.actor_member_id === member.id &&
    (event.identity_version ?? 0) === (signer?.identity_version ?? 0) && signerActs.has(event.kind) ? member : undefined;
}

export function projectAgreementEvidence({
  row, files, organization, sender, signers, copies, events, members,
}: {
  row: AgreementRow;
  files: AgreementEvidence["files"];
  organization: AgreementEvidence["organization"];
  sender: Member;
  signers: Omit<SignerRow, "token_hash" | "drawn_adoption">[];
  copies: CopyRecipientRow[];
  events: EventRow[];
  members: ReadonlyMap<string, Person>;
}): AgreementEvidence {
  const sortedEvents = [...events].sort(newestFirst);
  const signerEvents = new Map<string, EventRow[]>();
  const copySent = new Map<string, string>();
  for (const event of sortedEvents) {
    if (event.signer_id && event.actor_method !== "system") {
      const history = signerEvents.get(event.signer_id) ?? [];
      history.push(event);
      signerEvents.set(event.signer_id, history);
    }
    if (event.email_copy_recipient_id && event.email_kind === "completion" && !copySent.has(event.email_copy_recipient_id)) {
      copySent.set(event.email_copy_recipient_id, event.at);
    }
  }
  const invitations = new Map(sortedEvents.filter((event) => event.email_kind === "signing_request")
    .map((event) => [JSON.stringify([event.signer_id, event.identity_version ?? 0]), event.at]));
  const memberById = (id: string) => id === sender.id ? sender : members.get(id) ??
    { id, name: t("evidence.memberUnavailable"), email: "" };
  const people = [...signers].sort((a, b) => a.position - b.position).map((signer) => {
    const history = (signerEvents.get(signer.id) ?? []).filter((event) => (event.identity_version ?? 0) === (signer.identity_version ?? 0));
    const signed = history.find((event) => event.kind === "signed");
    const consent = history.find((event) => event.kind === "consented");
    const opened = history.find((event) => event.kind === "opened");
    const context = signed ?? consent ?? opened;
    return {
      ...signerView(signer, signer.member_id ? memberById(signer.member_id) : undefined, history),
      ...(!signer.signed_member_identity && signed?.signature_adoption?.kind === "drawn" && signed.signer_name
        ? { name: signed.signer_name } : {}),
      identification: context?.actor_method === "member" || (!context && signer.member_id) ? "member" as const : "email_link" as const,
      sentAt: signer.invited_at ?? (signer.member_id && !signer.email && !row.sign_in_order
        ? row.sent_at ?? undefined : invitations.get(JSON.stringify([signer.id, signer.identity_version ?? 0]))),
      consentVersion: consent?.consent_version ?? undefined,
      signatureAdoption: signed?.signature_adoption ?? (signer.adopted_style
        ? { kind: "typed" as const, style: signer.adopted_style } : undefined),
      ip: context?.ip ?? null, device: evidenceDevice(context?.user_agent ?? null),
    };
  });
  const finishNames = new Map(signers.flatMap((signer) => {
    const signed = (signerEvents.get(signer.id) ?? []).find((event) => event.kind === "signed" &&
      (event.identity_version ?? 0) === (signer.identity_version ?? 0));
    return !signer.signed_member_identity && signer.member_id && signed?.signature_adoption?.kind === "drawn" && signed.signer_name
      ? [[signer.id, { memberId: signer.member_id, identityVersion: signer.identity_version ?? 0, name: signed.signer_name }] as const]
      : [];
  }));
  const copyRecipients = [...copies].sort((a, b) => a.position - b.position)
    .map((copy) => copyRecipientView(copy, copySent.get(copy.id)));
  const signerById = new Map(people.map((person) => [person.id, person]));
  const signerRows = new Map(signers.map((signer) => [signer.id, signer]));
  const copyById = new Map(copyRecipients.map((person) => [person.id, person]));
  const previousIdentities = new Map(sortedEvents.filter((event) => event.kind === "corrected").map((event) =>
    [JSON.stringify([event.signer_id, (event.identity_version ?? 1) - 1]), event]));

  const projectedEvents = sortedEvents.map((event): EvidenceEvent => {
    const currentSigner = event.signer_id ? signerById.get(event.signer_id) : undefined;
    const previous = previousIdentities.get(JSON.stringify([event.signer_id, event.identity_version ?? 0]));
    const signer = currentSigner ? {
      ...currentSigner, name: event.signer_name ?? previous?.previous_name ?? currentSigner.name,
      email: event.signer_email ?? previous?.previous_email ?? currentSigner.email,
    } : undefined;
    const copy = event.email_copy_recipient_id ? copyById.get(event.email_copy_recipient_id) : undefined;
    const requested = event.requested_copy_recipient_id ? copyById.get(event.requested_copy_recipient_id) : undefined;
    const member = event.actor_member_id ? memberById(event.actor_member_id) : undefined;
    // Older drawn signatures recorded the name in the event.
    const finish = event.signer_id ? finishNames.get(event.signer_id) : undefined;
    const asSigner = member && finish && finish.memberId === member.id && signerActs.has(event.kind) &&
      (event.identity_version ?? 0) === finish.identityVersion;
    const snapshot = event.signer_id ? signedMemberForEvent(event, signerRows.get(event.signer_id)) : undefined;
    const person = snapshot ?? (member ? (asSigner ? { ...member, name: finish.name } : member)
      : event.actor_method === "email_link" ? signer : undefined);
    const previousSender = event.previous_sender_member_id ? memberById(event.previous_sender_member_id) : undefined;
    const recipient = copy ? { ...copy, name: copy.name ?? copy.email, role: "copy_recipient" as const }
      : event.email_member_id ? { ...memberById(event.email_member_id), role: "member" as const }
      : signer ? { ...signer, role: "signer" as const } : undefined;
    return {
      id: event.id, kind: event.kind, at: event.at, signerId: event.signer_id,
      actor: {
        id: person?.id ?? null,
        name: (event.closure_reason ? row.closed_by_name : null) ?? person?.name ?? t("evidence.system"), email: person?.email || null,
        identification: event.actor_method,
      },
      ip: event.ip, device: evidenceDevice(event.user_agent),
      reason: event.closure_reason ?? undefined,
      previousSender: previousSender ? { id: previousSender.id, name: previousSender.name } : undefined,
      signer: signer ? { name: signer.name, email: signer.email } : undefined,
      correction: event.kind === "corrected" ? {
        previousName: event.previous_name ?? "", previousEmail: event.previous_email ?? "",
        name: event.signer_name ?? "", email: event.signer_email ?? "",
      } : undefined,
      requestedCopy: requested ? { ...requested, name: requested.name ?? requested.email } : undefined,
      signingOrderNames: event.signing_order_names ?? undefined,
      consentVersion: event.consent_version ?? undefined,
      signatureAdoption: event.signature_adoption ?? undefined,
      seal: event.seal_time_source && event.sealed_at
        ? { source: event.seal_time_source, at: new Date(event.sealed_at).toISOString() } : undefined,
      field: event.field_id && event.field_type && event.field_page && event.field_source ? {
        id: event.field_id, type: event.field_type, label: event.field_label, page: event.field_page,
        source: event.field_source,
      } : undefined,
      email: event.email_receipt_id && event.email_kind && recipient ? {
        receiptId: event.email_receipt_id, kind: event.email_kind, providerMessageId: event.provider_message_id,
        recipient: { id: recipient.id, name: recipient.name, email: recipient.email, role: recipient.role },
      } : undefined,
    };
  });
  return {
    agreementId: row.id, reference: row.reference, title: row.title, organization,
    sender: { id: sender.id, name: sender.name, email: sender.email },
    createdAt: row.created_at, sentAt: row.sent_at, completedAt: row.completed_at,
    files, signers: people, copyRecipients, events: projectedEvents,
  };
}
