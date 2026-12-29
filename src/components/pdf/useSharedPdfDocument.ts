"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { loadPdfDocument, preparePdfViewer } from "@/lib/pdf/viewer";
import type { PdfLoadStatus } from "./PdfPageCanvas";

export interface SharedPdfDocumentState {
  doc: PDFDocumentProxy | null;
  bytes: Uint8Array | null;
  status: PdfLoadStatus;
  pageCount: number;
  error: string | null;
}

interface InternalDocState extends SharedPdfDocumentState {
  key: string | null;
}

/**
 * Loads PDF bytes ONCE through the authorized repository seam and opens a SINGLE
 * PDFDocumentProxy shared across every rendered page canvas in the current view.
 * Prevents per-page byte duplication on long contracts and destroys the PDF.js
 * document cleanly on unmount or document change.
 */
export function useSharedPdfDocument(
  documentKey: string | null,
  loadBytes: () => Promise<Uint8Array | null>
): SharedPdfDocumentState {
  const loadBytesRef = useRef(loadBytes);
  useEffect(() => {
    loadBytesRef.current = loadBytes;
  }, [loadBytes]);

  const [state, setState] = useState<InternalDocState>({
    key: null,
    doc: null,
    bytes: null,
    status: "loading",
    pageCount: 0,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;

    if (!documentKey) return;
    let activeDoc: PDFDocumentProxy | undefined;

    async function load() {
      try {
        const [bytes, viewer] = await Promise.all([loadBytesRef.current(), preparePdfViewer()]);
        if (cancelled) return;
        if (!bytes || bytes.byteLength === 0) {
          console.warn("[inwitness:pdf] load", bytes ? "Error: PDF response was empty" : "Error: PDF bytes were unavailable");
          setState({
            key: documentKey,
            doc: null,
            bytes: null,
            status: "error",
            pageCount: 0,
            error: t("pdf.loadError"),
          });
          return;
        }

        const doc = await loadPdfDocument(bytes, viewer);
        if (cancelled) {
          await doc.loadingTask.destroy();
          return;
        }

        activeDoc = doc;
        setState({
          key: documentKey,
          doc,
          bytes,
          status: "ready",
          pageCount: doc.numPages,
          error: null,
        });
      } catch (err) {
        if (cancelled) return;
        console.warn("[inwitness:pdf] load", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
        setState({
          key: documentKey,
          doc: null,
          bytes: null,
          status: "error",
          pageCount: 0,
          error: err instanceof Error ? err.message : t("pdf.loadError"),
        });
      }
    }

    void load();

    return () => {
      cancelled = true;
      void activeDoc?.loadingTask.destroy();
    };
  }, [documentKey]);

  if (!documentKey || state.key !== documentKey) {
    return {
      doc: null,
      bytes: null,
      status: "loading",
      pageCount: 0,
      error: null,
    };
  }

  return {
    doc: state.doc,
    bytes: state.bytes,
    status: state.status,
    pageCount: state.pageCount,
    error: state.error,
  };
}
