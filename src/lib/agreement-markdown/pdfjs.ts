import "server-only";

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { PDFDocumentProxy } from "pdfjs-dist";

export async function withPdfJsDocument<T>(bytes: Uint8Array, read: (pdf: PDFDocumentProxy) => Promise<T>) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const assets = dirname(require.resolve("pdfjs-dist/package.json"));
  const loading = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    useWorkerFetch: false,
    cMapUrl: join(assets, "cmaps") + "/",
    standardFontDataUrl: join(assets, "standard_fonts") + "/",
    wasmUrl: join(assets, "wasm") + "/",
    stopAtErrors: true,
  });
  try {
    return await read(await loading.promise);
  } finally {
    await loading.destroy();
  }
}
