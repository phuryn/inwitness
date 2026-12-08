"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import {
  startRenderPdfPageToCanvas,
  type PdfRenderHandle,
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
  /**
   * Forces immediate rendering even when `lazy` is true (e.g. when the signer jumps
   * to a field on this page via "Next field").
   */
  forceRender?: boolean;
  ariaLabel?: string;
  onPageRendered?: (metrics: RenderedPageMetrics) => void;
  onStatusChange?: (status: PdfLoadStatus, errorMessage?: string | null) => void;
}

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

interface CanvasRenderState {
  doc: PDFDocumentProxy | null;
  page: number;
  renderKey: string;
  status: PdfLoadStatus;
  error: string | null;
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
  forceRender = false,
  ariaLabel,
  onPageRendered,
  onStatusChange,
}: PdfPageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeRenderRef = useRef<PdfRenderHandle | null>(null);

  const [nearViewport, setNearViewport] = useState<boolean>(
    () => !lazy || forceRender || typeof IntersectionObserver === "undefined"
  );
  const [stageWidthPx, setStageWidthPx] = useState<number | null>(null);
  const [renderState, setRenderState] = useState<CanvasRenderState>({
    doc: null,
    page: 0,
    renderKey: "",
    status: "loading",
    error: null,
  });

  const onPageRenderedRef = useRef(onPageRendered);
  const onStatusChangeRef = useRef(onStatusChange);
  useEffect(() => {
    onPageRenderedRef.current = onPageRendered;
    onStatusChangeRef.current = onStatusChange;
  }, [onPageRendered, onStatusChange]);

  const shouldRender = !lazy || forceRender || nearViewport;

  useEffect(() => {
    if (shouldRender) return;
    const target = wrapRef.current;
    if (!target || typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: LAZY_ROOT_MARGIN }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [shouldRender]);

  useEffect(() => {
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
      if (inner !== null) {
        setStageWidthPx((prev) =>
          prev !== null && Math.abs(prev - inner) < 2 ? prev : inner
        );
      }
    };

    update();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }

    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [fitWidthPx, fitWidth]);

  const renderKey = `${scale}|${fitWidthPx ?? ""}|${String(fitWidth)}|${stageWidthPx ?? ""}`;

  useEffect(() => {
    let cancelled = false;

    if (!shouldRender || docStatus !== "ready" || !pdfDoc) {
      return;
    }

    const doc = pdfDoc;

    async function render() {
      const canvas = canvasRef.current;
      if (!canvas) return;

      try {
        const safePage = Math.min(Math.max(1, pageNumber), doc.numPages);
        const page = await doc.getPage(safePage);
        if (cancelled) return;

        let effectiveScale = scale;
        const base = page.getViewport({ scale: 1 });
        if (fitWidthPx && fitWidthPx > 0) {
          effectiveScale = (fitWidthPx / base.width) * scale;
        } else if (fitWidth !== false) {
          const measured = stageWidthPx ?? measureStageInnerWidth(canvas);
          if (measured && measured > 0) {
            const targetBaseWidth =
              fitWidth === "fill"
                ? Math.min(measured, MAX_FILL_WIDTH_PX)
                : Math.min(measured, base.width);
            effectiveScale = (targetBaseWidth / base.width) * scale;
          }
        }

        if (activeRenderRef.current) {
          activeRenderRef.current.cancel();
          try {
            await activeRenderRef.current.promise;
          } catch {
            // Wait for previous canvas operation to unwind before reusing canvas.
          }
          activeRenderRef.current = null;
        }
        if (cancelled) return;

        const handle = startRenderPdfPageToCanvas(
          doc,
          safePage,
          canvas,
          effectiveScale
        );
        activeRenderRef.current = handle;
        const metrics = await handle.promise;
        if (activeRenderRef.current === handle) {
          activeRenderRef.current = null;
        }
        if (cancelled) return;
        setRenderState({
          doc,
          page: pageNumber,
          renderKey,
          status: "ready",
          error: null,
        });
        onPageRenderedRef.current?.(metrics);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : "";
        const msg = err instanceof Error ? err.message : "";
        if (
          name === "RenderingCancelledException" ||
          msg === "RenderCancelled"
        ) {
          return;
        }
        console.warn("[inwitness:pdf] render", err instanceof Error ? `${name}: ${msg}` : String(err));
        setRenderState({
          doc,
          page: pageNumber,
          renderKey,
          status: "error",
          error: err instanceof Error ? err.message : t("pdf.loadError"),
        });
      }
    }

    void render();

    return () => {
      cancelled = true;
      if (activeRenderRef.current) {
        activeRenderRef.current.cancel();
      }
    };
  }, [
    pdfDoc,
    docStatus,
    shouldRender,
    pageNumber,
    scale,
    fitWidthPx,
    fitWidth,
    stageWidthPx,
    renderKey,
  ]);

  let effectiveStatus: PdfLoadStatus;
  let effectiveError: string | null = null;
  if (docStatus === "error") {
    effectiveStatus = "error";
    effectiveError = docError ?? t("pdf.loadError");
  } else if (docStatus === "loading" || !pdfDoc || !shouldRender) {
    effectiveStatus = "loading";
  } else if (
    renderState.doc === pdfDoc &&
    renderState.page === pageNumber &&
    renderState.renderKey === renderKey
  ) {
    effectiveStatus = renderState.status;
    effectiveError = renderState.error;
  } else {
    effectiveStatus = "loading";
  }

  useEffect(() => {
    onStatusChangeRef.current?.(effectiveStatus, effectiveError);
  }, [effectiveStatus, effectiveError]);

  return (
    <div
      ref={wrapRef}
      className="hb-pdf-canvas-wrap"
      role="img"
      aria-label={ariaLabel ?? t("pdf.pageAriaLabel", { page: pageNumber })}
      data-pdf-status={effectiveStatus}
      data-pdf-lazy-deferred={shouldRender ? undefined : "true"}
    >
      <canvas ref={canvasRef} className="hb-pdf-canvas" />
      {effectiveStatus === "loading" ? (
        <p className="hb-pdf-status hb-meta">{t("pdf.loading")}</p>
      ) : null}
      {effectiveStatus === "error" ? (
        <p className="hb-pdf-status hb-error">
          {effectiveError ?? t("pdf.loadError")}
        </p>
      ) : null}
    </div>
  );
}
