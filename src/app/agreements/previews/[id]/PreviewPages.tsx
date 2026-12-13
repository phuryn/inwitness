"use client";

import { useState } from "react";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { Button } from "@/components/ui/Button";
import { t } from "@/i18n";

export function PreviewPages({ pdfUrl, pageCount }: { pdfUrl: string; pageCount: number }) {
  const [page, setPage] = useState(1);
  const pdf = useSharedPdfDocument(pdfUrl, async () => {
    const response = await fetch(pdfUrl, { cache: "no-store" });
    if (response.status === 410) throw new Error(t("mcpPreview.unavailable"));
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  });
  return (
    <div className="hb-stack-sm">
      {pageCount > 1 && (
        <div className="hb-pdf-toolbar">
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>{t("pdf.prevPage")}</Button>
          <span className="hb-meta" aria-live="polite">{t("pdf.pageOfTotal", { page, total: pageCount })}</span>
          <Button disabled={page === pageCount} onClick={() => setPage(page + 1)}>{t("pdf.nextPage")}</Button>
        </div>
      )}
      <div className="hb-pdf-stage">
        <div className="hb-pdf-page-box">
          <PdfPageCanvas pdfDoc={pdf.doc} docStatus={pdf.status} docError={pdf.error} pageNumber={page}
            fitWidth="fill" ariaLabel={t("pdf.pageAriaLabel", { page })} />
        </div>
      </div>
    </div>
  );
}
