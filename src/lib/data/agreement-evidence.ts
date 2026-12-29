import { t } from "@/i18n";
import type { DrawnAdoption, SignatureAdoptionEvidence } from "@/lib/domain/drawn-signature";
import { signatureStyleLabel } from "@/lib/domain/signature-styles";
import type { AgreementDocument, AgreementEventKind, AgreementSigner, CopyRecipient, FieldType } from "./types";

export const EVIDENCE_TIME_ZONE = "Europe/Warsaw";

const timezoneOffset = new Intl.DateTimeFormat("en-GB", {
  timeZone: EVIDENCE_TIME_ZONE, timeZoneName: "longOffset",
});

export function evidenceTimezoneOffset(at: string) {
  return timezoneOffset.formatToParts(new Date(at))
    .find((part) => part.type === "timeZoneName")?.value.replace("GMT", "UTC") ?? "";
}

export function evidenceTimezoneLabel(times: readonly string[]) {
  const offsets = new Set(times.map(evidenceTimezoneOffset));
  return t("evidence.allTimes", {
    zone: EVIDENCE_TIME_ZONE, offsets: [...offsets].sort().join(t("evidence.offsetSeparator")),
  });
}

const evidenceClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: EVIDENCE_TIME_ZONE, day: "numeric", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function evidenceDateTime(at: string, withOffset = false) {
  const values = Object.fromEntries(evidenceClock.formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
  const time = `${values.day} ${values.month} ${values.year} ${values.hour}:${values.minute}:${values.second}`;
  return withOffset ? `${time} ${evidenceTimezoneOffset(at)}` : time;
}

export type EvidenceIdentification = "member" | "email_link" | "system";
type Person = { id: string; name: string; email: string };
type EvidenceContext = { ip: string | null; device: string };

export type EvidenceEvent = EvidenceContext & {
  id: string;
  kind: AgreementEventKind;
  at: string;
  signerId: string | null;
  actor: { id: string | null; name: string; email: string | null; identification: EvidenceIdentification };
  consentVersion?: number;
  requestedCopy?: Person;
  signingOrderNames?: string[];
  reason?: string;
  signer?: { name: string; email: string };
  correction?: { previousName: string; previousEmail: string; name: string; email: string };
  previousSender?: Pick<Person, "id" | "name">;
  seal?: { source: "tsa" | "clock"; at: string };
  field?: { id: string; type: FieldType; label: string | null; page: number; source: "save" | "finish" | "legacy_commit" };
  signatureAdoption?: SignatureAdoptionEvidence;
  email?: {
    receiptId: string;
    kind: NonNullable<import("@/lib/supabase/types").EventRow["email_kind"]>;
    recipient: Person & { role: "signer" | "copy_recipient" | "member" };
    providerMessageId: string | null;
  };
};

export type EvidenceSigner = AgreementSigner & EvidenceContext & {
  committedInitials?: string;
  identification: Exclude<EvidenceIdentification, "system">;
  representedOrganization?: string;
  sentAt?: string;
  consentVersion?: number;
  signatureAdoption?: SignatureAdoptionEvidence;
};

export type CompletionEvidenceSigner = EvidenceSigner & { drawnAdoption?: DrawnAdoption };

export function signatureAdoptionText(adoption: SignatureAdoptionEvidence) {
  return adoption.kind === "drawn" ? t("evidence.adoptionDrawn") :
    t("evidence.adoptionTyped", { name: t(signatureStyleLabel[adoption.style]) });
}

export type AgreementEvidence = {
  agreementId: string;
  reference: string;
  title: string;
  organization: { id: string; name: string; logoUrl?: string; companyAddress?: string | null; companyNumber?: string | null };
  sender: Person;
  createdAt: string;
  sentAt: string | null;
  completedAt: string | null;
  files: {
    original: AgreementDocument & { sha256: string };
    signed: { fileName: string; byteSize: number; sha256: string } | null;
  };
  signers: EvidenceSigner[];
  copyRecipients: CopyRecipient[];
  events: EvidenceEvent[];
};

export const identificationLabel = {
  email_link: "detail.signerMethodEmail",
  member: "detail.signerMethodMember",
  system: "evidence.system",
} as const;

export function evidenceEventText(event: EvidenceEvent) {
  const { name } = event.actor;
  switch (event.kind) {
    case "created": return t("b2.created", { name });
    case "sent": return t("evidence.sent", { name });
    case "sender_taken_over": return t("team.tookOver", {
      name, previousSender: event.previousSender?.name ?? t("evidence.memberUnavailable"),
    });
    case "opened": return t("b3.eventOpened", { name });
    case "consented": return t("b3.eventConsented", { name });
    case "signed": return t("b3.eventSigned", { name });
    case "declined": return t("closure.declinedBy", { name });
    case "voided": return t("closure.voidedBy", { name });
    case "expired": return t("schedule.eventExpired");
    case "reminded": return t("schedule.eventReminded", { name: event.email?.recipient.name ?? event.signer?.name ?? name });
    case "bounced": return t("schedule.eventBounced", event.signer ?? { name, email: "" });
    case "corrected": return t("schedule.eventCorrected", {
      actor: name, previousName: event.correction?.previousName ?? "", previousEmail: event.correction?.previousEmail ?? "",
      name: event.correction?.name ?? "", email: event.correction?.email ?? "",
    });
    case "completed": return t("b3.eventCompleted");
    case "delivered": return t("b3.eventEmailed");
    case "emailed": {
      if (!event.email) return t("evidence.emailSent");
      const { kind, recipient } = event.email;
      const label = {
        signing_request: "b2.emailed",
        signer_signed: "evidence.signedNoticeSent",
        completion: "evidence.completionEmailSent",
        agreement_declined: "closure.declineEmailSent",
        agreement_voided: "closure.voidEmailSent",
        signing_reminder: "schedule.eventReminded",
        agreement_expired: "evidence.emailSent",
        invitation_bounced: "evidence.bounceNoticeSent",
      } as const;
      return t(label[kind], { name: recipient.name });
    }
    case "copy_requested": return t("proof.copyEvent", { name, email: event.requestedCopy?.email ?? "" });
    case "order_set": return t("order.evidence", {
      names: (event.signingOrderNames ?? []).map((signer, index) => t("order.positionedName", {
        position: index + 1, name: signer,
      })).join(t("order.evidenceSeparator")),
    });
    case "field_filled": return t("evidence.fieldFilled", { name });
  }
}

export function collapseEvidenceActivity(events: EvidenceEvent[]) {
  const bySigner = new Map<string, { event: EvidenceEvent; fieldCount: number }>();
  const rows: { event: EvidenceEvent; fieldCount: number }[] = [];
  for (const event of events) {
    if (event.kind !== "field_filled" || !event.signerId) {
      rows.push({ event, fieldCount: 0 });
      continue;
    }
    const group = bySigner.get(event.signerId);
    if (group) group.fieldCount += 1;
    else {
      const row = { event, fieldCount: 1 };
      bySigner.set(event.signerId, row);
      rows.push(row);
    }
  }
  return rows;
}
