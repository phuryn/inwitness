import fontkit, { type Font, type Glyph } from "@pdf-lib/fontkit";
import type { FieldRectPdfPoints, SignatureStyle } from "@/lib/data";
import { isHandwritingStyle } from "@/lib/domain/signature-styles";
import { signatureInkArea } from "@/lib/domain/drawn-signature";
import { FIELD_HORIZONTAL_PADDING_PT, signatureFieldBand } from "./fit";
import { ADDITIONAL_HANDWRITING_FONTS, handwritingFontFace, type PdfStampFontBytes } from "./fonts";

type Face = keyof PdfStampFontBytes;

const parsedFonts = new WeakMap<Uint8Array, Font>();

export function readOutlineFont(bytes: Uint8Array | undefined) {
  if (!bytes) throw new Error("Missing signature font.");
  let font = parsedFonts.get(bytes);
  if (!font) {
    font = fontkit.create(bytes);
    parsedFonts.set(bytes, font);
  }
  return font;
}

export function readSignatureFonts(bytes: Partial<PdfStampFontBytes>) {
  const extra: Partial<Record<keyof typeof ADDITIONAL_HANDWRITING_FONTS, Font>> = {};
  for (const face of Object.keys(ADDITIONAL_HANDWRITING_FONTS) as (keyof typeof ADDITIONAL_HANDWRITING_FONTS)[]) {
    if (bytes[face]) extra[face] = readOutlineFont(bytes[face]);
  }
  return {
    ...extra,
    get script() { return readOutlineFont(bytes.script); },
    get serifItalic() { return readOutlineFont(bytes.serifItalic); },
    get sans() { return readOutlineFont(bytes.sans); },
  };
}

export function signatureFontOrder(style: SignatureStyle): readonly Face[] {
  if (isHandwritingStyle(style)) return [handwritingFontFace(style)];
  if (style === "script") return ["script", "serifItalic", "sans"];
  if (style === "serif") return ["serifItalic", "sans"];
  return ["sans"];
}

export function fontRuns<Face>(
  text: string, order: readonly Face[], hasGlyph: (face: Face, codePoint: number) => boolean,
  missingGlyph: () => { face: Face; text: string },
) {
  const runs: { face: Face; text: string }[] = [];
  for (const char of text) {
    const face = order.find((candidate) => hasGlyph(candidate, char.codePointAt(0)!));
    const run = face === undefined ? missingGlyph() : { face, text: char };
    const last = runs.at(-1);
    if (last?.face === run.face) last.text += run.text;
    else runs.push(run);
  }
  return runs;
}

function measure(font: Font, text: string) {
  const { glyphs } = font.layout(text);
  // The font's line metrics include room for glyphs absent from this run.
  // Use its actual ink ascenders and descenders to fill the available space.
  let ascent = 0;
  let descent = 0;
  let width = 0;
  let left = Infinity;
  let right = -Infinity;
  for (const glyph of glyphs) {
    if (Number.isFinite(glyph.bbox.maxY)) ascent = Math.max(ascent, glyph.bbox.maxY);
    if (Number.isFinite(glyph.bbox.minY)) descent = Math.max(descent, -glyph.bbox.minY);
    if (Number.isFinite(glyph.bbox.minX)) left = Math.min(left, width + glyph.bbox.minX);
    if (Number.isFinite(glyph.bbox.maxX)) right = Math.max(right, width + glyph.bbox.maxX);
    width += glyph.advanceWidth;
  }
  return { glyphs, ascent: (ascent || font.ascent) / font.unitsPerEm, descent: descent / font.unitsPerEm,
    width: width / font.unitsPerEm, left: Number.isFinite(left) ? left / font.unitsPerEm : 0,
    right: Number.isFinite(right) ? right / font.unitsPerEm : 0 };
}

interface SignatureRun {
  face: Face;
  text: string;
  size: number;
  x: number;
  baseline: number;
  unitsPerEm: number;
  glyphs: Glyph[];
}

export const MIN_SIGNATURE_PROOF_SIZE_PT = 6.5;
const PREFERRED_SIGNATURE_PROOF_SIZE_PT = 7.5;
const PROOF_INSET_PT = 1;
const PROOF_LINE_GAP_PT = 0.65;

/** Place the proof inside the field, growing the band only when the text needs more room. */
export function layoutSignatureProof(
  font: Font,
  rect: Pick<FieldRectPdfPoints, "width" | "height">,
  text: string,
) {
  const band = signatureFieldBand(rect.height);
  const padding = Math.min(FIELD_HORIZONTAL_PADDING_PT, rect.width / 4);
  const width = rect.width - 2 * padding;
  const maxBand = Math.max(band, rect.height * 0.6);
  const single = measure(font, text);
  const span = (line: ReturnType<typeof measure>) => line.right - line.left;
  const size = Math.min(PREFERRED_SIGNATURE_PROOF_SIZE_PT, width / span(single),
    (maxBand - 2 * PROOF_INSET_PT) / (single.ascent + single.descent));

  function place(lines: { text: string; metrics: ReturnType<typeof measure> }[], size: number) {
    const height = lines.reduce((sum, { metrics }) =>
      sum + (metrics.ascent + metrics.descent) * size + PROOF_LINE_GAP_PT, 2 * PROOF_INSET_PT - PROOF_LINE_GAP_PT);
    const fittedBand = Math.max(band, height);
    let top = fittedBand - PROOF_INSET_PT;
    const runs: SignatureRun[] = lines.map(({ text, metrics }) => {
      const baseline = top - metrics.ascent * size;
      top = baseline - metrics.descent * size - PROOF_LINE_GAP_PT;
      return { face: "sans", text, size, x: padding - metrics.left * size, baseline,
        unitsPerEm: font.unitsPerEm, glyphs: metrics.glyphs };
    });
    const box = { x: padding, y: fittedBand - height + PROOF_INSET_PT,
      width: Math.max(...lines.map(({ metrics }) => span(metrics) * size)), height: height - 2 * PROOF_INSET_PT };
    return { band: fittedBand, runs, box };
  }

  if (size >= MIN_SIGNATURE_PROOF_SIZE_PT) return place([{ text, metrics: single }], size);

  // Keep the reference and date on their own lines when they cannot share a line.
  const clauses = text.split(/(?<= ·) /u);
  const tokens = clauses.flatMap((clause) =>
    span(measure(font, clause)) * MIN_SIGNATURE_PROOF_SIZE_PT <= width ? [clause] : clause.split(/ (?!·)/u));
  const lines = [];
  let line = "";
  for (const token of tokens) {
    const candidate = line ? `${line} ${token}` : token;
    if (line && span(measure(font, candidate)) * MIN_SIGNATURE_PROOF_SIZE_PT > width) {
      lines.push({ text: line, metrics: measure(font, line) });
      line = token;
    } else {
      line = candidate;
    }
  }
  lines.push({ text: line, metrics: measure(font, line) });
  const wrapped = place(lines, MIN_SIGNATURE_PROOF_SIZE_PT);
  if (wrapped.band > maxBand || wrapped.box.width > width) return { band, runs: [], box: undefined };
  return wrapped;
}

/** Place the same font runs in the PDF and its browser overlay, in PDF points. */
export function layoutSignature(
  fonts: ReturnType<typeof readSignatureFonts>,
  rect: Pick<FieldRectPdfPoints, "width" | "height">,
  type: "signature" | "initials",
  style: SignatureStyle,
  text: string,
  band = 0,
) {
  const order = signatureFontOrder(style);
  const primary = order[0];
  const textRuns = fontRuns(text, order, (face, codePoint) => fonts[face]?.hasGlyphForCodePoint(codePoint) ?? false, () => {
    throw new Error("Cannot stamp an unsupported signature glyph.");
  });

  const area = signatureInkArea(rect.width, rect.height, band);

  const runs = textRuns.map((run) => {
    const font = fonts[run.face]!;
    return { ...run, ...measure(font, run.text), unitsPerEm: font.unitsPerEm,
      scale: style === "script" && run.face !== primary ? 0.68 : 1 };
  });
  const ascent = Math.max(0, ...runs.map((run) => run.ascent * run.scale));
  const descent = Math.max(0, ...runs.map((run) => run.descent * run.scale));
  let advance = 0;
  let left = Infinity;
  let right = -Infinity;
  for (const run of runs) {
    left = Math.min(left, advance + run.left * run.scale);
    right = Math.max(right, advance + run.right * run.scale);
    advance += run.width * run.scale;
  }
  const scriptSize = style === "script" || isHandwritingStyle(style);
  const preferred = type === "signature" ? (scriptSize ? 30 : 19) : (scriptSize ? 22 : 16);
  const size = Math.min(preferred, area.height / (ascent + descent), area.width / (right - left));
  const baseline = rect.height - area.centerY - size * (ascent - descent) / 2;
  let x = area.centerX - size * (right + left) / 2;
  const signature: SignatureRun[] = runs.map((run) => {
    const runSize = size * run.scale;
    const positioned = { face: run.face, text: run.text, glyphs: run.glyphs,
      size: runSize, baseline, x, unitsPerEm: run.unitsPerEm };
    x += run.width * runSize;
    return positioned;
  });
  return signature;
}
