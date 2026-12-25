import "server-only";

import { z } from "zod";
import { deriveSigningToken, generateSignerToken, hashSignerToken } from "@/lib/auth/signer-token";
import { formatDate, t } from "@/i18n";
import { getStoredMemberProfile } from "@/lib/auth/session";
import { completionFileHref, completionFileName } from "@/lib/data/completion-files";
import { signedPdfName } from "@/lib/data/real/completion";
import { fileSizeLabel } from "@/lib/data/real/documents";
import { checkDb } from "@/lib/data/real/request";
import { publicSignerColumns, signerView } from "@/lib/data/real/signing-projection";
import { legacySignerProfile } from "@/lib/data/real/signer-profiles";
import type { AgreementSigner } from "@/lib/data/types";
import { normalizeEmail } from "@/lib/domain/rules";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, ClaimedAgreementUpdate } from "@/lib/supabase/types";
import { signingMessageSchema, type AgreementUpdateMessage } from "./signing-message";
import { signingFromName } from "./sender";
import { renderAgreementClosureEmail, renderCompletedSenderEmail, renderCompletionCopyEmail, renderScheduleSenderEmail,
  renderSignerSignedEmail, renderSigningReminderEmail } from "./templates";

export async function loadAgreementEmailContext(row: AgreementRow) {
  const db = getSupabaseAdmin();
  const [profile, document, signers, copies] = await Promise.all([
    getStoredMemberProfile(row.workspace_id, row.sender_id, { freshClerkUser: true, freshClerkOrganization: true }),
    db.from("documents").select("file_name, page_count").eq("workspace_id", row.workspace_id)
      .eq("id", row.document_id).single(),
    db.from("agreement_signers").select(publicSignerColumns).eq("workspace_id", row.workspace_id)
      .eq("agreement_id", row.id).order("position"),
    db.from("agreement_copy_recipients").select("id, name, email, requested_by_member_id").eq("workspace_id", row.workspace_id)
      .eq("agreement_id", row.id).order("position"),
  ]);
  for (const result of [document, signers, copies]) checkDb(result.error);
  if (!document.data) throw new Error("Missing agreement document.");
  return {
    profile, document: document.data, copies: copies.data ?? [],
    signers: await Promise.all((signers.data ?? []).map(async (signer): Promise<AgreementSigner & { deliveryEmail?: string }> => {
      const { signed_member_identity, ...assignment } = signer;
      const member = await legacySignerProfile(assignment, profile.member, true);
      return {
        ...signerView(signer, member),
        ...(signed_member_identity && { deliveryEmail: assignment.display_email ?? assignment.email ?? member?.email ?? "" }),
      };
    })),
  };
}

type MailContext = Awaited<ReturnType<typeof loadAgreementEmailContext>>;

export function updateRecipient(claimed: ClaimedAgreementUpdate, context: MailContext) {
  const sender = context.profile.member;
  if (claimed.member_id === sender.id) return { name: sender.name, email: sender.email };
  const signer = claimed.signer_id
    ? context.signers.find((s) => s.id === claimed.signer_id)
    : undefined;
  const recipient = claimed.signer_id
    ? signer && { ...signer, email: signer.deliveryEmail ?? signer.email }
    : context.copies.find((c) => c.id === claimed.copy_recipient_id);
  if (!recipient) return null;
  if (claimed.kind === "agreement_voided" || claimed.kind === "signing_reminder") {
    return "memberId" in recipient && recipient.memberId === sender.id ? sender : recipient;
  }
  if (!("requested_by_member_id" in recipient && recipient.requested_by_member_id) &&
      normalizeEmail(recipient.email) === normalizeEmail(sender.email)) return null;
  return recipient;
}

const days90Ms = 90 * 24 * 60 * 60 * 1000;
const maxMessageBytes = 10_000_000;

function postmarkFilesFit(files: readonly number[], message: Pick<AgreementUpdateMessage, "subject" | "html" | "text">) {
  const attachmentBytes = files.reduce((total, size) => {
    const base64 = 4 * Math.ceil(size / 3);
    return total + base64 + 2 * Math.ceil(base64 / 76);
  }, 0);
  const bodyBytes = Buffer.byteLength(message.subject + message.html + message.text);
  return attachmentBytes + bodyBytes + 4096 <= maxMessageBytes;
}

export async function prepareUpdate(
  row: AgreementRow, claimed: ClaimedAgreementUpdate, context: MailContext,
  recipient: NonNullable<ReturnType<typeof updateRecipient>>, appBaseUrl: string, postmarkSubjectPrefix?: string,
  signingLinkSecret?: string, abuseReportEmail?: string,
): Promise<{ message: AgreementUpdateMessage; hash: string | null }> {
  const { profile, signers, copies, document } = context;
  const { member, organization } = profile;
  const agreementUrl = new URL("/agreements/" + row.id, appBaseUrl).href;
  const base = {
    appBaseUrl, abuseReportEmail, agreementTitle: row.title, orgName: organization.name, orgLogoKind: organization.logoKind,
    senderName: member.name, timezone: organization.timezone,
  };
  if (claimed.kind === "signing_reminder") {
    const signer = signers.find((person) => person.id === claimed.signer_id);
    if (!signer || !row.expires_at) throw new Error("Missing reminder context.");
    const db = getSupabaseAdmin();
    const [identity, invitation] = await Promise.all([
      db.from("agreement_signers").select("link_seed, token_hash")
        .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id).eq("id", signer.id)
        .eq("identity_version", signer.identityVersion ?? 0).single(),
      db.from("email_outbox").select("mailbox_message").eq("workspace_id", row.workspace_id).eq("agreement_id", row.id)
        .eq("signer_id", signer.id).eq("identity_version", signer.identityVersion ?? 0)
        .eq("kind", "signing_request").eq("status", "sent").maybeSingle(),
    ]);
    checkDb(identity.error);
    checkDb(invitation.error);
    const parsed = signingMessageSchema.safeParse(invitation.data?.mailbox_message);
    const seed = identity.data?.link_seed;
    const token = seed && signingLinkSecret ? deriveSigningToken(seed, signingLinkSecret) : undefined;
    const signingUrl = signer.memberId ? new URL(agreementUrl + "/sign").href :
      token && hashSignerToken(token) === identity.data?.token_hash ? new URL("/sign/" + token, appBaseUrl).href :
      parsed.data?.signing_url;
    if (!signingUrl) throw new Error("Missing original signing link.");
    const fromName = profile.signingFromName ?? signingFromName(member.name);
    const mail = renderSigningReminderEmail({
      ...base, senderEmail: member.email, at: claimed.claimed_at, recipientEmail: recipient.email,
      fromName,
      orgLogoUrl: organization.logoUrl, companyAddress: organization.companyAddress, companyNumber: organization.companyNumber,
      expiresAt: row.expires_at, signingUrl, memberSigner: Boolean(signer.memberId), pages: document.page_count,
      lastInOrder: Boolean(row.sign_in_order && signers.length > 1 && signers.at(-1)?.id === signer.id),
      signers: signers.filter((person) => person.id === signer.id || person.signedAt).map((person) => ({
        ...person, name: person.id === signer.id ? t("schedule.email.you") : person.name,
        status: person.signedAt ? "signed" : "waiting",
        statusLabel: person.signedAt ? t("schedule.email.reminderSigned", { date: formatDate(person.signedAt, organization.timezone) })
          : t("schedule.email.reminderWaiting"),
      })),
    });
    return { message: { subject: mail.subject, html: mail.html, text: mail.text, signing_url: signingUrl, recipient_email: recipient.email,
      reply_to: z.email().safeParse(member.email).data, signing_from_name: fromName }, hash: null };
  }
  if (claimed.kind === "invitation_bounced" || claimed.kind === "agreement_expired") {
    if (!claimed.event_id) throw new Error("Missing schedule event.");
    const event = await getSupabaseAdmin().from("agreement_events").select("at, signer_id, signer_name, signer_email")
      .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id).eq("id", claimed.event_id).single();
    checkDb(event.error);
    if (!event.data) throw new Error("Missing schedule event.");
    const bounced = signers.find((person) => person.id === event.data?.signer_id);
    const actionUrl = claimed.kind === "invitation_bounced" && event.data.signer_id
      ? agreementUrl + "?correct=" + encodeURIComponent(event.data.signer_id) : agreementUrl;
    const mail = renderScheduleSenderEmail({
      ...base, senderEmail: member.email, at: event.data.at, recipientEmail: recipient.email, agreementUrl: actionUrl,
      ...(claimed.kind === "invitation_bounced" ? {
        kind: "invitation-bounced", name: event.data.signer_name ?? bounced?.name ?? "",
        email: event.data.signer_email ?? bounced?.email ?? "",
      } : {
        kind: "agreement-expired", expiresAt: row.expires_at ?? event.data.at,
        signers: signers.map((person) => ({
          ...person, status: person.signedAt ? "signed" : "waiting",
          statusLabel: person.signedAt ? t("schedule.email.reminderSigned", { date: formatDate(person.signedAt, organization.timezone) })
            : t("schedule.email.expiredUnsigned"),
        })),
      }),
    });
    return { message: { subject: mail.subject, html: mail.html, text: mail.text, agreement_url: actionUrl }, hash: null };
  }
  if (claimed.kind === "signer_signed") {
    if (!claimed.event_id) throw new Error("Missing signature event.");
    const event = await getSupabaseAdmin().from("agreement_events").select("at, signer_id")
      .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id).eq("id", claimed.event_id).single();
    checkDb(event.error);
    const signed = signers.find((s) => s.id === event.data?.signer_id);
    if (!signed || !event.data) throw new Error("Missing signer update event.");
    const at = event.data.at;
    const email = renderSignerSignedEmail({
      ...base, senderEmail: member.email, signedByName: signed.name, signedAtIso: at, agreementUrl,
      signInOrder: row.sign_in_order,
      signers: signers.map((s) => ({
        ...s, signedAtIso: s.signedAt && s.signedAt <= at ? s.signedAt : undefined,
      })),
    });
    return { message: { subject: email.subject, html: email.html, text: email.text, agreement_url: agreementUrl }, hash: null };
  }
  if (claimed.kind === "agreement_declined" || claimed.kind === "agreement_voided") {
    if (!claimed.event_id) throw new Error("Missing closure event.");
    const event = await getSupabaseAdmin().from("agreement_events").select("at, closure_reason")
      .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id).eq("id", claimed.event_id).single();
    checkDb(event.error);
    if (!event.data?.closure_reason || !row.closed_by_name) throw new Error("Missing agreement closure evidence.");
    const email = renderAgreementClosureEmail({
      ...base, senderEmail: member.email, actorName: row.closed_by_name,
      reason: event.data.closure_reason, at: event.data.at, recipientEmail: recipient.email,
      ...(claimed.kind === "agreement_declined"
        ? { kind: "agreement-declined", agreementUrl }
        : { kind: "agreement-voided", signedAt: signers.find((signer) => signer.id === claimed.signer_id)?.signedAt }),
    });
    return { message: {
      subject: email.subject, html: email.html, text: email.text,
      ...(claimed.kind === "agreement_declined" ? { agreement_url: agreementUrl } : {}),
      ...(claimed.kind === "agreement_voided" && z.email().safeParse(member.email).success ? { reply_to: member.email } : {}),
    }, hash: null };
  }

  if (!row.completed_at || !row.signed_pdf_byte_size) throw new Error("Missing signed PDF.");
  const token = generateSignerToken();
  const downloadUrl = new URL("/download/" + token, appBaseUrl).href;
  const certificateSize = row.certificate_byte_size;
  if (row.certificate_required && (!certificateSize || !row.certificate_sha256)) throw new Error("Missing certificate.");
  const signedUrl = certificateSize ? completionFileHref(downloadUrl, "signed") : downloadUrl;
  const certificate = certificateSize ? {
    fileName: completionFileName(row.title, row.reference, "certificate"), meta: fileSizeLabel(certificateSize),
    href: completionFileHref(downloadUrl, "certificate"),
  } : undefined;
  const completed = {
    ...base, completedAtIso: row.completed_at,
    signedPdfFileName: certificate ? completionFileName(row.title, row.reference, "signed") : signedPdfName(document.file_name),
    certificate, allFilesHref: certificate ? downloadUrl : undefined,
    pageCount: document.page_count, fileSizeLabel: fileSizeLabel(row.signed_pdf_byte_size), signedPdfHref: signedUrl,
    linkExpiresAtIso: new Date(Date.parse(claimed.claimed_at) + days90Ms).toISOString(),
    signers: signers.map((s) => {
      if (!s.signedAt) throw new Error("Missing committed signature.");
      return { ...s, signedAtIso: s.signedAt, isSender: s.memberId === member.id };
    }),
  };
  const toSender = claimed.member_id === member.id;
  function render(deliveryMode: "attached" | "large-file-link") {
    return toSender
      ? renderCompletedSenderEmail({
          ...completed, deliveryMode, senderEmail: member.email, agreementUrl,
          otherRecipients: [...signers.filter((s) => s.memberId !== member.id)
            .map((s) => ({ name: s.name, email: s.deliveryEmail ?? s.email })), ...copies.filter((copy) => !copy.requested_by_member_id)]
            .filter((person) => normalizeEmail(person.email) !== normalizeEmail(member.email))
            .map((person) => person.name || person.email),
        })
      : renderCompletionCopyEmail({
          ...completed, deliveryMode, recipientEmail: recipient.email, recipientName: recipient.name ?? "",
        });
  }
  let email = render(row.signed_pdf_byte_size <= maxMessageBytes ? "attached" : "large-file-link");
  const fileSizes = certificateSize ? [row.signed_pdf_byte_size, certificateSize] : [row.signed_pdf_byte_size];
  if ((certificate || postmarkSubjectPrefix !== undefined) && email.attachments.length &&
      !postmarkFilesFit(fileSizes, { ...email, subject: (postmarkSubjectPrefix ?? "") + email.subject })) {
    email = render("large-file-link");
  }
  const message: AgreementUpdateMessage = {
    subject: email.subject, html: email.html, text: email.text, download_url: downloadUrl,
    ...(z.email().safeParse(recipient.email).success ? { recipient_email: recipient.email } : {}),
    ...(toSender ? { agreement_url: agreementUrl } : {}),
    ...(certificate ? { signed_url: signedUrl, certificate_url: certificate.href } : {}),
    ...(email.attachments.length ? {
      attachment_name: completed.signedPdfFileName, certificate_attachment_name: certificate?.fileName,
    } : {}),
    ...(z.email().safeParse(member.email).success && !toSender ? { reply_to: member.email } : {}),
  };
  return { message, hash: hashSignerToken(token) };
}
