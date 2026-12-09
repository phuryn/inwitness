import { formatDate, formatDateTime, formatShortDateTime, joinNames, t } from "@/i18n";
import type { OrgLogoKind, SignerColorSlot } from "@/lib/data";
import type { Organization } from "@/lib/data/types";
import { resolveAbuseReportEmail } from "./abuse-address";
import { INWITNESS_NOTIFICATION_ADDRESS } from "./sender";

export const DEFAULT_APP_BASE_URL = "https://inwitness.app";

export type P1EmailId =
  | "sign-request"
  | "signer-signed"
  | "agreement-declined"
  | "agreement-voided"
  | "signing-reminder"
  | "invitation-bounced"
  | "agreement-expired"
  | "usage-notice"
  | "completed-sender"
  | "completion-copy";

export type CompletionDeliveryMode = "attached" | "large-file-link";
type EmailCompanyIdentity = Pick<Organization, "companyAddress" | "companyNumber"> & { orgLogoUrl?: string };

export interface EmailAttachmentSummary {
  fileName: string;
  meta: string;
  href: string;
}

export interface EmailSignerRow {
  name: string;
  initials: string;
  colorSlot: SignerColorSlot;
  status: "signed" | "waiting";
  statusLabel: string;
}

export interface RenderedP1Email extends EmailCompanyIdentity {
  id: P1EmailId;
  appBaseUrl: string;
  subject: string;
  fromDisplay: string;
  fromAddress: string;
  fromInitials: string;
  replyTo?: string;
  toDisplay: string;
  sentAtLabel: string;
  brandKind: "sender-org" | "inwitness-for-org";
  orgName: string;
  orgLogoKind: OrgLogoKind;
  lead: string;
  note?: { text: string; author: string };
  bodyLines: string[];
  signers?: EmailSignerRow[];
  attachments: EmailAttachmentSummary[];
  downloadLinks?: { label: string; href: string }[];
  primaryCta?: { label: string; href: string; isDownload?: boolean };
  secondaryCta?: { label: string; href: string };
  infoLine?: string;
  expiryLine?: string;
  footerReason: string;
  abuseReportEmail: string;
  showHowSigningWorks: boolean;
  howSigningWorksHref?: string;
  html: string;
  text: string;
}

/**
 * Resolves an email path or URL against an absolute `http(s)://` app base URL
 * so transactional emails never contain relative links that break in an inbox.
 */
export function toAbsoluteAppUrl(
  appBaseUrl: string,
  pathOrUrl: string
): string {
  const trimmedBase = appBaseUrl.trim();
  let parsedBase: URL;
  try {
    parsedBase = new URL(trimmedBase);
  } catch {
    throw new Error(`Invalid absolute appBaseUrl: "${appBaseUrl}"`);
  }
  if (parsedBase.protocol !== "https:" && parsedBase.protocol !== "http:") {
    throw new Error(`appBaseUrl must use http or https: "${appBaseUrl}"`);
  }
  const normalizedBase = parsedBase.toString().endsWith("/")
    ? parsedBase.toString()
    : `${parsedBase.toString()}/`;
  return new URL(pathOrUrl, normalizedBase).toString();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function appendReportDeletionDetails<T extends { text: string; html: string }>(
  message: T, workspaceName: string, deletedAt: string | null,
): T {
  const details = deletedAt
    ? t("abuse.mailDeleted", { workspaceName, deletedAt: formatDateTime(deletedAt) })
    : t("abuse.mailDeletedTimeUnknown", { workspaceName });
  return { ...message, text: `${message.text}\n\n${details}`, html: `${message.html}<p>${escapeHtml(details)}</p>` };
}

function privacyFooter(appBaseUrl: string) {
  const href = toAbsoluteAppUrl(appBaseUrl, "/privacy");
  const label = t("emails.footer.privacy");
  return {
    html: `<p style="margin:0 0 6px;font-size:13px;color:#5A6372;"><a href="${escapeHtml(href)}" style="color:#2447C2;text-decoration:underline;">${escapeHtml(label)}</a></p>`,
    text: `${label}: ${href}`,
  };
}

/** Covers persisted mail rendered before the privacy footer was added. */
export function withPrivacyEmailLink<T extends { html: string; text: string }>(message: T, appBaseUrl: string): T {
  const link = privacyFooter(appBaseUrl);
  const hasHtml = message.html.includes(link.html);
  const hasText = message.text.split(/\r?\n/u).includes(link.text);
  if (hasHtml && hasText) return message;
  const html = hasHtml ? message.html : message.html.includes("</body>")
    ? message.html.replace("</body>", () => `${link.html}</body>`)
    : `${message.html}\n${link.html}`;
  return { ...message, html, text: hasText ? message.text : `${message.text}\n${link.text}` };
}

function pageCountText(pageCount: number): string {
  return pageCount === 1
    ? t("common.pageOne")
    : t("common.pageMany", { count: pageCount });
}

interface CompletionDeliveryInput {
  appBaseUrl: string;
  deliveryMode: CompletionDeliveryMode;
  signedPdfFileName: string;
  pageCount: number;
  fileSizeLabel: string;
  signedPdfHref: string;
  certificate?: EmailAttachmentSummary;
  allFilesHref?: string;
  linkExpiresAtIso?: string;
  timezone?: string;
}

interface CompletionDeliveryResult {
  isLargeFile: boolean;
  attachments: EmailAttachmentSummary[];
  downloadLinks?: RenderedP1Email["downloadLinks"];
  downloadCta?: { label: string; href: string; isDownload: true };
  expiryLine?: string;
}

/**
 * Shared attachment-or-download-link delivery logic used by both completion emails
 * (`renderCompletedSenderEmail` and `renderCompletionCopyEmail`).
 */
export function buildCompletionDelivery(
  input: CompletionDeliveryInput
): CompletionDeliveryResult {
  const absolutePdfHref = toAbsoluteAppUrl(
    input.appBaseUrl,
    input.signedPdfHref
  );
  const isLargeFile = input.deliveryMode === "large-file-link";
  const certificate = input.certificate && {
    ...input.certificate, href: toAbsoluteAppUrl(input.appBaseUrl, input.certificate.href),
  };
  const allFiles = input.allFilesHref && {
    label: t("emails.completed.proofFiles"), href: toAbsoluteAppUrl(input.appBaseUrl, input.allFilesHref),
  };
  if (isLargeFile) {
    return {
      isLargeFile: true,
      attachments: [],
      downloadLinks: certificate ? [
        { label: t("emails.completed.copyDownloadCta"), href: absolutePdfHref },
        { label: t("emails.completed.proofCertificate"), href: certificate.href },
        ...(allFiles ? [allFiles] : []),
      ] : undefined,
      downloadCta: certificate ? undefined : {
        label: t("emails.completed.copyDownloadCta"),
        href: absolutePdfHref,
        isDownload: true,
      },
      expiryLine: input.linkExpiresAtIso
        ? t("emails.completed.copyLinkExpiry", {
            date: formatDate(input.linkExpiresAtIso, input.timezone),
          })
        : undefined,
    };
  }

  return {
    isLargeFile: false,
    downloadLinks: allFiles ? [allFiles] : undefined,
    attachments: [
      {
        fileName: input.signedPdfFileName,
        meta: `${pageCountText(input.pageCount)} · ${input.fileSizeLabel}`,
        href: absolutePdfHref,
      },
      ...(certificate ? [certificate] : []),
    ],
  };
}

function buildTransactionalHtml(
  email: Omit<RenderedP1Email, "html" | "text">
): string {
  const brandHtml =
    email.brandKind === "sender-org"
      ? `<div style="margin:0 0 16px;">${email.orgLogoUrl ? `<img src="${escapeHtml(email.orgLogoUrl)}" alt="" width="44" height="44" style="display:block;object-fit:contain;margin:0 0 8px;">` : ""}<p style="margin:0;font-weight:600;font-size:16px;color:#19202A;">${escapeHtml(email.orgName)}</p>${companyLines(email).map((line) => `<p style="margin:2px 0 0;font-size:13px;color:#5A6372;white-space:pre-line;">${escapeHtml(line)}</p>`).join("")}</div>`
      : `<p style="margin:0 0 16px;font-weight:600;font-size:15px;color:#19202A;">${escapeHtml(t("app.name"))} <span style="font-weight:400;color:#5A6372;">${escapeHtml(t("emails.brandFor", { orgName: email.orgName }))}</span></p>`;

  const noteHtml = email.note
    ? `<blockquote style="margin:16px 0;padding:12px 16px;background:#F4F5F7;border-radius:8px;color:#19202A;"><p style="margin:0 0 4px;">${escapeHtml(email.note.text)}</p><p style="margin:0;font-size:13px;color:#5A6372;">${escapeHtml(email.note.author)}</p></blockquote>`
    : "";

  const signersHtml = email.signers?.length
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0;border-top:1px solid #E2E5EA;">${email.signers
        .map(
          (row) =>
            `<tr><td style="padding:10px 0;border-bottom:1px solid #E2E5EA;font-size:14px;color:#19202A;">${escapeHtml(row.name)}</td><td align="right" style="padding:10px 0;border-bottom:1px solid #E2E5EA;font-size:13px;color:#5A6372;">${escapeHtml(row.statusLabel)}</td></tr>`
        )
        .join("")}</table>`
    : "";

  const bodyHtml = email.bodyLines
    .map(
      (line) =>
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.5;color:#19202A;">${escapeHtml(line)}</p>`
    )
    .join("");

  const ctaHtml = email.primaryCta
    ? `<p style="margin:18px 0 10px;"><a href="${escapeHtml(email.primaryCta.href)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#2447C2;color:#FFFFFF;font-weight:600;font-size:15px;text-decoration:none;">${escapeHtml(email.primaryCta.label)}</a></p>`
    : "";

  const secondaryCtaHtml = email.secondaryCta
    ? `<p style="margin:0 0 14px;font-size:14px;"><a href="${escapeHtml(email.secondaryCta.href)}" style="color:#2447C2;text-decoration:underline;">${escapeHtml(email.secondaryCta.label)}</a></p>`
    : "";

  const infoHtml = email.infoLine
    ? `<p style="margin:0 0 14px;font-size:13.5px;color:#5A6372;">${escapeHtml(email.infoLine)}</p>`
    : "";

  const expiryHtml = email.expiryLine
    ? `<p style="margin:0 0 14px;font-size:13.5px;color:#5A6372;">${escapeHtml(email.expiryLine)}</p>`
    : "";

  const attachHtml = email.attachments.length
    ? `<div style="margin:14px 0;padding:10px 12px;border:1px solid #E2E5EA;border-radius:8px;background:#F4F5F7;font-size:13.5px;color:#19202A;">${email.attachments
        .map(
          (att) =>
            `<div><a href="${escapeHtml(att.href)}" style="color:#2447C2;">${escapeHtml(att.fileName)}</a> <span style="color:#5A6372;">(${escapeHtml(att.meta)})</span></div>`
        )
        .join("")}</div>`
    : "";

  const howLinkHtml =
    email.showHowSigningWorks && email.howSigningWorksHref
      ? `<p style="margin:0 0 6px;"><a href="${escapeHtml(email.howSigningWorksHref)}" style="color:#2447C2;text-decoration:underline;">${escapeHtml(t("emails.footer.howSigningWorks"))}</a></p>`
      : "";

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    `<style>
      @media (prefers-color-scheme: dark) {
        .mail-background { background:#14181E !important; color:#E7EAEF !important; }
        .mail-paper { background:#1E242C !important; border-color:#2E3540 !important; }
        .mail-paper [style*="color:#19202A"] { color:#E7EAEF !important; }
        .mail-paper [style*="color:#5A6372"] { color:#A0A9B6 !important; }
        .mail-paper [style*="color:#2447C2"] { color:#8EA6F4 !important; }
        .mail-paper [style*="background:#F4F5F7"] { background:#252C35 !important; }
        .mail-paper [style*="#E2E5EA"] { border-color:#2E3540 !important; }
      }
    </style>`,
    `<title>${escapeHtml(email.subject)}</title>`,
    "</head>",
    '<body class="mail-background" style="margin:0;padding:24px;background:#E8EBEF;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;color:#19202A;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0">',
    '<tr><td align="center">',
    '<table class="mail-paper" role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid #E2E5EA;border-radius:12px;padding:24px;">',
    "<tr><td>",
    brandHtml,
    `<p style="margin:0 0 14px;font-size:13px;color:#5A6372;">${escapeHtml(email.sentAtLabel)}</p>`,
    `<p style="margin:0 0 14px;font-size:18px;line-height:1.3;color:#19202A;">${escapeHtml(email.lead)}</p>`,
    noteHtml,
    signersHtml,
    bodyHtml,
    attachHtml,
    ctaHtml,
    secondaryCtaHtml,
    ...(email.downloadLinks ?? []).map((link) =>
      `<p style="margin:0 0 10px;"><a href="${escapeHtml(link.href)}" style="color:#2447C2;">${escapeHtml(link.label)}</a></p>`),
    infoHtml,
    expiryHtml,
    '<hr style="border:0;border-top:1px solid #E2E5EA;margin:20px 0 14px;">',
    `<p style="margin:0 0 6px;font-size:13px;color:#5A6372;">${escapeHtml(email.footerReason)}</p>`,
    howLinkHtml,
    privacyFooter(email.appBaseUrl).html,
    `<p style="margin:0 0 6px;font-size:13px;color:#5A6372;">${escapeHtml(t("emails.footer.notExpecting"))} <a href="mailto:${escapeHtml(email.abuseReportEmail)}" style="color:#2447C2;text-decoration:underline;">${escapeHtml(t("emails.footer.report"))}</a></p>`,
    `<p style="margin:0;font-size:13px;color:#5A6372;">${escapeHtml(t("emails.footer.sentBy"))}</p>`,
    "</td></tr>",
    "</table>",
    "</td></tr>",
    "</table>",
    "</body>",
    "</html>",
  ].join("\n");
}

function buildPlainText(
  email: Omit<RenderedP1Email, "html" | "text">
): string {
  const lines: string[] = [
    `Subject: ${email.subject}`,
    `From: ${email.fromDisplay} <${email.fromAddress}>`,
  ];
  if (email.replyTo) {
    lines.push(`Reply-To: ${email.replyTo}`);
  }
  lines.push(`To: ${email.toDisplay}`, email.sentAtLabel, "", ...companyLines(email), email.lead);

  if (email.note) {
    lines.push("", `"${email.note.text}"`, `— ${email.note.author}`);
  }
  if (email.signers?.length) {
    lines.push("");
    for (const row of email.signers) {
      lines.push(`- ${row.name}: ${row.statusLabel}`);
    }
  }
  for (const line of email.bodyLines) {
    lines.push("", line);
  }
  if (email.attachments.length) {
    lines.push("");
    for (const att of email.attachments) {
      lines.push(`Attachment: ${att.fileName} (${att.meta}) — ${att.href}`);
    }
  }
  if (email.primaryCta) {
    lines.push("", `${email.primaryCta.label}: ${email.primaryCta.href}`);
  }
  if (email.secondaryCta) {
    lines.push("", `${email.secondaryCta.label}: ${email.secondaryCta.href}`);
  }
  for (const link of email.downloadLinks ?? []) lines.push("", `${link.label}: ${link.href}`);
  if (email.infoLine) {
    lines.push("", email.infoLine);
  }
  if (email.expiryLine) {
    lines.push("", email.expiryLine);
  }
  if (email.showHowSigningWorks && email.howSigningWorksHref) {
    lines.push(
      "",
      `${t("emails.footer.howSigningWorks")}: ${email.howSigningWorksHref}`
    );
  }
  lines.push(privacyFooter(email.appBaseUrl).text, "", "---", email.footerReason, t("emails.footer.sentBy"));
  return lines.join("\n");
}

function finalizeEmail(
  base: Omit<
    RenderedP1Email,
    "html" | "text" | "fromDisplay" | "fromAddress" | "fromInitials" | "abuseReportEmail"
  > & { abuseReportEmail?: string }
): RenderedP1Email {
  const fromDisplay = t("app.name");
  const email = {
    ...base,
    abuseReportEmail: resolveAbuseReportEmail(base.appBaseUrl, base.abuseReportEmail),
    fromDisplay,
    fromAddress: INWITNESS_NOTIFICATION_ADDRESS,
    fromInitials: fromDisplay.slice(0, 1),
  };
  return {
    ...email,
    html: buildTransactionalHtml(email),
    text: buildPlainText(email),
  };
}

function companyLines(email: EmailCompanyIdentity) {
  return [
    ...(email.companyAddress ? [email.companyAddress] : []),
    ...(email.companyNumber ? [t("organization.numberLine", { number: email.companyNumber })] : []),
  ];
}

export interface SigningRequestEmailInput extends EmailCompanyIdentity {
  appBaseUrl: string;
  abuseReportEmail?: string;
  subject?: string;
  agreementTitle: string;
  pageCount: number;
  orgName: string;
  orgLogoKind: OrgLogoKind;
  senderName: string;
  senderFirstName: string;
  senderEmail: string;
  signerName: string;
  signerEmail: string;
  note?: string;
  signingUrl: string;
  sentAtIso: string;
  timezone?: string;
  memberSigner?: boolean;
  order?: { position: number; total: number; predecessor?: string };
  replaces?: { title: string; reference: string };
}

export function renderSigningRequestEmail(
  input: SigningRequestEmailInput
): RenderedP1Email {
  const signingHref = toAbsoluteAppUrl(input.appBaseUrl, input.signingUrl);
  const howSigningWorksHref = toAbsoluteAppUrl(
    input.appBaseUrl,
    "/how-signing-works"
  );

  return finalizeEmail({
    id: "sign-request",
    appBaseUrl: input.appBaseUrl,
    abuseReportEmail: input.abuseReportEmail,
    subject: input.order?.predecessor ? t("order.email.subject", { title: input.agreementTitle })
      : input.subject || t("emails.signRequest.subject", { title: input.agreementTitle }),
    replyTo: input.senderEmail,
    toDisplay: input.signerEmail,
    sentAtLabel: formatShortDateTime(input.sentAtIso, input.timezone),
    brandKind: "sender-org",
    orgName: input.orgName,
    orgLogoKind: input.orgLogoKind,
    orgLogoUrl: input.orgLogoUrl,
    companyAddress: input.companyAddress,
    companyNumber: input.companyNumber,
    lead: input.order?.predecessor ? t("order.email.lead", {
      predecessor: input.order.predecessor, title: input.agreementTitle, sender: input.senderFirstName,
    }) : t("emails.signRequest.lead", {
      senderFirstName: input.senderFirstName,
      title: input.agreementTitle,
      pagesLabel: pageCountText(input.pageCount),
    }),
    note: input.note?.trim()
      ? { text: input.note.trim(), author: input.senderName }
      : undefined,
    bodyLines: [
      ...(input.replaces ? [t("closure.email.replaces", input.replaces)] : []),
      ...(input.order ? [t("order.email.position", input.order)] : []),
      ...(input.memberSigner ? [t("order.email.inList")] : []),
    ],
    attachments: [],
    primaryCta: {
      label: t("emails.signRequest.cta"),
      href: signingHref,
    },
    infoLine: input.memberSigner ? undefined : t("emails.signRequest.onlyYou"),
    secondaryCta: input.memberSigner ? {
      label: t("order.email.listLink"), href: toAbsoluteAppUrl(input.appBaseUrl, "/agreements?view=needs-signature"),
    } : undefined,
    footerReason: t("emails.signRequest.reason", {
      senderName: input.senderName,
      signerEmail: input.signerEmail,
    }),
    showHowSigningWorks: true,
    howSigningWorksHref,
  });
}

type ClosureEmailInput = Pick<SigningRequestEmailInput,
  "appBaseUrl" | "abuseReportEmail" | "agreementTitle" | "orgName" | "orgLogoKind" | "senderName" | "senderEmail" | "timezone"> & {
  actorName: string;
  reason: string;
  at: string;
  recipientEmail: string;
} & ({ kind: "agreement-declined"; agreementUrl: string } | { kind: "agreement-voided"; signedAt?: string });

export function renderAgreementClosureEmail(input: ClosureEmailInput): RenderedP1Email {
  const declined = input.kind === "agreement-declined";
  const sentAtLabel = formatShortDateTime(input.at, input.timezone);
  const variables = { name: input.actorName, title: input.agreementTitle };
  return finalizeEmail({
    id: input.kind, appBaseUrl: input.appBaseUrl, abuseReportEmail: input.abuseReportEmail,
    subject: t(declined ? "closure.email.declinedSubject" : "closure.email.voidedSubject", variables),
    replyTo: declined ? undefined : input.senderEmail,
    toDisplay: input.recipientEmail, sentAtLabel,
    brandKind: declined ? "inwitness-for-org" : "sender-org",
    orgName: input.orgName, orgLogoKind: input.orgLogoKind,
    lead: t(declined ? "closure.email.declinedLead" : "closure.email.voidedLead", variables),
    note: { text: input.reason, author: t("closure.whoAndWhen", { name: input.actorName, dateTime: sentAtLabel }) },
    bodyLines: declined ? [t("closure.email.declinedBody")] : [
      ...(input.signedAt ? [t("closure.email.voidedSigned", { dateTime: formatShortDateTime(input.signedAt, input.timezone) })] : []),
      t("closure.email.voidedBody", { name: input.senderName }),
    ],
    attachments: [],
    primaryCta: declined ? { href: toAbsoluteAppUrl(input.appBaseUrl, input.agreementUrl),
      label: t("closure.email.openAgreement") } : undefined,
    footerReason: declined ? t("emails.signed.reason", { orgName: input.orgName }) : t("closure.email.voidedRecipient"),
    showHowSigningWorks: false,
  });
}

type ScheduleEmailBase = EmailCompanyIdentity & Pick<SigningRequestEmailInput,
  "appBaseUrl" | "abuseReportEmail" | "agreementTitle" | "orgName" | "orgLogoKind" | "senderName" | "senderEmail" | "timezone"> & {
  at: string;
  recipientEmail: string;
};

export function renderSigningReminderEmail(input: ScheduleEmailBase & {
  signingUrl: string;
  expiresAt: string;
  pages: number;
  memberSigner: boolean;
  lastInOrder: boolean;
  signers: EmailSignerRow[];
}) {
  const { senderName, agreementTitle: title, appBaseUrl } = input;
  const date = formatDateTime(input.expiresAt, input.timezone);
  return finalizeEmail({
    id: "signing-reminder", appBaseUrl, abuseReportEmail: input.abuseReportEmail,
    subject: t("schedule.email.reminderSubject", { title }),
    replyTo: input.senderEmail, toDisplay: input.recipientEmail,
    sentAtLabel: formatShortDateTime(input.at, input.timezone),
    brandKind: "sender-org", orgName: input.orgName, orgLogoKind: input.orgLogoKind,
    orgLogoUrl: input.orgLogoUrl, companyAddress: input.companyAddress, companyNumber: input.companyNumber,
    lead: t("schedule.email.reminderLead", { sender: senderName, title }),
    bodyLines: [pageCountText(input.pages), ...(input.lastInOrder ? [t("schedule.email.reminderLast")] : []),
      ...(input.memberSigner ? [t("order.email.inList")] : [])],
    signers: input.signers, attachments: [],
    primaryCta: { label: t("emails.signRequest.cta"), href: toAbsoluteAppUrl(appBaseUrl, input.signingUrl) },
    expiryLine: t("schedule.email.reminderDeadline", { date }),
    footerReason: t("emails.signRequest.reason", { senderName, signerEmail: input.recipientEmail }),
    showHowSigningWorks: true, howSigningWorksHref: toAbsoluteAppUrl(appBaseUrl, "/how-signing-works"),
  });
}

export function renderUsageNoticeEmail(input: {
  appBaseUrl: string; abuseReportEmail?: string; organization: string; recipient: string; at: string;
  count: number; limit: number; resetAt: string; timezone: string;
}) {
  return finalizeEmail({
    id: "usage-notice", appBaseUrl: input.appBaseUrl, abuseReportEmail: input.abuseReportEmail,
    subject: t("organization.usageSubject", { count: input.count }),
    toDisplay: input.recipient,
    sentAtLabel: formatShortDateTime(input.at, input.timezone),
    brandKind: "inwitness-for-org", orgName: input.organization, orgLogoKind: "monogram",
    lead: t("organization.usageBody", {
      name: input.organization, count: input.count, limit: input.limit,
      date: formatDateTime(input.resetAt, input.timezone),
    }),
    bodyLines: [t("organization.usageLink")], attachments: [],
    primaryCta: { label: t("organization.usageOpen"), href: toAbsoluteAppUrl(input.appBaseUrl, "/agreements") },
    footerReason: t("organization.usageRecipient", { name: input.organization }),
    showHowSigningWorks: false,
  });
}

export function renderScheduleSenderEmail(input: ScheduleEmailBase & { agreementUrl: string } & (
  { kind: "invitation-bounced"; name: string; email: string } |
  { kind: "agreement-expired"; expiresAt: string; signers: EmailSignerRow[] }
)) {
  const { agreementTitle: title } = input;
  const bounced = input.kind === "invitation-bounced";
  const date = bounced ? "" : formatDate(input.expiresAt, input.timezone);
  return finalizeEmail({
    id: input.kind, appBaseUrl: input.appBaseUrl, abuseReportEmail: input.abuseReportEmail,
    subject: bounced ? t("schedule.email.bounceSubject", { title }) : t("schedule.email.expiredSubject", { title, date }),
    toDisplay: input.recipientEmail, sentAtLabel: formatShortDateTime(input.at, input.timezone),
    brandKind: "inwitness-for-org", orgName: input.orgName, orgLogoKind: input.orgLogoKind,
    lead: bounced ? t("schedule.email.bounceLead", { name: input.name, email: input.email })
      : t("schedule.email.expiredLead", { title, date: formatDateTime(input.expiresAt, input.timezone) }),
    bodyLines: [t(bounced ? "schedule.email.bounceBody" : "schedule.email.expiredBody")],
    signers: bounced ? undefined : input.signers, attachments: [],
    primaryCta: { label: t(bounced ? "schedule.email.bounceAction" : "schedule.email.expiredAction"),
      href: toAbsoluteAppUrl(input.appBaseUrl, input.agreementUrl) },
    footerReason: t("emails.signed.reason", { orgName: input.orgName }),
    showHowSigningWorks: false,
  });
}

export interface SignerSignedEmailInput {
  appBaseUrl: string;
  abuseReportEmail?: string;
  agreementTitle: string;
  orgName: string;
  orgLogoKind: OrgLogoKind;
  senderEmail: string;
  signedByName: string;
  signedAtIso: string;
  timezone?: string;
  signers: Array<{
    name: string;
    initials: string;
    colorSlot: SignerColorSlot;
    signedAtIso?: string;
  }>;
  agreementUrl: string;
  signInOrder?: boolean;
}

export function renderSignerSignedEmail(
  input: SignerSignedEmailInput
): RenderedP1Email {
  const signedCount = input.signers.filter((s) => Boolean(s.signedAtIso)).length;
  const waitingNames = input.signers
    .filter((s) => !s.signedAtIso)
    .map((s) => s.name);

  const rows: EmailSignerRow[] = input.signers.map((s) => ({
    name: s.name,
    initials: s.initials,
    colorSlot: s.colorSlot,
    status: s.signedAtIso ? "signed" : "waiting",
    statusLabel: s.signedAtIso
      ? t("detail.signerSigned", {
          dateTime: formatShortDateTime(s.signedAtIso, input.timezone),
        })
      : t("detail.signerWaiting"),
  }));

  const progressText =
    input.signInOrder && waitingNames.length ? t("order.email.progress", {
      signed: signedCount, total: input.signers.length, name: waitingNames[0],
    }) : waitingNames.length === 1
      ? t("emails.signed.progressOne", {
          signed: signedCount,
          total: input.signers.length,
          waitingNames: waitingNames[0],
        })
      : t("emails.signed.progressMany", {
          signed: signedCount,
          total: input.signers.length,
          waitingNames: joinNames(waitingNames),
        });

  return finalizeEmail({
    id: "signer-signed",
    appBaseUrl: input.appBaseUrl,
    abuseReportEmail: input.abuseReportEmail,
    subject: t("emails.signed.subject", {
      signerName: input.signedByName,
      title: input.agreementTitle,
    }),
    toDisplay: input.senderEmail,
    sentAtLabel: formatShortDateTime(input.signedAtIso, input.timezone),
    brandKind: "inwitness-for-org",
    orgName: input.orgName,
    orgLogoKind: input.orgLogoKind,
    lead: t("emails.signed.lead", {
      signerName: input.signedByName,
      title: input.agreementTitle,
    }),
    signers: rows,
    bodyLines: [progressText],
    attachments: [],
    primaryCta: {
      label: t("emails.signed.cta"),
      href: toAbsoluteAppUrl(input.appBaseUrl, input.agreementUrl),
    },
    footerReason: t("emails.signed.reason", { orgName: input.orgName }),
    showHowSigningWorks: false,
  });
}

export interface CompletedSenderEmailInput {
  appBaseUrl: string;
  abuseReportEmail?: string;
  agreementTitle: string;
  orgName: string;
  orgLogoKind: OrgLogoKind;
  senderEmail: string;
  completedAtIso: string;
  timezone?: string;
  signedPdfFileName: string;
  pageCount: number;
  fileSizeLabel: string;
  signedPdfHref: string;
  certificate?: EmailAttachmentSummary;
  allFilesHref?: string;
  deliveryMode?: CompletionDeliveryMode;
  linkExpiresAtIso?: string;
  signers: Array<{
    name: string;
    initials: string;
    colorSlot: SignerColorSlot;
    signedAtIso: string;
    isSender?: boolean;
  }>;
  otherRecipients: string[];
  agreementUrl: string;
}

export function renderCompletedSenderEmail(
  input: CompletedSenderEmailInput
): RenderedP1Email {
  const rows: EmailSignerRow[] = input.signers.map((s) => ({
    name: s.isSender ? `${s.name} ${t("wizard.people.youTag")}` : s.name,
    initials: s.initials,
    colorSlot: s.colorSlot,
    status: "signed",
    statusLabel: formatShortDateTime(s.signedAtIso, input.timezone),
  }));

  const delivery = buildCompletionDelivery({
    appBaseUrl: input.appBaseUrl,
    deliveryMode: input.deliveryMode ?? "attached",
    signedPdfFileName: input.signedPdfFileName,
    pageCount: input.pageCount,
    fileSizeLabel: input.fileSizeLabel,
    signedPdfHref: input.signedPdfHref,
    certificate: input.certificate, allFilesHref: input.allFilesHref,
    linkExpiresAtIso: input.linkExpiresAtIso,
    timezone: input.timezone,
  });

  const absoluteAgreementUrl = toAbsoluteAppUrl(
    input.appBaseUrl,
    input.agreementUrl
  );

  const bodyLine = input.certificate
    ? t(delivery.isLargeFile
        ? (input.otherRecipients.length ? "emails.completed.proofLinksOthers" : "emails.completed.proofLinks")
        : (input.otherRecipients.length ? "emails.completed.proofAttachedOthers" : "emails.completed.proofAttached"),
      { others: joinNames(input.otherRecipients) })
    : delivery.isLargeFile
    ? input.otherRecipients.length === 0
      ? t("emails.completed.senderBodyLargeOnlyYou")
      : input.otherRecipients.length === 1
        ? t("emails.completed.senderBodyLargeOne", {
            others: input.otherRecipients[0],
          })
        : t("emails.completed.senderBodyLargeMany", {
            others: joinNames(input.otherRecipients),
          })
    : input.otherRecipients.length === 0
      ? t("emails.completed.senderBodyOnlyYou")
      : input.otherRecipients.length === 1
        ? t("emails.completed.senderBodyOne", {
            others: input.otherRecipients[0],
          })
        : t("emails.completed.senderBodyMany", {
            others: joinNames(input.otherRecipients),
          });

  return finalizeEmail({
    id: "completed-sender",
    appBaseUrl: input.appBaseUrl,
    abuseReportEmail: input.abuseReportEmail,
    subject: t("emails.completed.subject", { title: input.agreementTitle }),
    toDisplay: input.senderEmail,
    sentAtLabel: formatShortDateTime(input.completedAtIso, input.timezone),
    brandKind: "inwitness-for-org",
    orgName: input.orgName,
    orgLogoKind: input.orgLogoKind,
    lead: t("emails.completed.lead", { title: input.agreementTitle }),
    signers: rows,
    bodyLines: [bodyLine],
    attachments: delivery.attachments,
    downloadLinks: delivery.downloadLinks,
    primaryCta: delivery.isLargeFile && !input.certificate
      ? delivery.downloadCta
      : {
          label: t("emails.completed.cta"),
          href: absoluteAgreementUrl,
        },
    secondaryCta: delivery.isLargeFile && !input.certificate
      ? {
          label: t("emails.completed.cta"),
          href: absoluteAgreementUrl,
        }
      : undefined,
    expiryLine: delivery.expiryLine,
    footerReason: t("emails.signed.reason", { orgName: input.orgName }),
    showHowSigningWorks: false,
  });
}

export interface CompletionCopyEmailInput {
  appBaseUrl: string;
  abuseReportEmail?: string;
  agreementTitle: string;
  orgName: string;
  orgLogoKind: OrgLogoKind;
  senderName: string;
  recipientName: string;
  recipientEmail: string;
  completedAtIso: string;
  timezone?: string;
  signedPdfFileName: string;
  pageCount: number;
  fileSizeLabel: string;
  signedPdfHref: string;
  certificate?: EmailAttachmentSummary;
  allFilesHref?: string;
  deliveryMode: CompletionDeliveryMode;
  linkExpiresAtIso?: string;
  signers: Array<{
    name: string;
    initials: string;
    colorSlot: SignerColorSlot;
    signedAtIso: string;
  }>;
}

export function renderCompletionCopyEmail(
  input: CompletionCopyEmailInput
): RenderedP1Email {
  const rows: EmailSignerRow[] = input.signers.map((s) => ({
    name: s.name,
    initials: s.initials,
    colorSlot: s.colorSlot,
    status: "signed",
    statusLabel: formatShortDateTime(s.signedAtIso, input.timezone),
  }));

  const delivery = buildCompletionDelivery({
    appBaseUrl: input.appBaseUrl,
    deliveryMode: input.deliveryMode,
    signedPdfFileName: input.signedPdfFileName,
    pageCount: input.pageCount,
    fileSizeLabel: input.fileSizeLabel,
    signedPdfHref: input.signedPdfHref,
    certificate: input.certificate, allFilesHref: input.allFilesHref,
    linkExpiresAtIso: input.linkExpiresAtIso,
    timezone: input.timezone,
  });

  return finalizeEmail({
    id: "completion-copy",
    appBaseUrl: input.appBaseUrl,
    abuseReportEmail: input.abuseReportEmail,
    subject: t("emails.completed.subject", { title: input.agreementTitle }),
    toDisplay: input.recipientName || input.recipientEmail,
    sentAtLabel: formatShortDateTime(input.completedAtIso, input.timezone),
    brandKind: "sender-org",
    orgName: input.orgName,
    orgLogoKind: input.orgLogoKind,
    lead: input.certificate
      ? t(delivery.isLargeFile ? "emails.completed.proofCopyLinks" : "emails.completed.proofCopyAttached")
      : t(delivery.isLargeFile ? "emails.completed.copyLeadLarge" : "emails.completed.copyLeadAttached"),
    signers: rows,
    bodyLines: [],
    attachments: delivery.attachments,
    downloadLinks: delivery.downloadLinks,
    primaryCta: delivery.downloadCta,
    expiryLine: delivery.expiryLine,
    footerReason: t("emails.completed.copyReason", {
      senderName: input.senderName,
      recipientEmail: input.recipientEmail,
    }),
    showHowSigningWorks: false,
  });
}
