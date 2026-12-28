// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import { loadPdfDocument, startRenderPdfPageToCanvas } from "@/lib/pdf/viewer";
import { pageFixture } from "./fixtures/pdf-pages";

const assets = vi.hoisted(() => ({ cmaps: undefined as string | undefined }));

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
        cMapUrl: local(assets.cmaps ?? options.cMapUrl),
        standardFontDataUrl: local(options.standardFontDataUrl),
      });
    },
  };
});

const asset = vi.fn(async (url: string) => new Response(await readFile(join(process.cwd(), "public", url))));
beforeEach(() => {
  vi.stubGlobal("window", { requestAnimationFrame: setImmediate, cancelAnimationFrame: clearImmediate });
  asset.mockClear();
  assets.cmaps = undefined;
  vi.stubGlobal("fetch", asset);
});
afterEach(() => { vi.unstubAllGlobals(); });

function paint(pdf: Awaited<ReturnType<typeof loadPdfDocument>>, page: number) {
  const canvas = Object.assign(createCanvas(1, 1), { style: {} }) as unknown as HTMLCanvasElement;
  return startRenderPdfPageToCanvas(pdf, page, canvas, 0.25).promise;
}

it("reports a page whose image couldn't be decoded instead of showing it blank", async () => {
  const pdf = await loadPdfDocument(await pageFixture("bad-image"));
  try {
    await expect(paint(pdf, 1)).rejects.toThrow("Could not render this PDF page.");
  } finally {
    await pdf.loadingTask.destroy();
  }
});

it.each(["broken-font", "broken-font-in-pattern", "unknown-map"] as const)(
  "reports a page whose font couldn't be loaded instead of leaving its text out (%s)", async (kind) => {
    const pdf = await loadPdfDocument(await pageFixture(kind));
    try {
      await expect(paint(pdf, 1)).rejects.toThrow("Could not render this PDF page.");
    } finally {
      await pdf.loadingTask.destroy();
    }
  },
);

it("reports a page whose character map doesn't download, each time it's drawn", async () => {
  assets.cmaps = "/pdf-worker/missing/";
  const pdf = await loadPdfDocument(await pageFixture("cjk"));
  try {
    for (const attempt of [1, 2]) {
      await expect(paint(pdf, 1), `attempt ${attempt}`).rejects.toThrow("Could not render this PDF page.");
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
});

it.each(["odd-type3", "large-scan"] as const)("shows the %s page the upload check accepts", async (kind) => {
  const pdf = await loadPdfDocument(await pageFixture(kind));
  await expect(paint(pdf, 1)).resolves.toMatchObject({ pageNumber: 1 });
  await pdf.loadingTask.destroy();
});

it("reports every page that shares an image it can't decode, and only those", async () => {
  const pdf = await loadPdfDocument(await pageFixture("bad-shared-image"));
  try {
    for (const page of [1, 2, 3]) await expect(paint(pdf, page), `page ${page}`).rejects.toThrow("Could not render this PDF page.");
    await expect(paint(pdf, 4)).resolves.toMatchObject({ pageNumber: 4 });
  } finally {
    await pdf.loadingTask.destroy();
  }
});

it.each([["not found", async () => new Response(null, { status: 404 })], ["offline", async () => { throw new TypeError("Failed to fetch"); }]])(
  "doesn't open a scan when its decoder is %s", async (_state, answer) => {
    asset.mockImplementationOnce(answer);
    await expect(loadPdfDocument(await pageFixture("scan"))).rejects.toThrow("Could not render this PDF page.");
    expect(asset).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\/pdf-worker\/[^/]+\/wasm\/jbig2_nowasm_fallback\.js$/));
  },
);

it("fetches no decoder for a PDF without scans", async () => {
  const pdf = await loadPdfDocument(await pageFixture("ordinary"));
  await expect(paint(pdf, 1)).resolves.toMatchObject({ pageNumber: 1 });
  await pdf.loadingTask.destroy();
  expect(asset).not.toHaveBeenCalled();
});

it.each(["scan", "cjk", "missing-font"] as const)("reads the frozen %s page with viewer assets", async (kind) => {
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
