import "server-only";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { pdfJsServerOptions } from "@/lib/pdf/pdfjs-server-options.mjs";

export async function withPdfJsDocument<T>(bytes: Uint8Array, read: (pdf: PDFDocumentProxy) => Promise<T>) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ ...pdfJsServerOptions(), data: new Uint8Array(bytes), stopAtErrors: true });
  try {
    return await read(await loading.promise);
  } finally {
    await loading.destroy();
  }
}
