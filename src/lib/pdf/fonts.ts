import type { HandwritingStyle, SignatureStyle } from "@/lib/domain/signature-styles";

type AdditionalFace = Exclude<HandwritingStyle, "allura">;
type BaseFonts = {
  script: Uint8Array;
  serifItalic: Uint8Array;
  sans: Uint8Array;
};

export type PdfStampFontBytes = BaseFonts & Partial<Record<AdditionalFace, Uint8Array>>;
export type PdfStampFontFace = keyof PdfStampFontBytes;
export type PdfFontLoader = (styles?: readonly (SignatureStyle | undefined)[]) => Promise<PdfStampFontBytes>;

export const ADDITIONAL_HANDWRITING_FONTS = {
  "great-vibes": "GreatVibes-Regular",
  "dancing-script": "DancingScript[wght]",
  caveat: "Caveat[wght]",
  parisienne: "Parisienne-Regular",
  "alex-brush": "AlexBrush-Regular",
  sacramento: "Sacramento-Regular",
  "pinyon-script": "PinyonScript-Regular",
} as const satisfies Record<AdditionalFace, string>;

export function handwritingFontFace(style: HandwritingStyle) {
  return style === "allura" ? "script" : style;
}

function handwritingFontFile(face: AdditionalFace, extension: "ttf" | "woff2") {
  // The unmodified Dancing Script TTF retains its reserved font name.
  return `${ADDITIONAL_HANDWRITING_FONTS[face]}.${face === "dancing-script" ? "ttf" : extension}`;
}

export async function loadAdditionalHandwritingFonts(
  styles: readonly (SignatureStyle | undefined)[], extension: "ttf" | "woff2",
  load: (file: string) => Promise<Uint8Array>,
): Promise<Partial<Record<AdditionalFace, Uint8Array>>> {
  const faces = (Object.keys(ADDITIONAL_HANDWRITING_FONTS) as AdditionalFace[])
    .filter((face) => styles.includes(face));
  return Object.fromEntries(await Promise.all(faces.map(async (face) => [
    face, await load(handwritingFontFile(face, extension)),
  ])));
}

export const PDF_STAMP_FONT_FILES = {
  script: "Allura-Regular.ttf",
  serifItalic: "SourceSerif4-Italic[opsz,wght].ttf",
  sans: "SourceSans3[wght].ttf",
} as const;

export const PDF_PREVIEW_FONT_FILES = {
  script: "Allura-Regular.woff2",
  serifItalic: "InwitnessSerif-Italic.woff2",
  sans: "InwitnessSans-Regular.woff2",
} as const;

const browserFontBytes = new Map<string, Promise<Uint8Array>>();

function fetchLocalFontBytes(fileName: string): Promise<Uint8Array> {
  const cached = browserFontBytes.get(fileName);
  if (cached) return cached;
  const url = `/fonts/v1/${encodeURIComponent(fileName)}`;
  const pending = fetch(url).then(async (response) => {
    if (!response.ok) throw new Error(`Could not load PDF font ${fileName} (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  }).catch((error: unknown) => { browserFontBytes.delete(fileName); throw error; });
  browserFontBytes.set(fileName, pending);
  return pending;
}

/**
 * Browser loader for the self-hosted OFL fonts synced into public/fonts/.
 * Phase 1b server-side stamping supplies its own PdfFontLoader (see fonts-node.ts).
 */
function browserFontLoader(files: Record<keyof BaseFonts, string>, extension: "ttf" | "woff2"): PdfFontLoader {
  return async (styles = []) => {
    const [script, serifItalic, sans, extra] = await Promise.all([
      fetchLocalFontBytes(files.script), fetchLocalFontBytes(files.serifItalic), fetchLocalFontBytes(files.sans),
      loadAdditionalHandwritingFonts(styles, extension, fetchLocalFontBytes),
    ]);
    return { script, serifItalic, sans, ...extra };
  };
}

export const loadBrowserPdfStampFonts = browserFontLoader(PDF_STAMP_FONT_FILES, "ttf");

export function loadBrowserPdfPreviewFace(face: PdfStampFontFace) {
  const file = face === "script" || face === "serifItalic" || face === "sans"
    ? PDF_PREVIEW_FONT_FILES[face] : handwritingFontFile(face, "woff2");
  return fetchLocalFontBytes(file);
}
