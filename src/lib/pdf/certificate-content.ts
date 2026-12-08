import { t } from "@/i18n";
import { signatureStyleLabel } from "@/lib/domain/signature-styles";
import { CONSENT_TEXT } from "@/i18n/en";
import {
  evidenceDateTime, evidenceEventText, evidenceTimezoneLabel, evidenceTimezoneOffset, identificationLabel,
  type AgreementEvidence, type CompletionEvidenceSigner, type EvidenceEvent,
} from "@/lib/data/agreement-evidence";
import type { SignatureStyle } from "@/lib/data/types";
import type { DrawnAdoption, DrawingPointer } from "@/lib/domain/drawn-signature";

export type CertificateEvidence = Omit<AgreementEvidence, "signers"> & { signers: CompletionEvidenceSigner[] };

export type CertificateBlock =
  | { kind: "heading" | "text" | "link"; text: string }
  | { kind: "pair"; label: string; text: string }
  | { kind: "fingerprint"; label: string; file: string; sha256: string }
  | { kind: "signature"; name: string; initials?: string; style: SignatureStyle; text: string }
  | { kind: "drawn-signature"; drawing: DrawnAdoption; text: string; initialsText?: string }
  | { kind: "box"; title: string; paragraphs: string[] }
  | { kind: "events"; headers: string[]; rows: string[][] };

function eventDescription(event: EvidenceEvent) {
  if (event.field) {
    const field = t(`editor.fieldType.${event.field.type}`);
    return t("certificate.fieldFilled", {
      field: event.field.label ? `${field} · ${event.field.label}` : field,
      page: event.field.page,
    });
  }
  if (event.consentVersion) return t("certificate.consentEvent", { version: event.consentVersion });
  if (event.email) return t("certificate.emailEvent", {
    event: evidenceEventText(event), email: event.email.recipient.email,
  });
  return evidenceEventText(event);
}

const drawingCaption = (pointerType: DrawingPointer) =>
  t("certificate.drawn", { pointer: t(`certificate.pointer.${pointerType}`) });

export function certificateContent(evidence: CertificateEvidence, contact: string): CertificateBlock[] {
  const { files, signers, copyRecipients, sender, organization } = evidence;
  if (!files.signed || !evidence.completedAt) throw new Error("Missing completed agreement evidence.");

  const blocks: CertificateBlock[] = [];
  const heading = (text: string) => blocks.push({ kind: "heading", text });
  const pair = (label: string, text?: string | null) => {
    if (text) blocks.push({ kind: "pair", label, text });
  };
  const seal = evidence.events.find((event) => event.kind === "completed")?.seal;
  const sentBy = evidence.events.find((event) => event.kind === "sent" && event.actor.identification === "member")?.actor ?? sender;
  const takeovers = evidence.events.filter((event) => event.kind === "sender_taken_over").reverse();
  const times = [
    evidence.createdAt, evidence.sentAt, evidence.completedAt, seal?.at, ...evidence.events.map((event) => event.at),
    ...signers.flatMap((signer) => [signer.sentAt, signer.openedAt, signer.consentedAt, signer.signedAt]),
    ...copyRecipients.map((copy) => copy.sentAt),
  ].filter((at): at is string => Boolean(at));
  const needsOffset = new Set(times.map(evidenceTimezoneOffset)).size > 1;
  const date = (at: string) => evidenceDateTime(at, needsOffset);
  const time = (label: string, at?: string | null) => pair(label, at ? date(at) : undefined);
  heading(t("certificate.agreement"));
  pair(t("certificate.id"), evidence.reference);
  pair(t("certificate.title"), evidence.title);
  pair(t("certificate.sender"), [sentBy.name, sentBy.email].filter(Boolean).join(", "));
  pair(t("certificate.organization"), organization.name);
  if (organization.companyAddress) pair(t("certificate.companyAddress"), organization.companyAddress);
  if (organization.companyNumber) pair(t("certificate.companyNumber"), organization.companyNumber);
  time(t("certificate.created"), evidence.createdAt);
  time(t("certificate.sent"), evidence.sentAt);
  time(t("certificate.completed"), evidence.completedAt);
  pair(t("certificate.timezone"), evidenceTimezoneLabel(times));

  heading(t("certificate.files"));
  pair(t("certificate.original"), files.original.originalFileName
    ? t(files.original.pageCount === 1 ? "certificate.convertedOne" : "certificate.converted", {
        name: files.original.originalFileName, pages: files.original.pageCount,
      })
    : files.original.fileName);
  blocks.push(
    { kind: "fingerprint", label: t("certificate.originalHash"),
      file: t("certificate.frozenFile", { name: files.original.fileName }), sha256: files.original.sha256 },
    { kind: "fingerprint", label: t("certificate.signedHash"),
      file: t("certificate.signedFile", { name: files.signed.fileName }), sha256: files.signed.sha256 },
  );
  blocks.push({ kind: "text", text: t("evidence.fingerprintHint") });
  pair(t("seal.heading"), seal ? t(seal.source === "tsa" ? "certificate.sealTsa" : "certificate.sealClock", {
    time: date(seal.at),
  }) : undefined);
  pair(t("certificate.marks"), t("certificate.marksText"));

  heading(t("certificate.signers"));
  signers.forEach((signer, index) => {
    heading(t("certificate.signer", { position: index + 1, total: signers.length, name: signer.name }));
    pair(t("certificate.email"), signer.email);
    pair(t("certificate.represents"), signer.representedOrganization);
    pair(t("certificate.identifiedBy"), t(identificationLabel[signer.identification]));
    pair(t("certificate.ip"), signer.ip ?? t("certificate.ipNotRecorded"));
    pair(t("certificate.device"), signer.device);
    if (signer.drawnAdoption) blocks.push({
      kind: "drawn-signature", drawing: signer.drawnAdoption,
      text: drawingCaption(signer.drawnAdoption.signature.pointerType),
      initialsText: signer.drawnAdoption.initials && drawingCaption(signer.drawnAdoption.initials.pointerType),
    });
    else if (signer.adoptedStyle) blocks.push({
      kind: "signature", name: signer.name, initials: signer.committedInitials, style: signer.adoptedStyle,
      text: t("certificate.adopted", { style: t(signatureStyleLabel[signer.adoptedStyle]) }),
    });
    time(t("certificate.consented"), signer.consentedAt);
    time(t("certificate.sent"), signer.sentAt);
    time(t("certificate.opened"), signer.openedAt);
    time(t("certificate.signed"), signer.signedAt);
  });

  if (copyRecipients.length) {
    heading(t("certificate.copies"));
    for (const copy of copyRecipients) {
      pair(copy.name ? `${copy.name} · ${copy.email}` : copy.email,
        copy.sentAt ? t("certificate.copySent", { time: date(copy.sentAt) })
          : t("certificate.copyPending", { time: date(evidence.completedAt) }));
    }
  }

  blocks.push({
    kind: "box", title: t("proof.how"),
    paragraphs: [
      t("certificate.howSender", { name: sentBy.name, organization: organization.name }),
      ...takeovers.map((event) => t("certificate.howTakeover", { change: evidenceEventText(event), time: date(event.at) })),
      ...signers.map((signer) => signer.identification === "member"
        ? t("certificate.howMember", { name: signer.name, organization: organization.name })
        : t("certificate.howEmail", { name: signer.name })),
      t("proof.simple"),
    ],
  });
  blocks.push({ kind: "link", text: contact });

  heading(t("certificate.events"));
  blocks.push({
    kind: "events",
    headers: [t("certificate.time"), t("certificate.event"), t("certificate.person"), t("certificate.ip"), t("certificate.device")],
    rows: [...evidence.events].reverse().map((event) => [
      date(event.at), eventDescription(event), event.actor.name, event.ip ?? t("certificate.empty"), event.device,
    ]),
  });

  const consents = new Map<number, string[]>();
  for (const signer of signers) {
    if (!signer.consentVersion) continue;
    const names = consents.get(signer.consentVersion) ?? [];
    names.push(signer.name);
    consents.set(signer.consentVersion, names);
  }
  for (const [version, names] of [...consents].sort(([left], [right]) => left - right)) {
    const consent = CONSENT_TEXT[version as keyof typeof CONSENT_TEXT];
    if (!consent) throw new Error(`Missing published consent version ${version}.`);
    blocks.push({
      kind: "box", title: t("certificate.consentVersion", { version }),
      paragraphs: [t("certificate.consentBy", { names: names.join(", ") }), consent.heading, consent.body,
        consent.detailsSummary, consent.bullet1, consent.bullet2, consent.bullet3, consent.agreeCheckbox],
    });
  }
  return blocks;
}
