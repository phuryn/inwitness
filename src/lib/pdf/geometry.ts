import type { FieldRectPdfPoints, FieldType } from "@/lib/data";

export interface PdfPageSize {
  /** Page width in PDF points (1 pt = 1/72 inch). */
  width: number;
  /** Page height in PDF points (1 pt = 1/72 inch). */
  height: number;
}

export interface ViewportRectPx {
  /** Distance from left edge of rendered page in CSS pixels. */
  left: number;
  /** Distance from top edge of rendered page in CSS pixels. */
  top: number;
  /** Width in CSS pixels. */
  width: number;
  /** Height in CSS pixels. */
  height: number;
}

/** Standard A4 page size in PDF points (210mm x 297mm). */
export const A4_PAGE_SIZE_PT: PdfPageSize = {
  width: 595.28,
  height: 841.89,
};

export const DEFAULT_FIELD_DIMENSIONS_PT: Record<
  FieldType,
  { width: number; height: number }
> = {
  signature: { width: 196, height: 44 },
  initials: { width: 76, height: 34 },
  full_name: { width: 180, height: 30 },
  email: { width: 196, height: 30 },
  company: { width: 180, height: 30 },
  job_title: { width: 170, height: 30 },
  date_signed: { width: 136, height: 30 },
  date: { width: 136, height: 30 },
  text: { width: 180, height: 30 },
  checkbox: { width: 26, height: 26 },
};

export const MIN_FIELD_DIMENSIONS_PT: Record<
  FieldType,
  { width: number; height: number }
> = {
  signature: { width: 96, height: 28 },
  initials: { width: 48, height: 24 },
  full_name: { width: 84, height: 22 },
  email: { width: 96, height: 22 },
  company: { width: 84, height: 22 },
  job_title: { width: 84, height: 22 },
  date_signed: { width: 76, height: 22 },
  date: { width: 76, height: 22 },
  text: { width: 76, height: 22 },
  checkbox: { width: 20, height: 20 },
};

function roundPt(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Clamps a field rectangle (bottom-left origin in PDF points) to stay inside page bounds.
 */
export function clampPdfRect(
  rect: FieldRectPdfPoints,
  pageSize: PdfPageSize,
  fieldType?: FieldType
): FieldRectPdfPoints {
  const minDim = fieldType
    ? MIN_FIELD_DIMENSIONS_PT[fieldType]
    : { width: 20, height: 20 };

  const width = Math.min(pageSize.width, roundPt(Math.max(minDim.width, rect.width)));
  const height = Math.min(pageSize.height, roundPt(Math.max(minDim.height, rect.height)));
  const x = Math.min(pageSize.width - width, roundPt(Math.max(0, rect.x)));
  const y = Math.min(pageSize.height - height, roundPt(Math.max(0, rect.y)));

  return {
    page: rect.page,
    x,
    y,
    width,
    height,
  };
}

/**
 * Converts a stored PDF-point rectangle (origin at bottom-left of page, y increasing upward)
 * into top-left CSS viewport pixel coordinates for rendering at a given scale.
 */
export function pdfRectToViewportRect(
  rect: FieldRectPdfPoints,
  pageSize: PdfPageSize,
  scale: number
): ViewportRectPx {
  return {
    left: rect.x * scale,
    top: (pageSize.height - rect.y - rect.height) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
}

/**
 * Converts top-left CSS viewport pixel coordinates at a given scale back into
 * bottom-left PDF-point coordinates, clamped to page bounds.
 */
export function viewportRectToPdfRect(
  page: number,
  viewportRect: ViewportRectPx,
  pageSize: PdfPageSize,
  scale: number,
  fieldType?: FieldType
): FieldRectPdfPoints {
  const safeScale = scale > 0 ? scale : 1;
  const widthPt = viewportRect.width / safeScale;
  const heightPt = viewportRect.height / safeScale;
  const xPt = viewportRect.left / safeScale;
  const yPt = pageSize.height - (viewportRect.top / safeScale) - heightPt;

  return clampPdfRect(
    {
      page,
      x: xPt,
      y: yPt,
      width: widthPt,
      height: heightPt,
    },
    pageSize,
    fieldType
  );
}
