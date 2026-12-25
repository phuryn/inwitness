import { randomBytes } from "node:crypto";
import { z } from "zod";
import { deriveSigningToken, generateSignerToken, hashSignerToken } from "@/lib/auth/signer-token";
import type { MemberProfile } from "@/lib/auth/session";
import type { Agreement } from "@/lib/data/types";
import { renderSigningRequestEmail } from "./templates";
import { reportEmailLink, withReportEmailLink } from "./abuse-links";
import { signingFromName } from "./sender";

export const outboundMessageSchema = z.object({
  subject: z.string(),
  text: z.string(),
  html: z.string(),
  reply_to: z.email().optional(),
  recipient_email: z.email().optional(),
  signing_from_name: z.string().optional(),
});
export const signingMessageSchema = outboundMessageSchema.extend({
  signing_url: z.url({ protocol: /^https?$/ }),
  ordered_turn: z.literal(true).optional(),
});
export const agreementUpdateMessageSchema = outboundMessageSchema.extend({
  signing_url: z.url({ protocol: /^https?$/ }).optional(),
  agreement_url: z.url({ protocol: /^https?$/ }).optional(),
  download_url: z.url({ protocol: /^https?$/ }).optional(),
  attachment_name: z.string().optional(),
  certificate_attachment_name: z.string().optional(),
  signed_url: z.url({ protocol: /^https?$/ }).optional(),
  certificate_url: z.url({ protocol: /^https?$/ }).optional(),
});
export type SigningMessage = z.infer<typeof signingMessageSchema>;
export type AgreementUpdateMessage = z.infer<typeof agreementUpdateMessageSchema>;

export function signingDeliveries(
  agreement: Pick<Agreement, "id" | "title" | "subject" | "message" | "signers" | "signInOrder" | "isSample"> &
    { document: Pick<Agreement["document"], "pageCount"> },
  profile: MemberProfile, appBaseUrl: string, sentAtIso: string,
  replaces?: { title: string; reference: string },
  options?: { linkSecret?: string; reportSecret?: string; abuseReportEmail?: string; onlySignerId?: string; existingSeed?: string;
    memberMatches?: ReadonlyMap<string, { userId: string; self: boolean }> },
) {
  const { member, organization } = profile;
  const fromName = profile.signingFromName ?? signingFromName(member.name);
  return agreement.signers.flatMap((signer, index) => {
    if (options?.onlySignerId && options.onlySignerId !== signer.id) return [];
    const seed = options?.linkSecret && !signer.isOrgMember ? options.existingSeed ?? randomBytes(24).toString("hex") : null;
    const token = seed && options?.linkSecret ? deriveSigningToken(seed, options.linkSecret) : generateSignerToken();
    const match = options?.memberMatches?.get(signer.id);
    const self = signer.isOrgMember && (match?.self ?? (!signer.memberId || signer.memberId === member.id));
    const identity = {
      signer_id: signer.id, token_hash: hashSignerToken(token),
      ...(seed ? { link_seed: seed } : {}),
      ...(signer.memberId ? { member_id: signer.memberId } : {}),
      ...(match ? { clerk_user_id: match.userId } : {}),
      ...(agreement.signInOrder ? { signer_name: signer.name } : {}),
    };
    if (self && !agreement.isSample && !agreement.signInOrder && !options?.onlySignerId) {
      return [{ ...identity, message: null as SigningMessage | null }];
    }

    const signingUrl = new URL(signer.isOrgMember ? `/agreements/${agreement.id}/sign` : `/sign/${token}`, appBaseUrl).href;
    const email = renderSigningRequestEmail({
      appBaseUrl,
      abuseReportEmail: options?.abuseReportEmail,
      agreementTitle: agreement.title,
      subject: agreement.subject,
      pageCount: agreement.document.pageCount,
      orgName: organization.name,
      orgLogoKind: organization.logoKind,
      orgLogoUrl: organization.logoUrl,
      companyAddress: organization.companyAddress,
      companyNumber: organization.companyNumber,
      senderName: member.name,
      fromName,
      senderFirstName: member.firstName,
      senderEmail: member.email,
      signerName: signer.name,
      signerEmail: signer.email,
      note: agreement.message,
      signingUrl,
      sentAtIso,
      timezone: organization.timezone,
      memberSigner: signer.isOrgMember,
      replaces,
      order: agreement.signInOrder ? {
        position: index + 1, total: agreement.signers.length, predecessor: agreement.signers[index - 1]?.name,
      } : undefined,
    });
    const message: SigningMessage = {
      subject: email.subject, text: email.text, html: email.html, signing_url: signingUrl,
      signing_from_name: fromName,
      reply_to: z.email().safeParse(member.email).data,
      ...(agreement.signInOrder ? { ordered_turn: true as const } : {}),
      ...(self || options
        ? { recipient_email: self ? member.email : signer.email } : {}),
    };
    return [{ ...identity, message: options?.reportSecret ?
      withReportEmailLink(message, reportEmailLink(appBaseUrl, agreement.id, options.reportSecret)) : message }];
  });
}
