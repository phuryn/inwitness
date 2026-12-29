"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { queuePdfRender } from "./renderQueue";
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

function measureStageInnerWidth(canvas: HTMLCanvasElement): number | null {
  // Chromium can briefly collapse the viewport to 1×1 during a full-page
  // capture. Keep the last usable layout instead of scheduling a redraw.
  if (window.innerWidth <= 1 || window.innerHeight <= 1) return null;

  const stage =
    canvas.closest<HTMLElement>(".hb-pdf-stage") ??
    canvas.parentElement?.parentElement ??
    canvas.parentElement;
  if (!stage) return null;
  const style = window.getComputedStyle(stage);
  const padLeft = Number.parseFloat(style.paddingLeft) || 0;
  const padRight = Number.parseFloat(style.paddingRight) || 0;
  const inner = Math.floor(stage.clientWidth - padLeft - padRight - 2);
  return inner > 0 ? inner : null;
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
  signingDocumentId,
  ariaLabel,
  onPageChange,
}: PdfPageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [stageWidthPx, setStageWidthPx] = useState<number | null>(null);
  const [aspect, setAspect] = useState(A4_PAGE_SIZE_PT.height / A4_PAGE_SIZE_PT.width);
  const near = !lazy || nearViewport || typeof IntersectionObserver === "undefined";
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
    if (fitWidthPx || fitWidth === false) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stage =
      canvas.closest<HTMLElement>(".hb-pdf-stage") ??
      canvas.parentElement?.parentElement ??
      canvas.parentElement;
    if (!stage) return;

    const update = () => {
      const inner = measureStageInnerWidth(canvas);
      if (inner !== null) setStageWidthPx(fitWidth === "fill" ? Math.min(inner, MAX_FILL_WIDTH_PX) : inner);
    };
    update();
    // Invalidate placement and signing before the next browser input event.
    const resize = () => flushSync(update);
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", resize);
      return () => window.removeEventListener("resize", resize);
    }
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [fitWidthPx, fitWidth]);

  // Object identity distinguishes A -> B -> A even when the sizes match.
  // Leaving the viewport alone doesn't invalidate a completed paint.
  const target = useMemo(() => ({
    pdfDoc, docStatus, pageNumber, scale, fitWidthPx, fitWidth, stageWidthPx,
  }), [pdfDoc, docStatus, pageNumber, scale, fitWidthPx, fitWidth, stageWidthPx]);
  // A paged editor reuses the same canvas. A success on another page
  // cannot clear a failure on this one.
  const [results, setResults] = useState<{
    doc: PDFDocumentProxy;
    pages: Record<number, { target: typeof target; page: PdfPageState }>;
  }>();
  const result = results?.doc === pdfDoc ? results.pages[pageNumber] : undefined;
  const failure = useMemo<PdfPageState>(() => ({
    status: "error", metrics: null, error: docError ?? t("pdf.loadError"),
  }), [docError]);
  const retry = failedBeforeReload && !result;
  const shouldRender = near || background || retry;
  let pageState: PdfPageState = loading;
  if (docStatus === "error" || retry) pageState = failure;
  else if (result && (result.target === target || result.page.status === "error")) {
    pageState = result.page;
  }

  useLayoutEffect(() => {
    if (!retryKey || !result || result.target !== target) return;
    try {
      if (result.page.status === "error") sessionStorage.setItem(retryKey, "1");
      else sessionStorage.removeItem(retryKey);
    } catch {
      // A blocked write must not interrupt status delivery.
    }
  }, [retryKey, result, target]);

  const notify = useRef(onPageChange);
  useLayoutEffect(() => { notify.current = onPageChange; });
  useLayoutEffect(() => { notify.current?.(pageState); }, [pageState, pageNumber]);

  const job = useRef<ReturnType<typeof queuePdfRender> | null>(null);
  const ready = pageState.status === "ready";
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const { pdfDoc, docStatus, pageNumber, scale, fitWidthPx, fitWidth, stageWidthPx } = target;
    if (!canvas || !pdfDoc || docStatus !== "ready" || !shouldRender || ready) return;

    const queued = queuePdfRender(canvas, background, async (signal) => {
      const publish = (page: PdfPageState) => {
        if (signal.aborted) return;
        setResults(previous => ({
          doc: pdfDoc,
          pages: {
            ...(previous?.doc === pdfDoc ? previous.pages : {}),
            [pageNumber]: { target, page },
          },
        }));
      };
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (signal.aborted) return;
        const base = page.getViewport({ scale: 1 });
        if (fitWidth === "fill") setAspect(base.height / base.width);
        const width = fitWidthPx || (fitWidth && stageWidthPx
          ? (fitWidth === "fill" ? stageWidthPx : Math.min(stageWidthPx, base.width))
          : base.width);
        const handle = startRenderPdfPageToCanvas(pdfDoc, pageNumber, canvas, width / base.width * scale);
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
    job.current = queued;
    return () => {
      job.current = null;
      queued.cancel();
    };
  }, [target, shouldRender, ready, background]);

  useLayoutEffect(() => { job.current?.prioritize(near); }, [near, target, shouldRender, background]);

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
      data-pdf-lazy-deferred={shouldRender || ready ? undefined : "true"}
    >
      <canvas ref={canvasRef} className="hb-pdf-canvas"
        style={layoutWidth ? { width: layoutWidth, height: layoutWidth * aspect } : undefined} />
      {pageState.status === "loading" ? (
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
