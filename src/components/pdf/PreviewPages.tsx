"use client";

import { useState, type CSSProperties } from "react";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { ReadonlyPdfField } from "@/components/pdf/ReadonlyPdfField";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { Button } from "@/components/ui/Button";
import { t } from "@/i18n";
import { templateSignerSlot } from "@/lib/domain/templates";
import type { RenderedPageMetrics } from "@/lib/pdf/viewer";
import type { McpDocumentRenderRow } from "@/lib/supabase/types";

export function PreviewPages({ pdfUrl, pageCount, roles, fields, loadError }: Pick<McpDocumentRenderRow, "roles" | "fields"> & {
  pdfUrl: string;
  pageCount: number;
  loadError?: string;
}) {
  const [page, setPage] = useState(1);
  const [metrics, setMetrics] = useState<RenderedPageMetrics | null>(null);
  const renderedPage = metrics?.pageNumber === page ? metrics : null;
  const signers = new Map(roles.filter(({ kind }) => kind === "signer").map(({ id, label }, index) => [
    id, { label, colorSlot: templateSignerSlot(index) },
  ]));
  const pdf = useSharedPdfDocument(pdfUrl, async () => {
    const response = await fetch(pdfUrl, { cache: "no-store" });
    if (!response.ok && loadError) throw new Error(loadError);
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
        <div className="hb-pdf-page-box" style={renderedPage ? { "--hb-pdf-scale": renderedPage.scale } as CSSProperties : undefined}>
          <PdfPageCanvas pdfDoc={pdf.doc} docStatus={pdf.status} docError={pdf.error} pageNumber={page}
            fitWidth="fill" ariaLabel={t("pdf.pageAriaLabel", { page })} onPageChange={state => setMetrics(state.metrics)} />
          {renderedPage && (
            <div className="hb-pdf-overlay hb-pdf-overlay-readonly" aria-hidden="true">
              {fields.filter(({ rect }) => rect.page === page).map(({ id, rect, signerId }) => {
                const signer = signers.get(signerId);
                if (!signer) return null;
                return (
                  <ReadonlyPdfField key={id} rect={rect} scale={renderedPage.scale} colorSlot={signer.colorSlot}
                    pageSize={{ width: renderedPage.widthPt, height: renderedPage.heightPt }}>
                    {signer.label}
                  </ReadonlyPdfField>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
