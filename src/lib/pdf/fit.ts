import type { AgreementField } from "@/lib/data";
import { formatDateFieldValue } from "./format";

export const FIELD_HORIZONTAL_PADDING_PT = 4;
export const MIN_PDF_TEXT_SIZE_PT = 8;

/**
 * Advance widths (in 1/1000 em) for printable ASCII codepoints 32..126 measured
 * directly from src/fonts/SourceSans3[wght].ttf (unitsPerEm = 1000).
 * Keeps preview sizing, field dialog validation, repository checks, and PDF stamping
 * locked to the exact same fitting rule.
 */
const SOURCE_SANS_3_ASCII_WIDTHS: readonly number[] = [
  200, 248, 336, 472, 472, 798, 562, 208, 270, 270, 386, 472, 208, 294, 208,
  360, 472, 472, 472, 472, 472, 472, 472, 472, 472, 472, 208, 208, 472, 472,
  472, 394, 802, 520, 574, 562, 600, 510, 470, 600, 634, 232, 456, 550, 460,
  698, 632, 648, 542, 648, 534, 516, 520, 630, 482, 764, 470, 436, 538, 270,
  360, 270, 472, 500, 532, 486, 538, 446, 540, 478, 252, 480, 522, 222, 222,
  452, 230, 806, 526, 532, 540, 540, 306, 400, 302, 524, 422, 672, 392, 424,
  396, 270, 220, 270, 472,
];

/**
 * Exact inclusive Unicode codepoint ranges present in src/fonts/SourceSans3[wght].ttf
 * (1,615 glyphs across 258 ranges). Pinned against the bundled TTF in tests/pdf-geometry.test.ts.
 */
export const SOURCE_SANS_3_CODEPOINT_RANGES: ReadonlyArray<
  readonly [number, number]
> = [
  [32, 126],
  [160, 385],
  [390, 390],
  [394, 394],
  [397, 400],
  [402, 404],
  [406, 407],
  [410, 411],
  [414, 414],
  [416, 417],
  [431, 433],
  [439, 439],
  [447, 451],
  [461, 477],
  [482, 487],
  [490, 491],
  [494, 496],
  [500, 501],
  [503, 513],
  [516, 517],
  [520, 521],
  [524, 525],
  [536, 544],
  [546, 547],
  [550, 551],
  [567, 567],
  [570, 574],
  [577, 581],
  [584, 585],
  [592, 635],
  [637, 645],
  [647, 658],
  [660, 661],
  [664, 665],
  [667, 671],
  [673, 680],
  [688, 692],
  [695, 697],
  [699, 705],
  [710, 716],
  [720, 734],
  [736, 740],
  [749, 749],
  [768, 781],
  [783, 787],
  [789, 789],
  [792, 800],
  [803, 810],
  [812, 812],
  [814, 818],
  [820, 820],
  [823, 829],
  [832, 832],
  [834, 837],
  [847, 847],
  [855, 856],
  [860, 860],
  [862, 863],
  [865, 865],
  [884, 885],
  [890, 890],
  [894, 894],
  [900, 906],
  [908, 908],
  [910, 929],
  [931, 977],
  [981, 981],
  [983, 983],
  [985, 985],
  [987, 987],
  [989, 989],
  [993, 993],
  [1012, 1012],
  [1015, 1016],
  [1024, 1119],
  [1122, 1123],
  [1138, 1141],
  [1168, 1171],
  [1174, 1179],
  [1184, 1187],
  [1194, 1195],
  [1198, 1203],
  [1206, 1207],
  [1210, 1211],
  [1216, 1220],
  [1223, 1224],
  [1231, 1233],
  [1236, 1241],
  [1250, 1251],
  [1254, 1257],
  [1262, 1263],
  [1266, 1267],
  [1270, 1271],
  [7461, 7461],
  [7468, 7468],
  [7470, 7470],
  [7472, 7473],
  [7475, 7482],
  [7484, 7484],
  [7486, 7491],
  [7495, 7499],
  [7501, 7501],
  [7503, 7506],
  [7510, 7512],
  [7515, 7515],
  [7535, 7536],
  [7545, 7545],
  [7547, 7547],
  [7551, 7551],
  [7580, 7580],
  [7584, 7584],
  [7596, 7596],
  [7598, 7598],
  [7600, 7600],
  [7611, 7611],
  [7615, 7615],
  [7629, 7629],
  [7682, 7683],
  [7686, 7687],
  [7690, 7697],
  [7702, 7703],
  [7710, 7723],
  [7730, 7739],
  [7742, 7753],
  [7762, 7763],
  [7766, 7779],
  [7782, 7783],
  [7786, 7791],
  [7794, 7795],
  [7806, 7813],
  [7822, 7831],
  [7838, 7929],
  [7936, 7957],
  [7960, 7965],
  [7968, 8005],
  [8008, 8013],
  [8016, 8023],
  [8025, 8025],
  [8027, 8027],
  [8029, 8029],
  [8031, 8061],
  [8064, 8116],
  [8118, 8132],
  [8134, 8147],
  [8150, 8155],
  [8157, 8175],
  [8178, 8180],
  [8182, 8190],
  [8199, 8199],
  [8201, 8203],
  [8208, 8222],
  [8224, 8227],
  [8230, 8230],
  [8239, 8243],
  [8245, 8245],
  [8249, 8250],
  [8252, 8255],
  [8260, 8260],
  [8263, 8266],
  [8304, 8305],
  [8308, 8334],
  [8353, 8353],
  [8355, 8356],
  [8358, 8359],
  [8361, 8361],
  [8363, 8364],
  [8366, 8366],
  [8369, 8370],
  [8372, 8373],
  [8376, 8378],
  [8381, 8381],
  [8453, 8453],
  [8467, 8467],
  [8470, 8471],
  [8478, 8478],
  [8480, 8480],
  [8482, 8482],
  [8486, 8486],
  [8494, 8494],
  [8528, 8542],
  [8585, 8585],
  [8592, 8601],
  [8616, 8616],
  [8656, 8659],
  [8679, 8679],
  [8704, 8704],
  [8706, 8707],
  [8710, 8710],
  [8719, 8719],
  [8721, 8722],
  [8725, 8725],
  [8729, 8730],
  [8734, 8735],
  [8745, 8745],
  [8747, 8747],
  [8758, 8759],
  [8776, 8776],
  [8800, 8801],
  [8804, 8805],
  [8962, 8963],
  [8976, 8976],
  [8984, 8984],
  [8988, 8993],
  [8997, 8998],
  [9003, 9003],
  [9632, 9633],
  [9642, 9644],
  [9650, 9658],
  [9660, 9668],
  [9670, 9670],
  [9673, 9676],
  [9679, 9679],
  [9688, 9689],
  [9702, 9702],
  [9744, 9745],
  [9749, 9749],
  [9786, 9788],
  [9791, 9794],
  [9824, 9824],
  [9827, 9827],
  [9829, 9830],
  [9834, 9835],
  [10003, 10004],
  [10007, 10008],
  [10066, 10066],
  [10075, 10080],
  [10084, 10084],
  [10214, 10217],
  [11360, 11362],
  [11365, 11366],
  [11377, 11377],
  [11389, 11389],
  [11800, 11800],
  [11810, 11813],
  [11834, 11835],
  [11858, 11858],
  [42780, 42780],
  [42786, 42789],
  [42830, 42831],
  [42842, 42843],
  [42852, 42853],
  [42873, 42887],
  [42889, 42889],
  [42925, 42926],
  [42931, 42931],
  [42933, 42933],
  [42994, 42996],
  [43859, 43859],
  [43878, 43879],
  [64256, 64260],
  [65279, 65279],
  [127245, 127247],
  [127279, 127279],
  [127338, 127343],
  [128169, 128169],
  [128274, 128274],
  [128840, 128840],
  [129302, 129302],
];

export function isCodepointSupportedByPdfFonts(codePoint: number): boolean {
  let low = 0;
  let high = SOURCE_SANS_3_CODEPOINT_RANGES.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [start, end] = SOURCE_SANS_3_CODEPOINT_RANGES[mid];
    if (codePoint < start) {
      high = mid - 1;
    } else if (codePoint > end) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

/**
 * Returns unique characters in `text` that our bundled PDF stamping fonts cannot draw.
 */
export function findUnsupportedPdfCharacters(text: string): string[] {
  const unsupported: string[] = [];
  const seen = new Set<string>();
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (!isCodepointSupportedByPdfFonts(cp) && !seen.has(ch)) {
      seen.add(ch);
      unsupported.push(ch);
    }
  }
  return unsupported;
}

export type PrintableNameCheck =
  | { ok: true; value: string }
  | { ok: false; reason: "blank" }
  | { ok: false; reason: "unsupported_chars"; chars: string[] };

/**
 * Single shared font-coverage check used by the people step, the adopt sheet,
 * repository send/adopt/finish guards, and the PDF stamper so an unprintable or
 * blank signer name can never produce an empty signature in the final PDF.
 */
export function validatePrintableNameForPdf(name: string): PrintableNameCheck {
  const trimmed = name.trim();
  if (!trimmed) {
    return { ok: false, reason: "blank" };
  }
  const unsupported = findUnsupportedPdfCharacters(trimmed);
  if (unsupported.length > 0) {
    return { ok: false, reason: "unsupported_chars", chars: unsupported };
  }
  return { ok: true, value: trimmed };
}

export function measureSourceSans3WidthPt(text: string, sizePt: number): number {
  let total = 0;
  for (const ch of text) {
    let cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp > 126) {
      const base = ch
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/ł/g, "l")
        .replace(/Ł/g, "L");
      const baseCp = base.codePointAt(0);
      if (baseCp !== undefined && baseCp >= 32 && baseCp <= 126) {
        cp = baseCp;
      }
    }
    const advance =
      cp >= 32 && cp <= 126 ? SOURCE_SANS_3_ASCII_WIDTHS[cp - 32] : 560;
    total += (advance / 1000) * sizePt;
  }
  return total;
}

export function getFieldInnerWidthPt(
  rect: Pick<AgreementField["rect"], "width">
): number {
  return Math.max(16, rect.width - FIELD_HORIZONTAL_PADDING_PT * 2);
}

export function getTextFieldBaseSizePt(
  rect: Pick<AgreementField["rect"], "height">
): number {
  return Math.min(11, Math.max(8.5, rect.height * 0.42));
}

export interface FieldTextFitResult {
  fontSizePt: number;
  fits: boolean;
  measuredWidthPt: number;
  innerWidthPt: number;
}

/**
 * Shared text-fitting rule used by preview overlays, signer input validation,
 * SigningRepository.saveFieldValue, and stampAgreementPdf.
 */
export function computeFieldTextFit(
  field: Pick<AgreementField, "type" | "rect">,
  rawText: string
): FieldTextFitResult {
  const displayText =
    field.type === "date" || field.type === "date_signed"
      ? formatDateFieldValue(rawText)
      : rawText;
  const innerWidthPt = getFieldInnerWidthPt(field.rect);
  const baseSizePt = getTextFieldBaseSizePt(field.rect);

  if (!displayText) {
    return {
      fontSizePt: baseSizePt,
      fits: true,
      measuredWidthPt: 0,
      innerWidthPt,
    };
  }

  const naturalWidthPt = measureSourceSans3WidthPt(displayText, baseSizePt);
  if (naturalWidthPt <= innerWidthPt) {
    return {
      fontSizePt: baseSizePt,
      fits: true,
      measuredWidthPt: naturalWidthPt,
      innerWidthPt,
    };
  }

  const idealSizePt = baseSizePt * (innerWidthPt / naturalWidthPt);
  const clampedSizePt = Math.max(MIN_PDF_TEXT_SIZE_PT, idealSizePt);
  const measuredAtClamped = measureSourceSans3WidthPt(
    displayText,
    clampedSizePt
  );

  return {
    fontSizePt: clampedSizePt,
    fits: measuredAtClamped <= innerWidthPt + 0.25,
    measuredWidthPt: measuredAtClamped,
    innerWidthPt,
  };
}

export type FieldTextValidationResult =
  | { ok: true; fontSizePt: number }
  | { ok: false; reason: "unsupported_chars"; chars: string[] }
  | { ok: false; reason: "too_long" };

/**
 * Validates that a signer-entered string value can be drawn cleanly by the bundled
 * PDF fonts AND fits inside the field rectangle at >= MIN_PDF_TEXT_SIZE_PT (8 pt).
 */
export function validateFieldTextForPdf(
  field: Pick<AgreementField, "type" | "rect">,
  rawText: string
): FieldTextValidationResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, fontSizePt: getTextFieldBaseSizePt(field.rect) };
  }

  const displayText =
    field.type === "date" || field.type === "date_signed"
      ? formatDateFieldValue(trimmed)
      : trimmed;

  const unsupported = findUnsupportedPdfCharacters(displayText);
  if (unsupported.length > 0) {
    return { ok: false, reason: "unsupported_chars", chars: unsupported };
  }

  const fit = computeFieldTextFit(field, trimmed);
  if (!fit.fits) {
    return { ok: false, reason: "too_long" };
  }

  return { ok: true, fontSizePt: fit.fontSizePt };
}
export function signatureFieldBand(height: number) {
  return Math.min(10, height * 0.4);
}
