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
    stageWidth = 762;
    await act(async () => resized());
    expect(renderPage).toHaveBeenCalledTimes(initialRenders);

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

function controlledPages() {
  const doc = {
    numPages: 8,
    getPage: async () => ({ getViewport: () => ({ width: 600, height: 800 }) }),
  } as unknown as PDFDocumentProxy;
  const jobs: { page: number; finish: () => void; fail: () => void }[] = [];
  vi.mocked(startRenderPdfPageToCanvas).mockImplementation((_doc, page, canvas, scale) => {
    canvas.width = 600 * scale;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    jobs.push({ page, finish: resolve, fail: () => reject(new Error("Missing image")) });
    return { cancel: vi.fn(), promise: promise.then(() => ({
      pageNumber: page, scale, widthPt: 600, heightPt: 800, widthPx: 600 * scale, heightPx: 800 * scale,
    })) };
  });
  const canvas = (scale: number, page = 1, lazy = false) =>
    <PdfPageCanvas key={lazy ? page : "viewer"} pdfDoc={doc} docStatus="ready" pageNumber={page} scale={scale} fitWidth={false} lazy={lazy} />;
  return { canvas, jobs, doc };
}

it("waits for the replacement check when zoom returns to the last painted size", async () => {
  const { canvas, jobs } = controlledPages();
  const view = render(canvas(1));
  await waitFor(() => expect(jobs).toHaveLength(1));
  await act(async () => jobs[0].finish());
  const page = screen.getByRole("img");
  expect(page).toHaveAttribute("data-pdf-status", "ready");
  await act(async () => view.rerender(canvas(1.25)));
  expect(page.querySelector("canvas")!.width).toBe(750);
  await act(async () => view.rerender(canvas(1)));
  expect(page).toHaveAttribute("data-pdf-status", "loading");
  await act(async () => jobs[1].finish());
  expect(page).toHaveAttribute("data-pdf-status", "loading");
  await act(async () => jobs[2].finish());
  expect(page).toHaveAttribute("data-pdf-status", "ready");
});

it("keeps a failed check visible throughout a retry", async () => {
  const { canvas, jobs } = controlledPages();
  const view = render(canvas(1));
  await waitFor(() => expect(jobs).toHaveLength(1));
  await act(async () => jobs[0].fail());
  await act(async () => view.rerender(canvas(1.25)));
  expect(screen.getByRole("img")).toHaveAttribute("data-pdf-status", "error");
  expect(screen.getByText("Missing image")).toBeVisible();
  await act(async () => jobs[1].finish());
  expect(screen.getByRole("img")).toHaveAttribute("data-pdf-status", "ready");
});

it("does not clear one page's error by painting another page in the same viewer", async () => {
  const { canvas, jobs } = controlledPages();
  const view = render(canvas(1));
  await waitFor(() => expect(jobs).toHaveLength(1));
  await act(async () => jobs[0].fail());
  await act(async () => view.rerender(canvas(1, 2)));
  await act(async () => jobs[1].finish());
  expect(screen.getByRole("img")).toHaveAttribute("data-pdf-status", "ready");
  await act(async () => view.rerender(canvas(1)));
  expect(screen.getByRole("img")).toHaveAttribute("data-pdf-status", "error");
  await act(async () => jobs[2].finish());
  expect(screen.getByRole("img")).toHaveAttribute("data-pdf-status", "ready");
});

it("redraws released pixels on return and limits redraws to two nearby pages at once", async () => {
  const { canvas, jobs } = controlledPages();
  const visibility = new Map<Element, (near: boolean) => void>();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(el: Element) { visibility.set(el, near => this.callback([{ isIntersecting: near }])); }
    disconnect() {}
  });
  try {
    const pages = (scale: number) => Array.from({ length: 8 }, (_, i) => canvas(scale, i + 1, true));
    const view = render(<>{pages(1)}</>);
    const show = (i: number, near: boolean) => visibility.get(screen.getAllByRole("img")[i])!(near);
    for (let i = 0; i < 8; i++) {
      await act(async () => show(i, true));
      await act(async () => jobs[i].finish());
      await act(async () => show(i, false));
    }
    await act(async () => { for (let i = 4; i < 8; i++) show(i, true); });
    expect(jobs.slice(8).map(job => job.page)).toEqual([5, 6]);
    await act(async () => jobs.slice(8).forEach(job => job.finish()));
    expect(jobs.slice(8).map(job => job.page)).toEqual([5, 6, 7, 8]);
    await act(async () => jobs.slice(10).forEach(job => job.finish()));
    await act(async () => view.rerender(<>{pages(1.25)}</>));
    expect(jobs.slice(12)).toHaveLength(2);
    await act(async () => jobs.slice(12).forEach(job => job.finish()));
    expect(jobs.slice(12).map(job => job.page)).toEqual([5, 6, 7, 8]);
    expect(screen.getAllByRole("img")[0]).toHaveAttribute("data-pdf-status", "loading");
    await act(async () => jobs.slice(14).forEach(job => job.finish()));
    await act(async () => show(0, true));
    expect(jobs[16].page).toBe(1);
    await act(async () => jobs[16].finish());
  } finally {
    vi.unstubAllGlobals();
  }
});

it("releases checked background pixels, redraws on approach and frees the canvas on unmount", async () => {
  let show: (near: boolean) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      show = near => callback([{ isIntersecting: near }]);
    }
    observe() {}
    disconnect() {}
  });
  const { doc, jobs } = controlledPages();
  const card = (width: number) => (
    <PdfPageCanvas pdfDoc={doc} docStatus="ready" pageNumber={1} fitWidthPx={width} lazy background />
  );
  try {
    const view = render(card(300));
    const page = screen.getByRole("img");
    const bitmap = page.querySelector("canvas")!;
    await waitFor(() => expect(jobs).toHaveLength(1));
    await act(async () => jobs[0].finish());
    expect(page).toHaveAttribute("data-pdf-status", "ready");
    expect(bitmap.width).toBe(0);
    await act(async () => view.rerender(card(600)));
    expect(jobs).toHaveLength(1);
    expect(page).toHaveAttribute("data-pdf-status", "ready");
    expect(page).toHaveAttribute("data-pdf-painted", "false");
    await act(async () => show(true));
    expect(jobs).toHaveLength(2);
    await act(async () => jobs[1].finish());
    expect(bitmap.width).toBe(600);
    expect(page).toHaveAttribute("data-pdf-painted", "true");
    view.unmount();
    expect(bitmap.width).toBe(0);
    expect(bitmap.height).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("frees both slots when previews close with checks still pending", async () => {
  const { canvas, jobs } = controlledPages();
  const first = render(canvas(1));
  const second = render(canvas(1, 2));
  await waitFor(() => expect(jobs).toHaveLength(2));
  first.unmount();
  second.unmount();
  try {
    render(canvas(1, 3));
    await act(async () => {});
    expect(jobs[2]?.page).toBe(3);
  } finally {
    await act(async () => jobs.forEach(job => job.finish()));
  }
});
