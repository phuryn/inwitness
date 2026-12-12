const UNSAFE_NONCE_CHARS = /[&><"'`\u2028\u2029\s]/;

export function publicLinkKind(pathname: string) {
  const kind = /^\/(sign|download|report)(?:\/|$)/u.exec(pathname)?.[1];
  if (kind === "sign" || kind === "download" || kind === "report") return kind;
  return /^\/try\/?$/u.test(pathname) ? "demo" : undefined;
}

/**
 * Extracts the `'nonce-...'` token from a Content-Security-Policy header's
 * `script-src` directive, falling back to `default-src` when `script-src` is absent.
 */
export function extractNonceFromCsp(
  cspHeader: string | null | undefined
): string | undefined {
  if (!cspHeader) return undefined;
  const directives = cspHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);

  const target =
    directives.find((d) => /^script-src(?:\s|$)/i.test(d)) ??
    directives.find((d) => /^default-src(?:\s|$)/i.test(d));
  if (!target) return undefined;

  const sources = target.split(/\s+/).slice(1);
  for (const source of sources) {
    if (
      source.startsWith("'nonce-") &&
      source.endsWith("'") &&
      source.length > 8
    ) {
      const value = source.slice(7, -1);
      if (value.length === 0 || UNSAFE_NONCE_CHARS.test(value)) {
        return undefined;
      }
      return value;
    }
  }
  return undefined;
}

/**
 * Heuristic check used ONLY to label the front-door header button without
 * reading any session on the server. Matches `__client_uat` or
 * `__client_uat_<suffix>` with a non-empty, non-"0" value.
 */
export function hasClerkSessionCookie(
  cookieString: string | null | undefined
): boolean {
  if (!cookieString) return false;
  const pairs = cookieString.split(";");
  for (const rawPair of pairs) {
    const eqIndex = rawPair.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = rawPair.slice(0, eqIndex).trim();
    if (name !== "__client_uat" && !name.startsWith("__client_uat_")) {
      continue;
    }
    const rawValue = rawPair.slice(eqIndex + 1).trim();
    let value = rawValue;
    try {
      value = decodeURIComponent(rawValue).trim();
    } catch {
      value = rawValue;
    }
    if (value.length > 0 && value !== "0") {
      return true;
    }
  }
  return false;
}
