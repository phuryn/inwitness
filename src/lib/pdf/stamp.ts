import fontkit from "@pdf-lib/fontkit";
import { formatDateTime, t } from "@/i18n";
import { EVIDENCE_TIME_ZONE } from "@/lib/data/agreement-evidence";
import {
  PDFDocument,
  StandardFonts,
  clip,
  concatTransformationMatrix,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  type PDFFont,
} from "pdf-lib";
import type { AgreementField, FieldRectPdfPoints, SignatureStyle } from "@/lib/data";
import { DRAWN_FIELD_VALUE, type DrawnAdoption } from "@/lib/domain/drawn-signature";
import {
  FIELD_HORIZONTAL_PADDING_PT,
  MIN_PDF_TEXT_SIZE_PT,
  computeFieldTextFit,
  findUnsupportedPdfCharacters,
  getFieldInnerWidthPt,
  validatePrintableNameForPdf,
} from "./fit";
import {
  loadBrowserPdfStampFonts,
  type PdfFontLoader,
  type PdfStampFontBytes,
} from "./fonts";
import { formatStampedFieldText } from "./format";
import { layoutSignature, layoutSignatureProof, readSignatureFonts } from "./signature-layout";
import { PAPER_MUTED, planProofMarks, visualPage } from "./proof-marks";
import { strokeMarks } from "./drawn-mark";

export interface StampableSigner {
  id: string;
  adoptedStyle?: SignatureStyle;
  drawnAdoption?: DrawnAdoption;
  signedAt?: string;
}

export interface StampableAgreement {
  code: string;
  demo?: boolean;
  signers: readonly StampableSigner[];
  fields: readonly AgreementField[];
  senderValueRects?: readonly FieldRectPdfPoints[];
}

/**
 * Stamps filled field values directly from each field's bottom-left PDF-point
 * coordinates (FieldRectPdfPoints) using real embedded OFL fonts via @pdf-lib/fontkit,
 * clipping every field strictly to its stored rectangle and adding the Inwitness footer mark.
 *
 * `loadFonts` defaults to the browser's self-hosted `/fonts/*` loader and can be
 * swapped for `createNodePdfStampFontLoader()` on the server in Phase 1b.
 */
export async function stampAgreementPdf(
  sourceBytes: Uint8Array,
  agreement: StampableAgreement,
  loadFonts: PdfFontLoader = loadBrowserPdfStampFonts,
  measure?: (stage: string, start: number) => void,
): Promise<Uint8Array> {
  const pdfDoc = await drawAgreementPdf(sourceBytes, agreement, loadFonts, measure);
  const start = performance.now();
  const bytes = await pdfDoc.save();
  measure?.("serialize PDF", start);
  return bytes;
}

export async function drawAgreementPdf(
  sourceBytes: Uint8Array,
  agreement: StampableAgreement,
  loadFonts: PdfFontLoader,
  measure?: (stage: string, start: number) => void,
): Promise<PDFDocument> {
  let start = performance.now();
  const pdfDoc = await PDFDocument.load(sourceBytes);
  if (agreement.demo) pdfDoc.setTitle(t("demo.pdf.title"));
  measure?.("parse PDF", start);
  // Embedders need fresh glyph state for each PDF's Unicode map.
  pdfDoc.registerFontkit(fontkit);

  start = performance.now();
  const fontBytes = await loadFonts(agreement.signers.map(({ adoptedStyle }) => adoptedStyle));
  const sansFont = await pdfDoc.embedFont(fontBytes.sans, { subset: true });
  const demoNoticeFont = agreement.demo ? await pdfDoc.embedFont(StandardFonts.HelveticaBold) : null;
  const signatureFonts = readSignatureFonts(fontBytes);
  measure?.("prepare fonts", start);
  const embeddedFonts: Partial<Record<keyof PdfStampFontBytes, PDFFont>> = { sans: sansFont };

  start = performance.now();
  const pages = pdfDoc.getPages();
  const ink = rgb(0.118, 0.141, 0.173);
  const drawStrokeMark = strokeMarks(pdfDoc, ink);
  const muted = rgb(...PAPER_MUTED);
  const frames = pages.map((page) => {
    const view = visualPage(page);
    return { view, marks: [] as Parameters<typeof planProofMarks>[3], occupied: [] as Parameters<typeof planProofMarks>[4] };
  });
  for (const rect of agreement.senderValueRects ?? []) {
    const frame = frames[rect.page - 1];
    if (frame) frame.occupied.push(frame.view.visualBox(rect));
  }

  const signerMap = new Map(agreement.signers.map((s) => [s.id, s]));

  for (const field of agreement.fields) {
    const pageIndex = field.rect.page - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];
    const signer = signerMap.get(field.signerId);
    const displayText = formatStampedFieldText(field);
    if (!displayText) continue;
    const frame = frames[pageIndex];
    if (field.type !== "signature" && field.type !== "initials") frame.occupied.push(frame.view.visualBox(field.rect));

    // Clip every stamped field strictly to its PDF-point rectangle so no glyph can spill outside.
    page.pushOperators(
      pushGraphicsState(),
      rectangle(field.rect.x, field.rect.y, field.rect.width, field.rect.height),
      clip(),
      endPath()
    );

    try {
      if (field.type === "checkbox") {
        page.drawRectangle({
          x: field.rect.x + 0.5,
          y: field.rect.y + 0.5,
          width: Math.max(1, field.rect.width - 1),
          height: Math.max(1, field.rect.height - 1),
          borderColor: ink,
          borderWidth: 1,
        });
        page.drawText("X", {
          x: field.rect.x + field.rect.width * 0.3,
          y: field.rect.y + field.rect.height * 0.25,
          size: Math.min(14, field.rect.height * 0.65),
          font: sansFont,
          color: ink,
        });
        continue;
      }

      const innerWidth = getFieldInnerWidthPt(field.rect);

      if (field.type === "signature" || field.type === "initials") {
        const signedAt = signer?.signedAt ?? field.filledAt;
        const rect = frame.view.visualBox(field.rect);
        const auditMark = agreement.demo ? t("demo.pdf.signature") : t("pdf.auditMark", { code: agreement.code });
        const proofText = signedAt && !agreement.demo
          ? t("pdf.signedProofMark", { code: agreement.code, date: formatDateTime(signedAt, EVIDENCE_TIME_ZONE, false) })
          : auditMark;
        const { band, runs, box } = layoutSignatureProof(signatureFonts.sans, rect, proofText);
        frame.occupied.push({ ...rect, y: rect.y + band, height: rect.height - band });
        if (box) frame.occupied.push({ ...box, x: rect.x + box.x, y: rect.y + box.y });
        else frame.marks.push({ rect, text: proofText });

        // The clip is in the source page's coordinates. Paint the stamp upright in the visible frame.
        const origin = frame.view.drawPoint(0, 0);
        const right = frame.view.drawPoint(1, 0);
        const up = frame.view.drawPoint(0, 1);
        page.pushOperators(concatTransformationMatrix(
          right.x - origin.x, right.y - origin.y, up.x - origin.x, up.y - origin.y, origin.x, origin.y,
        ));
        if (field.value === DRAWN_FIELD_VALUE) {
          const mark = signer?.drawnAdoption?.[field.type];
          if (!mark) throw new Error("Missing committed drawing for the assigned field.");
          drawStrokeMark(page, mark.strokes, rect, band);
        } else {
          const printable = validatePrintableNameForPdf(displayText);
          if (!printable.ok) {
            throw new Error(
              printable.reason === "blank"
                ? "Cannot stamp a blank signature onto the PDF."
                : `Inwitness can't print some characters in this name yet (${printable.chars.join(" ")}).`
            );
          }

          const layout = layoutSignature(signatureFonts, rect, field.type,
            signer?.adoptedStyle ?? "script", displayText, band);
          for (const run of layout) {
            if (run.size <= 0) continue;
            // A subset of Allura still loses painted strokes in PDF.js.
            const font = embeddedFonts[run.face] ??= await pdfDoc.embedFont(fontBytes[run.face]!, { subset: run.face !== "script" });
            page.drawText(run.text, {
              x: rect.x + run.x, y: rect.y + run.baseline, size: run.size, font, color: ink,
            });
          }
        }
        for (const run of runs) {
          page.drawText(run.text, {
            x: rect.x + run.x, y: rect.y + run.baseline, size: run.size, font: sansFont, color: muted,
          });
        }
      } else {
        const unsupported = findUnsupportedPdfCharacters(displayText);
        if (unsupported.length > 0) {
          throw new Error(
            `Cannot stamp text with unsupported PDF characters (${unsupported.join(" ")}).`
          );
        }
        const fit = computeFieldTextFit(field, displayText);
        const naturalWidth = sansFont.widthOfTextAtSize(displayText, fit.fontSizePt);
        const size = naturalWidth > innerWidth
          ? Math.max(MIN_PDF_TEXT_SIZE_PT, fit.fontSizePt * innerWidth / naturalWidth)
          : fit.fontSizePt;
        const { capHeight, unitsPerEm } = signatureFonts.sans;
        page.drawText(displayText, {
          x: field.rect.x + FIELD_HORIZONTAL_PADDING_PT,
          y: field.rect.y + (field.rect.height - size * capHeight / unitsPerEm) / 2,
          size,
          font: sansFont,
          color: ink,
        });
      }
    } finally {
      page.pushOperators(popGraphicsState());
    }
  }

  for (const [index, page] of pages.entries()) {
    const { view, marks, occupied } = frames[index];
    const footer = agreement.demo ? t("demo.pdf.notice")
      : t("pdf.proofFooter", { code: agreement.code, page: index + 1, total: pages.length });
    if (demoNoticeFont) {
      page.drawText(footer, {
        ...view.drawPoint(56, view.height - 25), rotate: view.rotate, size: 12, font: demoNoticeFont, color: ink,
      });
    }
    for (const { text, box, size } of planProofMarks(view, sansFont, footer, marks, occupied)) {
      const descent = box.height - sansFont.heightAtSize(size, { descender: false });
      page.drawText(text, {
        ...view.drawPoint(box.x, box.y + descent), rotate: view.rotate, size, font: sansFont, color: muted,
      });
    }
  }

  measure?.("draw", start);
  return pdfDoc;
}
