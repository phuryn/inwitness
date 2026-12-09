import "server-only";

import sharp from "sharp";
import { clerkLogoUrl } from "@/lib/domain/workspace-identity";

const maxBytes = 512 * 1024;
const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

export async function fetchCertificateLogo(value?: string) {
  const url = value && clerkLogoUrl(value);
  if (!url) return undefined;
  try {
    const response = await fetch(url, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { Accept: "image/png, image/jpeg, image/webp, image/gif" },
    });
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim();
    if (!response.ok || !response.body || !allowedTypes.has(type ?? "")) {
      await response.body?.cancel();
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
        await reader.cancel();
        return undefined;
      }
      parts.push(value);
    }
    return await sharp(Buffer.concat(parts), { limitInputPixels: 4_194_304 })
      .resize(128, 128, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
  } catch {
    return undefined;
  }
}
