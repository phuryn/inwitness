import "server-only";

import { createCanvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import { withPdfJsDocument } from "./pdfjs";

interface PreviewOptions {
  pages?: number | readonly number[];
  width?: number;
}

interface PagePreview {
  page: number;
  width: number;
  height: number;
  png: Buffer;
}

type RenderCanvas = Parameters<PDFPageProxy["render"]>[0]["canvas"];

export async function renderPreviews(bytes: Uint8Array, { pages = 3, width = 816 }: PreviewOptions = {}) {
  const validPages = typeof pages === "number" ? Number.isSafeInteger(pages) && pages >= 0
    : pages.every((page) => Number.isSafeInteger(page) && page > 0);
  if (!validPages || !Number.isSafeInteger(width) || width < 1) {
    throw new RangeError("Use a nonnegative preview count or positive page numbers, and a positive width.");
  }
  if (pages === 0 || (typeof pages !== "number" && pages.length === 0)) return [];

  return withPdfJsDocument(bytes, async (pdf) => {
    const images: PagePreview[] = [];
    const selected = typeof pages === "number"
      ? Array.from({ length: Math.min(pages, pdf.numPages) }, (_, index) => index + 1)
      : new Set(pages);
    for (const page of selected) {
      const source = await pdf.getPage(page);
      const viewport = source.getViewport({ scale: width / source.getViewport({ scale: 1 }).width });
      const height = Math.ceil(viewport.height);
      const canvas = createCanvas(width, height);
      try {
        await source.render({ canvas: canvas as unknown as RenderCanvas, viewport }).promise;
        images.push({ page, width, height, png: canvas.toBuffer("image/png") });
      } finally {
        source.cleanup();
        canvas.width = canvas.height = 0;
      }
    }
    return images;
  });
}
