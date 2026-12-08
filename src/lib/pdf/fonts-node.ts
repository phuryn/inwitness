import fs from "node:fs/promises";
import path from "node:path";
import {
  PDF_STAMP_FONT_FILES,
  loadAdditionalHandwritingFonts,
  type PdfFontLoader,
  type PdfStampFontBytes,
} from "./fonts";

const nodeFontBytes = new Map<string, Promise<Uint8Array>>();

export function loadNodePdfFont(file: string) {
  const cached = nodeFontBytes.get(file);
  if (cached) return cached;
  const pending = fs.readFile(path.join(process.cwd(), "src", "fonts", file))
    .catch((error: unknown) => { nodeFontBytes.delete(file); throw error; });
  nodeFontBytes.set(file, pending);
  return pending;
}

let documentFont: Promise<Buffer> | undefined;

export function loadNodeCertificateDocumentFont() {
  return documentFont ??= fs.readFile(path.join(process.cwd(), "src", "fonts", "SourceSerif4[opsz,wght].ttf"))
    .catch((error: unknown) => { documentFont = undefined; throw error; });
}

/**
 * Server/Node font loader reading directly from src/fonts/ so Phase 1b server
 * PDF stamping and unit tests share the exact same stampAgreementPdf pipeline.
 */
export function createNodePdfStampFontLoader(): PdfFontLoader {
  let cached: Promise<PdfStampFontBytes> | null = null;
  return async (styles = []) => {
    if (!cached) {
      cached = Promise.all([
        fs.readFile(path.join(process.cwd(), "src", "fonts", PDF_STAMP_FONT_FILES.script)),
        fs.readFile(path.join(process.cwd(), "src", "fonts", PDF_STAMP_FONT_FILES.serifItalic)),
        fs.readFile(path.join(process.cwd(), "src", "fonts", PDF_STAMP_FONT_FILES.sans)),
      ]).then(([script, serifItalic, sans]) => ({
        script: new Uint8Array(script),
        serifItalic: new Uint8Array(serifItalic),
        sans: new Uint8Array(sans),
      })).catch((error: unknown) => {
        cached = null;
        throw error;
      });
    }
    const [base, extra] = await Promise.all([cached, loadAdditionalHandwritingFonts(styles, "ttf", loadNodePdfFont)]);
    return { ...base, ...extra };
  };
}
