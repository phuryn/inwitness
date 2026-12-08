import { createHash, timingSafeEqual } from "node:crypto";

export function matchesSecret(actual: string | null, expected: string | undefined) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return Boolean(expected && timingSafeEqual(digest(actual ?? ""), digest(expected)));
}
