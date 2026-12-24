import "server-only";

import { productionSite } from "@/lib/public-metadata";

// Reject the whole value if it contains unexpected characters or is too long.
// Keep this format in sync with the signup_source_counts table constraint.
export function normalizeSignupSource(value: string | string[] | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const source = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]{0,47}$/u.test(source) || /^[0-9.-]+$/u.test(source)) return undefined;
  const ownHost = new URL(productionSite).hostname;
  const configuredHost = URL.parse(process.env.APP_BASE_URL ?? "")?.hostname;
  if ([ownHost, configuredHost].some((host) => host && (source === host || source.endsWith(`.${host}`)))) {
    return "direct";
  }
  return source;
}

export function signupSource(utmSource: string | string[] | undefined, referrer: string | null): string {
  const campaign = normalizeSignupSource(utmSource);
  if (campaign) return campaign;
  const url = referrer && URL.parse(referrer);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return "direct";
  return normalizeSignupSource(url.hostname.replace(/\.$/u, "")) ?? "direct";
}

export function signupHref(source: string): string {
  return source === "direct" ? "/sign-up" : `/sign-up?utm_source=${encodeURIComponent(source)}`;
}

export function signupReturnPath(source: string): string {
  return source === "direct" ? "/agreements" : `/agreements?signup_source=${encodeURIComponent(source)}`;
}
