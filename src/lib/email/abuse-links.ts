import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { t } from "@/i18n";

const tokenPattern = /^([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/u;

function mac(id: string, secret: string) {
  return createHmac("sha256", secret).update("inwitness-email-report-v1:" + id).digest("base64url");
}

export function reportEmailLink(origin: string, agreementId: string, secret: string) {
  return new URL(`/report/${agreementId}.${mac(agreementId, secret)}`, origin).href;
}

export function reportAgreementId(token: string, secret: string) {
  const match = tokenPattern.exec(token);
  if (!match || !z.uuid().safeParse(match[1]).success) return null;
  return timingSafeEqual(Buffer.from(match[2]), Buffer.from(mac(match[1], secret))) ? match[1] : null;
}

export function withReportEmailLink<T extends { html: string; text: string }>(message: T, url: string): T {
  if (message.text.includes(url)) return message;
  const label = t("abuse.title");
  const link = `<a href="${url}" style="color:#2447C2;text-decoration:underline;">${label}</a>`;
  const mailtoLinks = message.html.match(/<a href="mailto:[^"]+"[^>]*>[^<]*<\/a>/gu);
  const reportLink = mailtoLinks?.find((anchor) => anchor.endsWith(`>${label}</a>`));
  const html = reportLink
    ? message.html.replace(reportLink, link)
    : message.html.replace("</body>", `<p>${link}</p></body>`);
  return { ...message, html, text: `${message.text}\n${label}: ${url}` };
}
