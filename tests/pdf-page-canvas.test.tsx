import { act, render, screen, waitFor } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { expect, it, vi } from "vitest";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { startRenderPdfPageToCanvas } from "@/lib/pdf/viewer";

vi.mock("@/lib/pdf/viewer", () => ({
  startRenderPdfPageToCanvas: vi.fn(),
}));

it("keeps the painted page through a transient 1×1 viewport and refits at phone width", async () => {
  const renderPage = vi.mocked(startRenderPdfPageToCanvas);
  let stageWidth = 662;
  let resized = () => {};
  const stageSize = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => stageWidth);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) {
      resized = callback;
    }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 900);
  const pageSize = { width: 595, height: 842 };
  const document = {
    numPages: 1,
    getPage: async () => ({ getViewport: () => pageSize }),
  } as unknown as PDFDocumentProxy;
  renderPage.mockImplementation((_document, pageNumber, _canvas, scale) => ({
    cancel: vi.fn(),
    promise: Promise.resolve({
      pageNumber, scale, widthPt: pageSize.width, heightPt: pageSize.height,
      widthPx: pageSize.width * scale, heightPx: pageSize.height * scale,
    }),
  }));
  try {
    render(
      <div className="hb-pdf-stage" style={{ padding: 8 }}>
        <PdfPageCanvas pdfDoc={document} docStatus="ready" pageNumber={1} />
      </div>
    );
    const surface = screen.getByRole("img");
    await waitFor(() => expect(surface).toHaveAttribute("data-pdf-status", "ready"));
    expect(renderPage).toHaveBeenLastCalledWith(document, 1, expect.any(HTMLCanvasElement), 1);
    const initialRenders = renderPage.mock.calls.length;

    await act(async () => {
      vi.stubGlobal("innerWidth", 1);
      vi.stubGlobal("innerHeight", 1);
      stageWidth = 102;
      resized();
    });
    expect(renderPage).toHaveBeenCalledTimes(initialRenders);
    expect(surface).toHaveAttribute("data-pdf-status", "ready");

    await act(async () => {
      vi.stubGlobal("innerWidth", 390);
      vi.stubGlobal("innerHeight", 844);
      stageWidth = 354;
      resized();
    });
    expect(renderPage).toHaveBeenLastCalledWith(document, 1, expect.any(HTMLCanvasElement), 336 / pageSize.width);
    expect(surface).toHaveAttribute("data-pdf-status", "ready");
  } finally {
    stageSize.mockRestore();
    vi.unstubAllGlobals();
  }
});
