import "server-only";

import { PDFArray, PDFDict, type PDFDocument, PDFHexString, PDFName, PDFNumber, type PDFPage, PDFRef, PDFString } from "pdf-lib";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import type { FieldRectPdfPoints } from "@/lib/data/types";
import { loadPdfWithinPageLimit, MAX_PDF_PAGES, PdfPageLimitError } from "@/lib/pdf/freeze";
import { MIN_FIELD_DIMENSIONS_PT } from "@/lib/pdf/geometry";
import { error, type ExpectedField, type Issue } from "./model";
import { withPdfJsDocument } from "./pdfjs";
import { FIELD_ANCHOR_PREFIX, FIELD_LABEL_FONT_PX } from "./print";

type RenderedField = ExpectedField & { rect: FieldRectPdfPoints };
type PageSize = { width: number; height: number };
export type AgreementRenderResult =
  | { ok: true; pdf: Uint8Array; pages: PageSize[]; fields: RenderedField[]; issues: Issue[] }
  | { ok: false; issues: Issue[] };

const CSS_TO_PT = 0.75;
const SIZE_TOLERANCE_PT = 0.5;
const annotsKey = PDFName.of("Annots");

function isLink(object: unknown): object is PDFDict {
  return object instanceof PDFDict && object.lookup(PDFName.of("Subtype")) === PDFName.of("Link");
}

function fieldId(link: PDFDict) {
  const action = link.lookup(PDFName.of("A"));
  const uri = action instanceof PDFDict && action.lookup(PDFName.of("URI"));
  if (!(uri instanceof PDFString || uri instanceof PDFHexString)) return;
  const address = uri.decodeText();
  if (address.startsWith(FIELD_ANCHOR_PREFIX)) return address.slice(FIELD_ANCHOR_PREFIX.length);
}

function fieldRect(link: PDFDict, page: number): FieldRectPdfPoints | null {
  const box = link.lookup(PDFName.of("Rect"));
  if (!(box instanceof PDFArray) || box.size() !== 4) return null;
  const coords = box.asArray().map((entry) => link.context.lookup(entry));
  if (!coords.every((entry): entry is PDFNumber => entry instanceof PDFNumber && Number.isFinite(entry.asNumber()))) return null;
  const [x, y, right, top] = coords.map((entry) => entry.asNumber());
  return { page, x, y, width: right - x, height: top - y };
}

function pageSize(page: PDFPage): PageSize {
  // Keep Chromium's exact MediaBox (approximately 594.96 × 841.92 pt on A4).
  const { x, y, width, height } = page.getMediaBox();
  const crop = page.getCropBox();
  const userUnit = page.node.lookup(PDFName.of("UserUnit"));
  if (x !== 0 || y !== 0 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      crop.x !== x || crop.y !== y || crop.width !== width || crop.height !== height || page.getRotation().angle !== 0 ||
      (userUnit !== undefined && (!(userUnit instanceof PDFNumber) || userUnit.asNumber() !== 1))) {
    throw new Error("Unexpected Chromium page geometry.");
  }
  return { width, height };
}

function validateFields(pdf: PDFDocument, pages: PageSize[], expected: readonly ExpectedField[], issues: Issue[]) {
  const annotations = new Map(expected.map(({ id }) => [id, [] as (FieldRectPdfPoints | null)[]]));
  pdf.getPages().forEach((page, index) => {
    for (const entry of page.node.Annots()?.asArray() ?? []) {
      const link = pdf.context.lookup(entry);
      if (!isLink(link)) continue;
      const id = fieldId(link);
      const matches = id === undefined ? undefined : annotations.get(id);
      if (matches) matches.push(fieldRect(link, index + 1));
      else issues.push(error("UNEXPECTED_FIELD", id
        ? `The PDF contains an unexpected field anchor ${JSON.stringify(id)}. Check the field tags and render again.`
        : "The PDF contains an unexpected link. Check the agreement source and render again."));
    }
  });

  const fields: RenderedField[] = [];
  for (const field of expected) {
    const { id, type, cssWidth, cssHeight } = field;
    const matches = annotations.get(id)!;
    if (!matches.length) {
      issues.push(error("FIELD_MISSING", `Field "${id}" is missing from the PDF. Move it into a visible, wider part of the page.`));
      continue;
    }
    if (matches.length > 1) {
      issues.push(error("FIELD_SPLIT_ACROSS_PAGE", `Field "${id}" appears in more than one PDF rectangle. Use :::keep-together, a shorter table, or [[page-break]] before the field.`));
      continue;
    }
    const [rect] = matches;
    if (!rect || !inPage(rect, pages[rect.page - 1])) {
      issues.push(error("FIELD_OUT_OF_BOUNDS", `Field "${id}" has an invalid rectangle or falls outside its page. Move it inside the page margins.`));
      continue;
    }
    if (Math.abs(rect.width - cssWidth * CSS_TO_PT) > SIZE_TOLERANCE_PT ||
        Math.abs(rect.height - cssHeight * CSS_TO_PT) > SIZE_TOLERANCE_PT) {
      issues.push(error("FIELD_CLIPPED", `Field "${id}" was clipped or squeezed. Use a smaller size or a wider column, or move it away from the page break.`));
    }
    const minimum = MIN_FIELD_DIMENSIONS_PT[type];
    if (rect.width < minimum.width || rect.height < minimum.height) {
      issues.push(error("FIELD_TOO_SMALL", `Field "${id}" needs at least ${minimum.width} × ${minimum.height} PDF points. Give it more room on the page.`));
    }
    for (const other of fields) {
      if (overlaps(rect, other.rect)) {
        issues.push(error("FIELD_OVERLAP", `Fields "${other.id}" and "${id}" overlap on page ${rect.page}. Separate the fields or reduce their sizes.`));
      }
    }
    fields.push({ ...field, rect });
  }
  return fields;
}

function inPage({ x, y, width, height }: FieldRectPdfPoints, page: PageSize) {
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= page.width && y + height <= page.height;
}

function overlaps(a: FieldRectPdfPoints, b: FieldRectPdfPoints) {
  return a.page === b.page && a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height;
}

function stripLinks(pdf: PDFDocument) {
  const removedArrays = new Set<PDFRef>();
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let index = annots.size() - 1; index >= 0; index--) {
      if (isLink(pdf.context.lookup(annots.get(index)))) annots.remove(index);
    }
    if (!annots.size()) {
      const reference = page.node.get(annotsKey);
      page.node.delete(annotsKey);
      if (reference instanceof PDFRef) removedArrays.add(reference);
    }
  }
  // Keep shared annotation objects available until all page references have been removed.
  for (const [reference, object] of pdf.context.enumerateIndirectObjects()) {
    if (removedArrays.has(reference) || isLink(object)) pdf.context.delete(reference);
  }
}

async function warnIfSignatureAlone(bytes: Uint8Array, pages: PageSize[], fields: RenderedField[], issues: Issue[]) {
  if (pages.length < 2) return;
  const lastFields = fields.filter(({ rect }) => rect.page === pages.length);
  const [field] = lastFields;
  if (lastFields.length !== 1 || field.type !== "signature" || !field.required) return;
  const top = field.rect.y + field.rect.height;
  if (top < pages[pages.length - 1].height * 0.75) return;

  const hasBodyAbove = await withPdfJsDocument(bytes, async (pdf) => {
    const { items } = await (await pdf.getPage(field.rect.page)).getTextContent();
    return items.some((item) => {
      if (!("str" in item) || !item.str.trim()) return false;
      const [, , c, d, x, y] = item.transform;
      // The dedicated label size identifies the signature label, including wrapped labels.
      const isFieldLabel = Math.abs(Math.hypot(c, d) - FIELD_LABEL_FONT_PX * CSS_TO_PT) < 0.1 &&
        x >= field.rect.x - 0.5 && x < field.rect.x + field.rect.width;
      return y > top && !isFieldLabel;
    });
  });
  if (!hasBodyAbove) {
    issues.push({
      code: "SIGNATURE_ALONE_ON_LAST_PAGE",
      severity: "warning",
      message: `Required signature "${field.id}" is alone at the top of the last page. Keep it with related agreement text to discourage replacing earlier pages.`,
    });
  }
}

export function pdfSizeIssue() {
  return error("PDF_TOO_LARGE", `Shorten the agreement so its PDF fits within ${MAX_UPLOAD_BYTES / 1_000_000} MB.`);
}

export async function checkRenderedPdf(bytes: Uint8Array, expected: readonly ExpectedField[]): Promise<AgreementRenderResult> {
  const issues: Issue[] = [];
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return { ok: false, issues: [pdfSizeIssue()] };
  try {
    const pdf = await loadPdfWithinPageLimit(bytes, false);
    const pages = pdf.getPages().map(pageSize);
    if (!pages.length || pdf.catalog.has(PDFName.of("StructTreeRoot"))) throw new Error("Unexpected Chromium PDF.");
    const fields = validateFields(pdf, pages, expected, issues);
    if (issues.length) return { ok: false, issues };

    stripLinks(pdf);
    const stripped = await pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
    if (stripped.byteLength > MAX_UPLOAD_BYTES) return { ok: false, issues: [pdfSizeIssue()] };
    const reopened = await loadPdfWithinPageLimit(stripped, false);
    if (reopened.getPageCount() !== pages.length ||
        reopened.getPages().some((page) => page.node.has(annotsKey)) ||
        reopened.context.enumerateIndirectObjects().some(([, object]) => isLink(object))) {
      throw new Error("Chromium PDF still contains annotations or its page count changed.");
    }

    await warnIfSignatureAlone(stripped, pages, fields, issues);
    return { ok: true, pdf: stripped, pages, fields, issues };
  } catch (cause) {
    if (cause instanceof PdfPageLimitError) {
      return { ok: false, issues: [error("PDF_PAGE_LIMIT", `Shorten the PDF to at most ${MAX_PDF_PAGES} pages.`)] };
    }
    return { ok: false, issues: [error("PDF_INVALID", "The renderer did not produce a usable PDF. Try again or contact support if it keeps failing.")] };
  }
}
