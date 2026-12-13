import "server-only";

import { createCanvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import { withPdfJsDocument } from "./pdfjs";

interface PreviewOptions {
  pages?: number;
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
  if (!Number.isSafeInteger(pages) || pages < 0 || !Number.isSafeInteger(width) || width < 1) {
    throw new RangeError("Preview page count must be a nonnegative integer and width a positive integer.");
  }
  if (!pages) return [];

  return withPdfJsDocument(bytes, async (pdf) => {
    const images: PagePreview[] = [];
    for (let page = 1; page <= Math.min(pages, pdf.numPages); page++) {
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
