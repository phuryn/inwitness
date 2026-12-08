import {
  DEFAULT_APP_BASE_URL,
  renderCompletedSenderEmail,
  renderCompletionCopyEmail,
  renderSignerSignedEmail,
  renderSigningRequestEmail,
  type RenderedP1Email,
} from "./templates";

export interface SampleEmailBundle {
  signRequestBrightline: RenderedP1Email;
  signRequestFirstRun: RenderedP1Email;
  signerSigned: RenderedP1Email;
  completedSenderBrightline: RenderedP1Email;
  completedSenderBrightlineLargeFile: RenderedP1Email;
  completedSenderFirstRun: RenderedP1Email;
  completedSenderFirstRunLargeFile: RenderedP1Email;
  completionCopyAttached: RenderedP1Email;
  completionCopyLargeFile: RenderedP1Email;
}

export function buildSampleP1Emails(
  appBaseUrl: string = DEFAULT_APP_BASE_URL,
  abuseReportEmail?: string,
): SampleEmailBundle {
  const signRequestBrightline = renderSigningRequestEmail({
    appBaseUrl,
    abuseReportEmail,
    agreementTitle: "Services agreement — Nordhavn Logistics",
    pageCount: 3,
    orgName: "Brightline Software",
    orgLogoKind: "brightline",
    senderName: "Agnieszka Marciniak",
    senderFirstName: "Agnieszka",
    senderEmail: "agnieszka@brightline.example",
    signerName: "Sofia Lindqvist",
    signerEmail: "sofia.lindqvist@nordhavn.example",
    note: "Hi Sofia, as agreed on Tuesday's call. Thanks!",
    signingUrl: "/sign/tok-nordhavn-sofia",
    sentAtIso: "2026-12-02T14:12:00Z",
  });

  const signRequestFirstRun = renderSigningRequestEmail({
    appBaseUrl,
    abuseReportEmail,
    agreementTitle: "Website redesign contract — Fernhill Studio",
    pageCount: 2,
    orgName: "Julia Wrona",
    orgLogoKind: "monogram",
    senderName: "Julia Wrona",
    senderFirstName: "Julia",
    senderEmail: "julia@wronadesign.example",
    signerName: "Oliver Grant",
    signerEmail: "o.grant@fernhill.example",
    note: "Hi Oliver, here's the contract for the website redesign we discussed. Thanks, Julia",
    signingUrl: "/sign/tok-first-oliver",
    sentAtIso: "2026-12-01T16:20:00Z",
  });

  const signerSigned = renderSignerSignedEmail({
    appBaseUrl,
    abuseReportEmail,
    agreementTitle: "Services agreement — Nordhavn Logistics",
    orgName: "Brightline Software",
    orgLogoKind: "brightline",
    senderEmail: "agnieszka@brightline.example",
    signedByName: "Sofia Lindqvist",
    signedAtIso: "2026-12-03T10:42:00Z",
    signers: [
      {
        name: "Sofia Lindqvist",
        initials: "SL",
        colorSlot: 1,
        signedAtIso: "2026-12-03T10:42:00Z",
      },
      {
        name: "Tomasz Kowalczyk",
        initials: "TK",
        colorSlot: 2,
      },
    ],
    agreementUrl: "/agreements/agr-nordhavn",
  });

  const brightlineCompletedBase = {
    appBaseUrl,
    abuseReportEmail,
    agreementTitle: "Office lease addendum",
    orgName: "Brightline Software",
    orgLogoKind: "brightline" as const,
    senderEmail: "agnieszka@brightline.example",
    completedAtIso: "2026-11-28T16:40:00Z",
    signedPdfFileName: "Office_Lease_Addendum_2026_signed.pdf",
    pageCount: 2,
    signedPdfHref: "/samples/completed/office-lease-addendum-signed.pdf",
    certificate: { fileName: "Certificate_AGR-7K2M-94QX.pdf", meta: "2 pages", href: "/dev/emails/certificate?reference=AGR-7K2M-94QX" },
    signers: [
      {
        name: "Agnieszka Marciniak",
        initials: "AM",
        colorSlot: 1 as const,
        signedAtIso: "2026-11-21T09:17:00Z",
        isSender: true,
      },
      {
        name: "Marek Kowalski",
        initials: "MK",
        colorSlot: 2 as const,
        signedAtIso: "2026-11-28T16:40:00Z",
      },
    ],
    otherRecipients: ["Marek Kowalski", "Piotr Nowicki"],
    agreementUrl: "/agreements/agr-office-lease",
  };

  const completedSenderBrightline = renderCompletedSenderEmail({
    ...brightlineCompletedBase,
    fileSizeLabel: "10 KB",
    deliveryMode: "attached",
  });

  const completedSenderBrightlineLargeFile = renderCompletedSenderEmail({
    ...brightlineCompletedBase,
    fileSizeLabel: "14.2 MB",
    deliveryMode: "large-file-link",
    linkExpiresAtIso: "2027-02-26T16:40:00Z",
  });

  const firstRunCompletedBase = {
    appBaseUrl,
    abuseReportEmail,
    agreementTitle: "Website redesign contract — Fernhill Studio",
    orgName: "Julia Wrona",
    orgLogoKind: "monogram" as const,
    senderEmail: "julia@wronadesign.example",
    completedAtIso: "2026-12-04T17:05:00Z",
    signedPdfFileName: "Fernhill_Website_Redesign_Contract_signed.pdf",
    pageCount: 2,
    signedPdfHref: "/samples/completed/website-redesign-fernhill-signed.pdf",
    certificate: { fileName: "Certificate_AGR-JW2K-684A.pdf", meta: "2 pages", href: "/dev/emails/certificate?reference=AGR-JW2K-684A" },
    signers: [
      {
        name: "Julia Wrona",
        initials: "JW",
        colorSlot: 1 as const,
        signedAtIso: "2026-12-01T16:23:00Z",
        isSender: true,
      },
      {
        name: "Oliver Grant",
        initials: "OG",
        colorSlot: 2 as const,
        signedAtIso: "2026-12-04T17:05:00Z",
      },
    ],
    otherRecipients: ["Oliver Grant", "Piotr Nowicki"],
    agreementUrl: "/agreements/agr-first-fernhill-completed",
  };

  const completedSenderFirstRun = renderCompletedSenderEmail({
    ...firstRunCompletedBase,
    fileSizeLabel: "10 KB",
    deliveryMode: "attached",
  });

  const completedSenderFirstRunLargeFile = renderCompletedSenderEmail({
    ...firstRunCompletedBase,
    fileSizeLabel: "12.8 MB",
    deliveryMode: "large-file-link",
    linkExpiresAtIso: "2027-03-04T17:05:00Z",
  });

  const completionCopyBase = {
    appBaseUrl,
    abuseReportEmail,
    agreementTitle: "Services agreement — Nordhavn Logistics",
    orgName: "Brightline Software",
    orgLogoKind: "brightline" as const,
    senderName: "Agnieszka Marciniak",
    recipientName: "Piotr Nowicki",
    recipientEmail: "piotr@nowicki-ksiegowosc.example",
    completedAtIso: "2026-12-04T09:14:00Z",
    signedPdfFileName: "Services_agreement_Nordhavn_signed.pdf",
    pageCount: 3,
    signedPdfHref: "/samples/completed/services-agreement-nordhavn-signed.pdf",
    certificate: { fileName: "Certificate_AGR-9ND4-R6S4.pdf", meta: "2 pages", href: "/dev/emails/certificate?reference=AGR-9ND4-R6S4" },
    signers: [
      {
        name: "Sofia Lindqvist",
        initials: "SL",
        colorSlot: 1 as const,
        signedAtIso: "2026-12-03T10:42:00Z",
      },
      {
        name: "Tomasz Kowalczyk",
        initials: "TK",
        colorSlot: 2 as const,
        signedAtIso: "2026-12-04T09:14:00Z",
      },
    ],
  };

  const completionCopyAttached = renderCompletionCopyEmail({
    ...completionCopyBase,
    fileSizeLabel: "14 KB",
    deliveryMode: "attached",
  });

  const completionCopyLargeFile = renderCompletionCopyEmail({
    ...completionCopyBase,
    fileSizeLabel: "14.2 MB",
    deliveryMode: "large-file-link",
    linkExpiresAtIso: "2027-03-04T09:14:00Z",
  });

  return {
    signRequestBrightline,
    signRequestFirstRun,
    signerSigned,
    completedSenderBrightline,
    completedSenderBrightlineLargeFile,
    completedSenderFirstRun,
    completedSenderFirstRunLargeFile,
    completionCopyAttached,
    completionCopyLargeFile,
  };
}
