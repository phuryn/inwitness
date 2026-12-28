import "server-only";

import { withPdfJsDocument } from "@/lib/agreement-markdown/pdfjs";

// Inspect the frozen instructions, including nested form XObjects. No raster
// comparison: blank pages and fonts that need browser substitution are valid.
export async function checkPdfPages(bytes: Uint8Array) {
  const { AnnotationMode } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  await withPdfJsDocument(bytes, async (document) => {
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      try {
        const operators = page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
        // In PDF.js 6.5 _pumpOperatorList marks even a failed stream as the
        // last chunk, resolving getOperatorList before it can reject. Keep
        // the reader from this fresh page and require a clean close too.
        const { streamReader } = page._intentStates.values().next().value;
        await Promise.all([operators, streamReader.closed]);
      } finally {
        page.cleanup();
      }
    }
  });
}
