"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { createContext, useContext, type ComponentProps, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { queuePdfRender, releasePdfCanvas } from "./renderQueue";
import { A4_PAGE_SIZE_PT } from "@/lib/pdf/geometry";
import { t } from "@/i18n";
import {
  startRenderPdfPageToCanvas,
  type RenderedPageMetrics,
} from "@/lib/pdf/viewer";

export type PdfLoadStatus = "loading" | "ready" | "error";

export interface PdfPageCanvasProps {
  /**
   * Single shared PDFDocumentProxy owned by the parent view via `useSharedPdfDocument`.
   * PdfPageCanvas never fetches raw URLs or creates per-page document copies.
   */
  pdfDoc: PDFDocumentProxy | null;
  docStatus: PdfLoadStatus;
  docError?: string | null;
  pageNumber: number;
  scale?: number;
  /**
   * Explicit target width in CSS pixels. When omitted, `fitWidth` automatically
   * measures the surrounding `.hb-pdf-stage` container so narrow screens never
   * clip the right edge of a PDF page.
   */
  fitWidthPx?: number;
  /**
   * Responsive width fitting when `fitWidthPx` is not set:
   * - "contain" (default): shrinks to fit narrow containers while keeping 1:1 natural
   *   PDF points on wide screens; `scale` still zooms relative to that baseline.
   * - "fill": fills the available container width up to a comfortable reading cap.
   * - false: renders strictly at `scale` without container fitting.
   */
  fitWidth?: "contain" | "fill" | false;
  /**
   * When true, defers rendering this page until it comes near the viewport via
   * IntersectionObserver (400 px rootMargin), keeping memory low on long contracts.
   */
  lazy?: boolean;
  /** Check even when off screen, behind pages near the viewport. */
  background?: boolean;
  /** Keep an active editor mounted even during a programmatic scroll. */
  active?: boolean;
  onPaintChange?: (metrics: RenderedPageMetrics | null) => void;
  /** Signing only. The immutable document ID, never the personal link. */
  signingDocumentId?: string;
  ariaLabel?: string;
  onPageChange?: (page: PdfPageState) => void;
}

export type PdfPageState =
  | { status: "loading"; metrics: null; error: null }
  | { status: "error"; metrics: null; error: string }
  | { status: "ready"; metrics: RenderedPageMetrics; error: null };

const loading: PdfPageState = { status: "loading", metrics: null, error: null };

const MAX_FILL_WIDTH_PX = 680;
const LAZY_ROOT_MARGIN = "400px 0px";

function measureStageInnerWidth(stage: HTMLElement): number | null {
  if (window.innerWidth <= 1 || window.innerHeight <= 1) return null;
  const style = window.getComputedStyle(stage);
  const padLeft = Number.parseFloat(style.paddingLeft) || 0;
  const padRight = Number.parseFloat(style.paddingRight) || 0;
  const inner = Math.floor(stage.clientWidth - padLeft - padRight - 2);
  return inner > 0 ? inner : null;
}

function observeWidth(stage: HTMLElement, update: (width: number) => void) {
  function measure() {
    const width = measureStageInnerWidth(stage);
    if (width !== null) update(width);
  }
  measure();
  // Invalidate placement before the next browser input event.
  const resize = () => flushSync(measure);
  if (typeof ResizeObserver === "undefined") {
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  return () => observer.disconnect();
}

// Signing cards all have the same gutters. Only their canvases subscribe to width.
const StackWidth = createContext<number | undefined>(undefined);

export function PdfPageStack({ children, ...props }: ComponentProps<"main">) {
  const container = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const stage = container.current?.querySelector<HTMLElement>(".hb-pdf-stage");
    if (stage) return observeWidth(stage, inner => setWidth(Math.min(inner, MAX_FILL_WIDTH_PX)));
  }, []);
  return <main {...props} ref={container}>
    <StackWidth.Provider value={width}>{children}</StackWidth.Provider>
  </main>;
}

export function PdfPageCanvas({
  pdfDoc,
  docStatus,
  docError = null,
  pageNumber,
  scale = 1,
  fitWidthPx,
  fitWidth = "contain",
  lazy = false,
  background = false,
  active = false,
  onPaintChange,
  signingDocumentId,
  ariaLabel,
  onPageChange,
}: PdfPageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const sharedWidth = useContext(StackWidth);
  const [localWidth, setLocalWidth] = useState<number | null>(null);
  const stageWidthPx = sharedWidth ?? localWidth;
  const naturalWidth = useRef(Infinity);
  const [aspect, setAspect] = useState(A4_PAGE_SIZE_PT.height / A4_PAGE_SIZE_PT.width);
  const near = !lazy || active || nearViewport || typeof IntersectionObserver === "undefined";
  // A fresh tab has no render history. On reload, recheck even a previously
  // failed page with no fields. Never persist success, PDF bytes or a bearer.
  const retryKey = signingDocumentId ? `pdf-retry:${signingDocumentId}:${pageNumber}` : null;
  const failedBeforeReload = useMemo(() => {
    if (!pdfDoc || !retryKey) return false;
    try {
      return sessionStorage.getItem(retryKey) === "1";
    } catch {
      return false;
    }
  }, [pdfDoc, retryKey]);

  useEffect(() => {
    const target = wrapRef.current;
    if (!lazy || !target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.length) setNearViewport(entries[entries.length - 1].isIntersecting);
    }, { rootMargin: LAZY_ROOT_MARGIN });
    observer.observe(target);
    return () => observer.disconnect();
  }, [lazy]);

  useLayoutEffect(() => {
    if (sharedWidth !== undefined || fitWidthPx || fitWidth === false) return;
    const canvas = canvasRef.current;
    const stage = canvas?.closest<HTMLElement>(".hb-pdf-stage") ??
      canvas?.parentElement?.parentElement ?? canvas?.parentElement;
    if (!stage) return;
    naturalWidth.current = Infinity;
    return observeWidth(stage, inner => {
      const cap = fitWidth === "fill" ? MAX_FILL_WIDTH_PX : naturalWidth.current;
      setLocalWidth(previous => previous && Math.min(previous, cap) === Math.min(inner, cap) ? previous : inner);
    });
  }, [sharedWidth, fitWidthPx, fitWidth, pdfDoc, pageNumber]);

  // Object identity distinguishes A -> B -> A even when the sizes match.
  // Releasing pixels does not change the target or its check result.
  const target = useMemo(() => ({
    pdfDoc, docStatus, pageNumber, scale, fitWidthPx, fitWidth, stageWidthPx,
  }), [pdfDoc, docStatus, pageNumber, scale, fitWidthPx, fitWidth, stageWidthPx]);
  // A return to the same width needs fresh pixels after eviction.
  const visit = useMemo(() => near ? { near } : null, [near]);
  // A paged editor reuses the same canvas. A success on another page
  // cannot clear a failure on this one.
  const [results, setResults] = useState<{
    doc: PDFDocumentProxy;
    pages: Record<number, { target: typeof target; visit: typeof visit; page: PdfPageState }>;
  }>();
  const result = results?.doc === pdfDoc ? results.pages[pageNumber] : undefined;
  const failure = useMemo<PdfPageState>(() => ({
    status: "error", metrics: null, error: docError ?? t("pdf.loadError"),
  }), [docError]);
  const retry = failedBeforeReload && !result;
  const hasBitmap = visit !== null && result?.target === target && result.visit === visit;
  // A new fit width changes the bitmap, not the frozen content checked for signing.
  // Paged editors and explicit zoom still require a matching render.
  const checked = Boolean(result && (result.target === target || (lazy && result.target.scale === scale)));
  const shouldRender = near || (background && !checked) || retry;
  let pageState: PdfPageState = loading;
  if (docStatus === "error" || retry) pageState = failure;
  else if (result && (checked || result.page.status === "error")) {
    pageState = result.page;
  }

  useLayoutEffect(() => {
    if (!retryKey || !result) return;
    try {
      if (result.page.status === "error") sessionStorage.setItem(retryKey, "1");
      else sessionStorage.removeItem(retryKey);
    } catch {
      // A blocked write must not interrupt status delivery.
    }
  }, [retryKey, result]);

  const notify = useRef(onPageChange);
  useLayoutEffect(() => { notify.current = onPageChange; });
  useLayoutEffect(() => { notify.current?.(pageState); }, [pageState, pageNumber]);

  const visibleMetrics = hasBitmap ? pageState.metrics : null;
  useLayoutEffect(() => { onPaintChange?.(visibleMetrics); }, [onPaintChange, visibleMetrics]);

  const job = useRef<{
    target: typeof target;
    queue: ReturnType<typeof queuePdfRender>;
    handle?: ReturnType<typeof startRenderPdfPageToCanvas>;
  } | null>(null);
  const currentVisit = useRef(visit);
  useLayoutEffect(() => {
    const canvas = canvasRef.current!;
    return () => {
      job.current?.queue.cancel();
      job.current = null;
      releasePdfCanvas(canvas);
    };
  }, [pdfDoc]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current!;
    currentVisit.current = visit;
    const previous = job.current;
    if (previous && previous.target !== target) {
      // The queue serializes a replacement behind a check that has already started.
      if (!previous.handle?.painted) previous.queue.cancel();
      job.current = null;
    }
    // A scroll can discard queued work. Let a running task publish even if
    // the page is no longer visible when the check settles.
    if (job.current && !shouldRender && job.current.queue.dropPending()) job.current = null;
    if (job.current) {
      job.current.queue.prioritize(near);
      return;
    }
    if (!near && canvas.width) canvas.width = canvas.height = 0;
    const { pdfDoc, docStatus, pageNumber, scale, fitWidthPx, fitWidth, stageWidthPx } = target;
    if (!pdfDoc || docStatus !== "ready" || !shouldRender || hasBitmap) return;

    const queue = queuePdfRender(canvas, !near, async (signal) => {
      const publish = (page: PdfPageState) => {
        if (signal.aborted) return;
        if (job.current?.queue === queue) job.current = null;
        const retained = currentVisit.current;
        if (!retained) canvas.width = canvas.height = 0;
        else if (page.metrics) setAspect(page.metrics.heightPt / page.metrics.widthPt);
        setResults(previous => ({
          doc: pdfDoc,
          pages: {
            ...(previous?.doc === pdfDoc ? previous.pages : {}),
            [pageNumber]: { target, visit: retained, page },
          },
        }));
      };
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (signal.aborted) return;
        const base = page.getViewport({ scale: 1 });
        naturalWidth.current = base.width;
        const width = fitWidthPx || (fitWidth && stageWidthPx
          ? (fitWidth === "fill" ? stageWidthPx : Math.min(stageWidthPx, base.width))
          : base.width);
        const handle = startRenderPdfPageToCanvas(pdfDoc, pageNumber, canvas, width / base.width * scale);
        if (job.current) job.current.handle = handle;
        signal.addEventListener("abort", handle.cancel, { once: true });
        const metrics = await handle.promise;
        signal.removeEventListener("abort", handle.cancel);
        publish({ status: "ready", metrics, error: null });
      } catch (err) {
        if (signal.aborted) return;
        const error = err instanceof Error ? err.message : t("pdf.loadError");
        console.warn("[inwitness:pdf] render", error);
        publish({ status: "error", metrics: null, error });
      }
    });
    job.current = { target, queue };
  }, [target, shouldRender, near, hasBitmap, visit]);

  // Reserve the page independently of PDF.js changing the backing bitmap.
  // A4 is the initial estimate until this page's viewport is available.
  const layoutWidth = fitWidth === "fill" && !fitWidthPx && stageWidthPx ? stageWidthPx * scale : null;

  return (
    <div
      ref={wrapRef}
      className="hb-pdf-canvas-wrap"
      role="img"
      aria-label={ariaLabel ?? t("pdf.pageAriaLabel", { page: pageNumber })}
      data-pdf-status={pageState.status}
      data-pdf-painted={hasBitmap && pageState.status === "ready"}
      data-pdf-lazy-deferred={shouldRender || checked ? undefined : "true"}
    >
      <canvas ref={canvasRef} width={0} height={0} className="hb-pdf-canvas" data-fit-layout={layoutWidth ? "" : undefined}
        style={layoutWidth ? { width: layoutWidth, height: layoutWidth * aspect } : undefined} />
      {pageState.status === "loading" || (near && !hasBitmap && pageState.status === "ready") ? (
        <p className="hb-pdf-status hb-meta">{t("pdf.loading")}</p>
      ) : null}
      {pageState.status === "error" ? (
        <p className="hb-pdf-status hb-meta">
          {pageState.error}
        </p>
      ) : null}
    </div>
  );
}
