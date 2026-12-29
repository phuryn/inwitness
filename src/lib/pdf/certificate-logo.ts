import "server-only";

import sharp from "sharp";
import { clerkLogoUrl } from "@/lib/domain/workspace-identity";

const maxBytes = 512 * 1024;
const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

export async function fetchCertificateLogo(value?: string) {
  const url = value && clerkLogoUrl(value);
  if (!url) return undefined;
  const signal = AbortSignal.timeout(2000);
  let cause = "network";
  try {
    const response = await fetch(url, {
      cache: "no-store", redirect: "error", signal,
      headers: { Accept: "image/png, image/jpeg, image/webp, image/gif" },
    });
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim();
    if (!response.ok || !response.body || !allowedTypes.has(type ?? "")) {
      await response.body?.cancel().catch(() => {});
      console.warn("Certificate logo omitted", !response.ok
        ? { cause: "http", status: response.status } : { cause: "invalid_response" });
      return undefined;
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel().catch(() => {});
        console.warn("Certificate logo omitted", { cause: "size" });
        return undefined;
      }
      parts.push(value);
    }
    cause = "decode";
    return await sharp(Buffer.concat(parts), { limitInputPixels: 4_194_304 })
      .resize(128, 128, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
  } catch {
    console.warn("Certificate logo omitted", { cause: cause === "network" && signal.aborted ? "timeout" : cause });
    return undefined;
  }
}
