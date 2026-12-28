import "./pdfjs-compat.mjs";
import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjsModulePromise: Promise<PdfJs> | null = null;

export async function getPdfJs(): Promise<PdfJs> {
  if (typeof window === "undefined") {
    throw new Error("PDF.js can only be loaded in the browser");
  }
  if (!pdfjsModulePromise) {
    pdfjsModulePromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((mod) => {
      // Bump the revision when the shim changes. Workers are immutable for a year.
      mod.GlobalWorkerOptions.workerSrc = `/pdf-worker/${mod.version}/pdf.worker.min.mjs?legacy=2`;
      return mod;
    });
  }
  return pdfjsModulePromise;
}

// PDF.js 6.5 marks the operator list complete on a stream error. Once drawing
// has started, render().promise can therefore resolve with a partial or empty
// page even with stopAtErrors. Observe StreamKind.ERROR on the document's own
// port and invalidate both current and cached renders. Recheck on PDF.js upgrades.
const streamFailures = new WeakMap<PDFDocumentProxy, AbortSignal>();
const streamError = 5;

function watchDrawingErrors(doc: PDFDocumentProxy) {
  const task = doc.loadingTask;
  // The loading task owns and destroys the worker, including the loopback port.
  const { port } = Reflect.get(task, "_worker") as { port: Worker };
  const failure = new AbortController();
  streamFailures.set(doc, failure.signal);
  port.addEventListener("message", ({ data }) => {
    if (data.targetName === task.docId && data.stream === streamError) {
      failure.abort(new Error(data.reason?.message ?? "PDF stream failed"));
    }
  });
}

/**
 * Loads a PDF safely from authorized bytes with PDF.js 6.x:
 * - No raw URL fetches (all bytes come through workspace-authorized repositories)
 * - No scripting (never loads pdf.sandbox, never runs PDF JS)
 * - No XFA forms (enableXfa: false)
 * - No external WASM fetches (useWasm: false)
 * - Main-thread canvas rendering (disableWorkerRendering: true)
 */
export async function loadPdfDocument(
  bytes: Uint8Array
): Promise<PDFDocumentProxy> {
  const pdfjs = await getPdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    enableXfa: false,
    useWasm: false,
    disableWorkerRendering: true,
    useSystemFonts: true,
    stopAtErrors: true,
  });
  const doc = await task.promise;
  watchDrawingErrors(doc);
  return doc;
}

export interface RenderedPageMetrics {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  widthPx: number;
  heightPx: number;
  scale: number;
}

export interface PdfRenderHandle {
  promise: Promise<RenderedPageMetrics>;
  cancel: () => void;
}

const maxCanvasPixels = 16_777_216;

export function startRenderPdfPageToCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number
): PdfRenderHandle {
  let cancelled = false;
  let activeTask: { cancel: () => void; promise: Promise<void> } | null = null;

  const promise = (async (): Promise<RenderedPageMetrics> => {
    const pdfjs = await getPdfJs();
    const page = await doc.getPage(pageNumber);
    if (cancelled) {
      throw new Error("RenderCancelled");
    }

    const baseViewport = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale });
    const dpr =
      typeof window !== "undefined"
        ? Math.min(window.devicePixelRatio || 1, 2)
        : 1;

    const ratio = Math.min(dpr, Math.sqrt(maxCanvasPixels / viewport.width / viewport.height),
      maxCanvasPixels / viewport.width, maxCanvasPixels / viewport.height);
    canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
    canvas.height = Math.max(1, Math.min(Math.floor(viewport.height * ratio), Math.floor(maxCanvasPixels / canvas.width)));
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    const failure = streamFailures.get(doc);
    if (failure?.aborted) throw failure.reason;
    // AnnotationMode.DISABLE ensures a stranger's PDF forms/widgets/JS links are never painted.
    const renderTask = page.render({
      canvas,
      viewport,
      annotationMode: pdfjs.AnnotationMode.DISABLE,
      transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
    });
    activeTask = renderTask;

    const cancel = () => renderTask.cancel();
    failure?.addEventListener("abort", cancel);
    try {
      await renderTask.promise;
    } catch (error) {
      throw failure?.aborted ? failure.reason : error;
    } finally {
      failure?.removeEventListener("abort", cancel);
    }
    if (failure?.aborted) throw failure.reason;

    return {
      pageNumber,
      widthPt: baseViewport.width,
      heightPt: baseViewport.height,
      widthPx: viewport.width,
      heightPx: viewport.height,
      scale,
    };
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      if (activeTask) {
        try {
          activeTask.cancel();
        } catch {
          // Ignore already-finished tasks.
        }
      }
    },
  };
}

export async function renderPdfPageToCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number
): Promise<RenderedPageMetrics> {
  return startRenderPdfPageToCanvas(doc, pageNumber, canvas, scale).promise;
}

export interface PdfTextSpan {
  str: string;
  x: number;
  y: number;
  width: number;
}

export interface SignerAnchorResult {
  matched: boolean;
  page: number;
  x: number;
  y: number;
}

function normalizePhraseForSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSingleCodepoint(ch: string): string {
  return ch
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[łŁ]/g, "l")
    .toLowerCase();
}

const MAX_INTRA_NAME_GAP_PT = 24;

interface PositionedNormChar {
  ch: string;
  x: number;
  /** Horizontal whitespace/column gap immediately before this glyph in PDF points. */
  gapBeforePt: number;
}

/**
 * Pure glyph-position-aware full-name matcher against PDF.js TextContent items
 * (in bottom-left PDF point user space).
 *
 * - Matches ONLY the signer's full name on whole-word boundaries (never a surname alone).
 * - Anchors directly to the matched name's own glyph x-origin even when two signature
 *   blocks share one horizontal row with a small gap or sit inside one combined text span.
 * - Rejects matches that bridge a large column gap (> 24 pt) between tokens.
 * - Returns null when the full name is absent or appears ambiguously across columns.
 */
export function findSignerAnchorInTextSpans(
  spans: readonly PdfTextSpan[],
  signerName: string
): { x: number; y: number } | null {
  const normTarget = normalizePhraseForSearch(signerName);
  if (!normTarget) return null;

  // Group non-empty spans into horizontal rows (within 4 pt vertical tolerance).
  const sorted = [...spans]
    .filter((s) => s.str.trim().length > 0)
    .sort((a, b) => {
      if (Math.abs(a.y - b.y) > 4) return b.y - a.y;
      return a.x - b.x;
    });

  const rows: Array<{ y: number; spans: PdfTextSpan[] }> = [];
  for (const span of sorted) {
    const prevRow = rows[rows.length - 1];
    if (prevRow && Math.abs(prevRow.y - span.y) <= 4) {
      prevRow.spans.push(span);
    } else {
      rows.push({ y: span.y, spans: [span] });
    }
  }

  const matches: Array<{ x: number; y: number }> = [];

  for (const row of rows) {
    row.spans.sort((a, b) => a.x - b.x);
    const positioned: PositionedNormChar[] = [];
    let prevSpanEndX: number | null = null;

    for (const span of row.spans) {
      const codepoints = Array.from(span.str);
      if (codepoints.length === 0) continue;

      const spanWidth = Math.max(span.width, codepoints.length * 4);
      const charAdvance = spanWidth / codepoints.length;
      const interSpanGap =
        prevSpanEndX !== null ? Math.max(0, span.x - prevSpanEndX) : 0;

      if (positioned.length > 0 && positioned[positioned.length - 1].ch !== " ") {
        positioned.push({ ch: " ", x: span.x, gapBeforePt: 0 });
      }

      let pendingGapPt = interSpanGap;
      let consecutiveSpaces = 0;

      for (let i = 0; i < codepoints.length; i += 1) {
        const glyphX = span.x + charAdvance * i;
        const norm = normalizeSingleCodepoint(codepoints[i]);

        let emittedAlnum = false;
        for (const c of norm) {
          if (/[a-z0-9]/.test(c)) {
            emittedAlnum = true;
            const spaceGap =
              consecutiveSpaces >= 3 ? consecutiveSpaces * charAdvance : 0;
            positioned.push({
              ch: c,
              x: glyphX,
              gapBeforePt: Math.max(pendingGapPt, spaceGap),
            });
            pendingGapPt = 0;
            consecutiveSpaces = 0;
          }
        }

        if (!emittedAlnum) {
          if (/\s/.test(codepoints[i])) {
            consecutiveSpaces += 1;
          }
          if (
            positioned.length > 0 &&
            positioned[positioned.length - 1].ch !== " "
          ) {
            positioned.push({ ch: " ", x: glyphX, gapBeforePt: 0 });
          }
        }
      }

      prevSpanEndX = Math.max(prevSpanEndX ?? span.x, span.x + spanWidth);
    }

    // Trim trailing separator space
    while (
      positioned.length > 0 &&
      positioned[positioned.length - 1].ch === " "
    ) {
      positioned.pop();
    }
    if (positioned.length === 0) continue;

    const lineText = positioned.map((p) => p.ch).join("");
    let searchFrom = 0;

    while (searchFrom <= lineText.length - normTarget.length) {
      const idx = lineText.indexOf(normTarget, searchFrom);
      if (idx === -1) break;
      searchFrom = idx + 1;

      const endIdx = idx + normTarget.length - 1;
      const leftBoundary = idx === 0 || lineText[idx - 1] === " ";
      const rightBoundary =
        endIdx + 1 === lineText.length || lineText[endIdx + 1] === " ";
      if (!leftBoundary || !rightBoundary) continue;

      // Ensure the match didn't bridge across two separate columns on the same row.
      let bridgesColumns = false;
      for (let k = idx + 1; k <= endIdx; k += 1) {
        if (positioned[k].gapBeforePt > MAX_INTRA_NAME_GAP_PT) {
          bridgesColumns = true;
          break;
        }
      }
      if (bridgesColumns) continue;

      matches.push({
        x: Math.round(positioned[idx].x * 100) / 100,
        y: row.y,
      });
    }
  }

  if (matches.length === 0) return null;

  // Signature block sits near the bottom (lowest y on the page).
  matches.sort((a, b) => a.y - b.y);
  const lowest = matches[0];

  // If the same full name appears in two distinct columns in the same signature band,
  // treat it as ambiguous and fall back to manual placement.
  const ambiguousPeer = matches.find(
    (other) =>
      other !== lowest &&
      Math.abs(other.y - lowest.y) <= 24 &&
      Math.abs(other.x - lowest.x) > 40
  );
  if (ambiguousPeer) {
    return null;
  }

  return { x: lowest.x, y: lowest.y + 16 };
}

/**
 * Searches all pages (from the last page backward so signature blocks win over
 * earlier party introductions) for an unambiguous full-name match.
 */
export function findSignerAnchorInPages(
  pages: ReadonlyArray<{ page: number; spans: readonly PdfTextSpan[] }>,
  signerName: string
): SignerAnchorResult {
  const ordered = [...pages].sort((a, b) => b.page - a.page);
  const fallbackPage = ordered[0]?.page ?? 1;

  for (const entry of ordered) {
    const match = findSignerAnchorInTextSpans(entry.spans, signerName);
    if (match) {
      return { matched: true, page: entry.page, x: match.x, y: match.y };
    }
  }

  return { matched: false, page: fallbackPage, x: 56, y: 84 };
}

/**
 * Searches every page of an ALREADY-LOADED PDFDocumentProxy for a signer's full name
 * without duplicating PDF bytes or spawning a second PDF.js worker document.
 */
export async function findSignerAnchorInPdfDocument(
  doc: PDFDocumentProxy,
  signerName: string
): Promise<SignerAnchorResult> {
  const totalPages = doc.numPages;
  const pages: Array<{ page: number; spans: PdfTextSpan[] }> = [];
  for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const spans: PdfTextSpan[] = [];
    for (const raw of content.items) {
      if ("str" in raw && Array.isArray(raw.transform)) {
        spans.push({
          str: raw.str,
          x: Number(raw.transform[4]) || 0,
          y: Number(raw.transform[5]) || 0,
          width: typeof raw.width === "number" ? raw.width : 0,
        });
      }
    }
    pages.push({ page: pageNum, spans });
  }
  return findSignerAnchorInPages(pages, signerName);
}

/**
 * Convenience helper that loads authorized PDF bytes once, scans all pages, and destroys the document.
 */
export async function findSignerAnchorInPdf(
  bytes: Uint8Array,
  signerName: string
): Promise<SignerAnchorResult> {
  const doc = await loadPdfDocument(bytes);
  try {
    return await findSignerAnchorInPdfDocument(doc, signerName);
  } finally {
    await doc.loadingTask.destroy();
  }
}
