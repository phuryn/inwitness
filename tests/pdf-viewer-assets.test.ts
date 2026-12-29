// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { ImageKind, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import { imageFailed } from "@/lib/pdf/page-images.mjs";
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
      expect(options).toMatchObject({
        useWasm: false, enableXfa: false, useSystemFonts: true, disableWorkerRendering: true,
      });
      // PDF.js needs its browser default to resize scans beyond the device's canvas limit.
      expect(options.isOffscreenCanvasSupported).toBeUndefined();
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
  asset.mockReset();
  assets.cmaps = undefined;
  vi.stubGlobal("fetch", asset);
});
afterEach(() => { vi.unstubAllGlobals(); });

function paint(pdf: Awaited<ReturnType<typeof loadPdfDocument>>, page: number) {
  const canvas = Object.assign(createCanvas(1, 1), { style: {} }) as unknown as HTMLCanvasElement;
  return startRenderPdfPageToCanvas(pdf, page, canvas, 0.25).promise;
}

it("checks each pixel format at its last required byte, including row padding", () => {
  for (const width of [1, 7, 8, 9, 15, 16, 17]) {
    for (const [kind, bits] of [
      [ImageKind.GRAYSCALE_1BPP, 1], [undefined, 1], [ImageKind.RGB_24BPP, 24], [ImageKind.RGBA_32BPP, 32],
    ] as const) {
      const height = 3;
      const data = new Uint8Array(Math.ceil(width * bits / 8) * height);
      expect(imageFailed({ width, height, kind, data }, ImageKind)).toBe(false);
      expect(imageFailed({ width, height, kind, data: data.subarray(1) }, ImageKind)).toBe(true);
    }
  }
});

it("accepts a worker bitmap without a separate pixel buffer", () => {
  expect(imageFailed({ width: 8, height: 8, bitmap: { width: 8, height: 8 }, data: null }, ImageKind)).toBe(false);
});

// Node returns raw image data. A browser bitmap doesn't expose its source buffer.
it.each(["bad-image", "empty-flate", "short-rgb", "short-mono"] as const)("reports null or short image data in Node (%s)", async (kind) => {
  const pdf = await loadPdfDocument(await pageFixture(kind));
  try {
    await expect(paint(pdf, 1)).rejects.toThrow("Could not render this PDF page.");
  } finally {
    await pdf.loadingTask.destroy();
  }
});

it.each([OPS.setFillColorN, OPS.setStrokeColorN])("checks short inline images nested in a tiling pattern (%s)", async (op) => {
  const pdf = await loadPdfDocument(await pageFixture("ordinary"));
  try {
    const page = await pdf.getPage(1);
    const render = page.render.bind(page);
    const image = { width: 3, height: 2, kind: ImageKind.RGBA_32BPP, data: new Uint8Array(23) };
    const nested = { fnArray: [OPS.paintInlineImageXObject], argsArray: [[image]] };
    const list = { fnArray: [op], argsArray: [["TilingPattern", null, nested]] };
    vi.spyOn(page, "render").mockImplementation((options) => render({
      ...options, operationsFilter: (index) => options.operationsFilter?.(index, list) ?? true,
    }));
    await expect(paint(pdf, 1)).rejects.toThrow("Could not render this PDF page.");
  } finally { await pdf.loadingTask.destroy(); }
});

it("keeps a failed image until both overlapping renders have checked it", async () => {
  const pdf = await loadPdfDocument(await pageFixture("bad-image"));
  try {
    const page = await pdf.getPage(1);
    const cleanup = vi.spyOn(page, "cleanup");
    const render = page.render.bind(page);
    const resume = Promise.withResolvers<void>();
    let started = 0;
    vi.spyOn(page, "render").mockImplementation((options) => {
      const task = render(options);
      // Hold the second real PDF.js task while the first finishes. Calling cleanup
      // now would clear the image just before the second task resolves.
      if (++started === 2) task.onContinue = (next: () => void) => { void resume.promise.then(next); };
      return task;
    });
    const first = paint(pdf, 1);
    const second = paint(pdf, 1);
    await expect(first).rejects.toThrow("Could not render this PDF page.");
    expect(started).toBe(2);
    expect.soft(cleanup).not.toHaveBeenCalled();
    resume.resolve();
    await expect(second).rejects.toThrow("Could not render this PDF page.");
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect([...page.objs]).toHaveLength(0);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

it("releases a scan after each draw and decodes it again on zoom", async () => {
  const pdf = await loadPdfDocument(await pageFixture("scan"));
  try {
    const page = await pdf.getPage(1);
    for (const scale of [0.25, 0.5]) {
      const canvas = Object.assign(createCanvas(1, 1), { style: {} });
      await startRenderPdfPageToCanvas(pdf, 1, canvas as unknown as HTMLCanvasElement, scale).promise;
      const ctx = canvas.getContext("2d");
      expect(ctx.getImageData(100 * scale, 200 * scale, 1, 1).data[0]).toBe(255);
      expect(ctx.getImageData(300 * scale, 200 * scale, 1, 1).data[0]).toBe(0);
      expect([...page.objs]).toHaveLength(0);
    }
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

it.each([
  ["not found", async () => new Response(null, { status: 404 })],
  ["empty", async () => new Response(null)],
  ["offline", async () => { throw new TypeError("Failed to fetch"); }],
])(
  "doesn't open a scan when its decoder is %s", async (_state, answer) => {
    asset.mockImplementationOnce(answer);
    await expect(loadPdfDocument(await pageFixture("scan"))).rejects.toThrow("Could not render this PDF page.");
    expect(asset).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\/pdf-worker\/[^/]+\/wasm\/jbig2_nowasm_fallback\.js$/));
  },
);

it("requires the fax decoder even when compressed page content hides the inline filter", async () => {
  const { bytes } = await freezePdfDocument(await pageFixture("inline-scan"));
  expect(Buffer.from(bytes).toString("latin1")).not.toMatch(/\/(?:JBIG2Decode|CCITTFaxDecode|CCF)\b/);
  asset.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(loadPdfDocument(bytes)).rejects.toThrow("Could not render this PDF page.");
  expect(asset).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/wasm\/jbig2_nowasm_fallback\.js$/));
});

it("fetches only the fax decoder for a PDF without scans", async () => {
  const pdf = await loadPdfDocument(await pageFixture("ordinary"));
  await expect(paint(pdf, 1)).resolves.toMatchObject({ pageNumber: 1 });
  await pdf.loadingTask.destroy();
  expect(asset).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/wasm\/jbig2_nowasm_fallback\.js$/));
});

it("also checks the JPEG 2000 decoder when the file names its filter", async () => {
  const bytes = Buffer.concat([await pageFixture("ordinary"), Buffer.from("\n% /JPXDecode\n")]);
  const pdf = await loadPdfDocument(bytes);
  await pdf.loadingTask.destroy();
  expect(asset.mock.calls.map(([url]) => url.split("/").pop()).sort())
    .toEqual(["jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"]);
});

it.each(["scan", "inline-scan", "cjk", "missing-font"] as const)("reads the frozen %s page with viewer assets", async (kind) => {
  const { bytes } = await freezePdfDocument(await pageFixture(kind));
  const pdf = await loadPdfDocument(bytes);
  try {
    const page = await pdf.getPage(1);
    if (kind === "scan" || kind === "inline-scan") {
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

it("scans for the JPEG 2000 filter without converting the document to text", async () => {
  const bytes = Buffer.concat([await pageFixture("ordinary"), Buffer.from("% /JPXDecodeMore")]);
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  try {
    const pdf = await loadPdfDocument(bytes);
    await pdf.loadingTask.destroy();
    expect(asset).toHaveBeenCalledTimes(1);
    expect(decode.mock.calls.some(([input]) => input === bytes)).toBe(false);
  } finally {
    decode.mockRestore();
  }
});

it("checks the painted page without asking the worker again and cleans up exactly once", async () => {
  const pdf = await loadPdfDocument(await pageFixture("broken-font"));
  const page = await pdf.getPage(1);
  const cleanup = vi.spyOn(page, "cleanup");
  const operators = vi.spyOn(page, "getOperatorList");
  const canvas = Object.assign(createCanvas(1, 1), { style: {} }) as unknown as HTMLCanvasElement;
  const job = startRenderPdfPageToCanvas(pdf, 1, canvas, 0.25);
  try {
    await expect(job.promise).rejects.toThrow();
    expect(job.painted).toBe(true);
    expect(operators).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
  } finally {
    await pdf.loadingTask.destroy();
  }
});
