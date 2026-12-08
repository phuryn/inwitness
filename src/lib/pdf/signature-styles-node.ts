import "server-only";

import { HANDWRITING_STYLES, type HandwritingStyle } from "@/lib/domain/signature-styles";
import { ADDITIONAL_HANDWRITING_FONTS, PDF_STAMP_FONT_FILES } from "./fonts";
import { loadNodePdfFont } from "./fonts-node";
import { readOutlineFont } from "./signature-layout";

export async function handwritingStyleCovers(style: HandwritingStyle, name: string, initials: string) {
  const file = style === "allura" ? PDF_STAMP_FONT_FILES.script : `${ADDITIONAL_HANDWRITING_FONTS[style]}.ttf`;
  const font = readOutlineFont(await loadNodePdfFont(file));
  return Array.from(name + initials).every((character) => font.hasGlyphForCodePoint(character.codePointAt(0)!));
}

export async function handwritingStylesFor(name: string, initials: string) {
  const covered = await Promise.all(HANDWRITING_STYLES.map((style) => handwritingStyleCovers(style, name, initials)));
  return HANDWRITING_STYLES.filter((_, index) => covered[index]);
}
