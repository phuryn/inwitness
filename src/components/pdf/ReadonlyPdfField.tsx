import type { ReactNode } from "react";
import type { FieldRectPdfPoints, SignerColorSlot } from "@/lib/data/types";
import { pdfRectToViewportRect, type PdfPageSize } from "@/lib/pdf/geometry";

export function ReadonlyPdfField({ rect, pageSize, scale, colorSlot, children }: {
  rect: FieldRectPdfPoints;
  pageSize: PdfPageSize;
  scale: number;
  colorSlot: SignerColorSlot;
  children: ReactNode;
}) {
  return (
    <div className="hb-placed-field hb-placed-field-readonly" data-signer={colorSlot}
      style={pdfRectToViewportRect(rect, pageSize, scale)}>
      {children}
    </div>
  );
}
