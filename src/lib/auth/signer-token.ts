import crypto from "node:crypto";

/** Minimum random entropy for a signer link token: 128 bits (AGENTS.md § 2.6). */
export const SIGNER_TOKEN_BYTES = 16;

const VALID_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function generateSignerToken(): string {
  return crypto.randomBytes(SIGNER_TOKEN_BYTES).toString("base64url");
}

export function deriveSigningToken(seed: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update("inwitness-signing-link-v1:").update(seed).digest("base64url");
}

export function isPlausibleSignerToken(rawToken: string): boolean {
  return VALID_TOKEN_PATTERN.test(rawToken);
}

/**
 * Computes the SHA-256 hex digest stored in Postgres. Raw tokens are never stored
 * in the database or logged.
 */
export function hashSignerToken(rawToken: string): string {
  if (!isPlausibleSignerToken(rawToken)) {
    throw new Error("Invalid signer token format.");
  }
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
