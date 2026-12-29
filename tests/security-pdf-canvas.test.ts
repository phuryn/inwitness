import { renderHook, waitFor } from "@testing-library/react";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
﻿import type { PDFDocumentProxy } from "pdfjs-dist";
import { expect, it, vi } from "vitest";
import { startRenderPdfPageToCanvas } from "@/lib/pdf/viewer";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ version: "fixture", GlobalWorkerOptions: {}, AnnotationMode: { DISABLE: 0 } }));

it.each([[390, 25_000], [1280, 40_000], [0.1, 200_000_000]])(
  "caps a %s × %s page's backing store without changing its layout", async (width, height) => {
    const viewport = { width, height };
    const render = vi.fn(() => ({ promise: Promise.resolve() }));
    const doc = { getPage: async () => ({ getViewport: () => viewport, render, objs: [], commonObjs: [], cleanup: vi.fn() }) } as unknown as PDFDocumentProxy;
    const canvas = document.createElement("canvas");
    vi.stubGlobal("devicePixelRatio", 2);
    try {
      await expect(startRenderPdfPageToCanvas(doc, 1, canvas, 1).promise)
        .resolves.toMatchObject({ widthPt: width, heightPt: height, widthPx: width, heightPx: height, scale: 1 });
      expect(canvas.width * canvas.height).toBeLessThanOrEqual(16_777_216);
      expect(canvas.style.width).toBe(`${width}px`);
      expect(canvas.style.height).toBe(`${height}px`);
    } finally { vi.unstubAllGlobals(); }
  },
);


it("requests the verified fax decoder while the repository is still reading the PDF", async () => {
  const pending = Promise.withResolvers<Uint8Array | null>();
  const fetch = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal("fetch", fetch);
  const view = renderHook(() => useSharedPdfDocument("sample", () => pending.promise));
  try {
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/wasm\/jbig2_nowasm_fallback\.js$/)));
    expect(view.result.current.status).toBe("loading");
  } finally {
    view.unmount();
    pending.resolve(null);
    vi.unstubAllGlobals();
  }
});
