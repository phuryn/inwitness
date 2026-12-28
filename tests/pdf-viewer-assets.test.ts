// @vitest-environment node
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, expect, it, vi } from "vitest";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import { loadPdfDocument } from "@/lib/pdf/viewer";
import { pageFixture } from "./fixtures/pdf-pages";

// Keep the viewer options and the real PDF.js parser. Resolve the viewer's
// public asset URLs on disk for Node's binary reader and module loader.
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", async (importOriginal) => {
  const pdfjs = await importOriginal<typeof import("pdfjs-dist/legacy/build/pdf.mjs")>();
  const workerSrc = pdfjs.GlobalWorkerOptions.workerSrc;
  return {
    ...pdfjs,
    GlobalWorkerOptions: { workerSrc },
    getDocument(options: import("pdfjs-dist/types/src/display/api").DocumentInitParameters) {
      expect(options).toMatchObject({ useWasm: false, enableXfa: false, useSystemFonts: true, disableWorkerRendering: true });
      expect(options.stopAtErrors).not.toBe(true);
      expect(options.url).toBeUndefined();
      const local = (url: string | undefined) => {
        expect(url).toMatch(/^\/pdf-worker\/[^/]+\//);
        return join(process.cwd(), "public", url!).replaceAll("\\", "/");
      };
      return pdfjs.getDocument({
        ...options,
        wasmUrl: pathToFileURL(local(options.wasmUrl)).href,
        cMapUrl: local(options.cMapUrl),
        standardFontDataUrl: local(options.standardFontDataUrl),
      });
    },
  };
});

afterEach(() => { vi.unstubAllGlobals(); });

it.each(["scan", "cjk", "missing-font"] as const)("reads the frozen %s page with viewer assets", async (kind) => {
  vi.stubGlobal("window", { requestAnimationFrame: setImmediate, cancelAnimationFrame: clearImmediate });
  const { bytes } = await freezePdfDocument(await pageFixture(kind));
  const pdf = await loadPdfDocument(bytes);
  try {
    const page = await pdf.getPage(1);
    if (kind === "scan") {
      const canvas = createCanvas(100, 100);
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement, viewport: page.getViewport({ scale: 0.25 }),
      }).promise;
      const context = canvas.getContext("2d");
      expect(context.getImageData(25, 50, 1, 1).data[0]).toBe(255);
      expect(context.getImageData(75, 50, 1, 1).data[0]).toBe(0);
    } else {
      const content = await page.getTextContent();
      expect(content.items.map((item) => "str" in item ? item.str : "").join(""))
        .toBe(kind === "cjk" ? "日本" : "Payment due");
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
});
