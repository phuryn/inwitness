import { z } from "zod";

const previewAbuseReportEmail = "abuse@invalid.invalid";

export function isValidAbuseReportEmail(value: string): boolean {
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return false;
  return z.email().safeParse(value).success;
}

export function deriveAbuseReportEmail(appBaseUrl?: string): string | undefined {
  const url = appBaseUrl?.trim();
  if (!url || !URL.canParse(url)) return undefined;
  const candidate = `abuse@${new URL(url).hostname.toLowerCase()}`;
  return isValidAbuseReportEmail(candidate) ? candidate : undefined;
}

/**
 * Resolves the abuse report destination and email footer contact address:
 * - uses ABUSE_REPORT_EMAIL when explicitly configured;
 * - otherwise defaults to `abuse@<APP_BASE_URL hostname>` when that forms a valid email address;
 * - uses a non-routable mailbox for previews without a domain. Postmark mode
 *   requires an explicit address in that case.
 */
export function resolveAbuseReportEmail(appBaseUrl?: string, configured?: string): string {
  const explicit = configured?.trim();
  if (explicit && isValidAbuseReportEmail(explicit)) return explicit;
  return deriveAbuseReportEmail(appBaseUrl) ?? previewAbuseReportEmail;
}
