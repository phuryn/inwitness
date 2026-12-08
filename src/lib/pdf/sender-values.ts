import { createHash } from "node:crypto";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument } from "pdf-lib";
import type { SenderValue } from "@/lib/domain/templates";
import { fieldsThatFitReplacement } from "@/lib/domain/agreement-closure";
import { FIELD_HORIZONTAL_PADDING_PT, MIN_PDF_TEXT_SIZE_PT, validateFieldTextForPdf } from "./fit";
import { createNodePdfStampFontLoader } from "./fonts-node";

const loadFonts = createNodePdfStampFontLoader();
type VariableFont = ReturnType<typeof fontkit.create> & {
  getVariation(axes: { wght: number }): ReturnType<typeof fontkit.create>;
};

export class SenderValueError extends Error {
  constructor(readonly fieldLabel: string) { super(fieldLabel); }
}

// The input has already been sanitized and normalized as part of document preparation.
export async function writeSenderValues(source: Uint8Array, values: readonly SenderValue[]) {
  const document = await PDFDocument.load(source, { updateMetadata: false });
  const pages = document.getPages();
  const fitting = new Set(fieldsThatFitReplacement(values, pages.map((page) => page.getSize())));
  // The bundled Source Sans defaults to ExtraLight. Agreement text needs the Regular instance.
  document.registerFontkit({
    create(bytes) {
      return (fontkit.create(bytes) as VariableFont).getVariation({ wght: 400 });
    },
  });
  const font = await document.embedFont((await loadFonts()).sans, { subset: true });
  for (const field of values) {
    const { rect, label, value } = field;
    if (!value || !fitting.has(field)) throw new SenderValueError(label);
    const fit = validateFieldTextForPdf({ type: "text", rect }, value);
    if (!fit.ok) throw new SenderValueError(label);
    const halfPadding = FIELD_HORIZONTAL_PADDING_PT;
    const width = font.widthOfTextAtSize(value, 1);
    const height = font.heightAtSize(1);
    const size = Math.min(fit.fontSizePt, (rect.width - 2 * halfPadding) / width, rect.height / height);
    if (size < MIN_PDF_TEXT_SIZE_PT) throw new SenderValueError(label);
    const baseline = (rect.height - height * size) / 2 + size * (height - font.heightAtSize(1, { descender: false }));
    pages[rect.page - 1].drawText(value, { x: rect.x + halfPadding, y: rect.y + baseline, font, size });
  }
  const bytes = await document.save();
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}
