import type { SignatureStyle } from "@/lib/domain/signature-styles";
import { loadBrowserPdfPreviewFace, type PdfStampFontBytes } from "./fonts";
import { readOutlineFont, readSignatureFonts, signatureFontOrder } from "./signature-layout";

export async function loadSignaturePreviewFonts(style: SignatureStyle, text: string, proof = false) {
  const bytes: Partial<PdfStampFontBytes> = {};
  let remaining = Array.from(text, (character) => character.codePointAt(0)!);
  for (const face of signatureFontOrder(style)) {
    bytes[face] = await loadBrowserPdfPreviewFace(face);
    const font = readOutlineFont(bytes[face]);
    remaining = remaining.filter((character) => !font.hasGlyphForCodePoint(character));
    if (!remaining.length) break;
  }
  if (remaining.length) throw new Error("Missing signature preview glyph.");
  if (proof && !bytes.sans) bytes.sans = await loadBrowserPdfPreviewFace("sans");
  return readSignatureFonts(bytes);
}
