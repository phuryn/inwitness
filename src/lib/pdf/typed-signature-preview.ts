import type { SignatureStyle } from "@/lib/domain/signature-styles";
import { fontRuns, signatureFontOrder, type readSignatureFonts } from "./signature-layout";

export function layoutTypedPreview(
  fonts: ReturnType<typeof readSignatureFonts>, style: SignatureStyle, text: string,
  box: { width: number; height: number }, preferred: number,
) {
  const runs = fontRuns<keyof typeof fonts>(text, signatureFontOrder(style),
    (face, code) => fonts[face]?.hasGlyphForCodePoint(code) ?? false,
    () => ({ face: "sans", text: "�" }));
  let penX = 0;
  let left = Infinity;
  let right = -Infinity;
  let top = -Infinity;
  let bottom = Infinity;
  const paths = runs.flatMap((run) => {
    const font = fonts[run.face]!;
    const unit = 1 / font.unitsPerEm;
    const { glyphs, positions } = font.layout(run.text);
    return glyphs.flatMap((glyph, index) => {
      const position = positions[index];
      const x = penX + position.xOffset * unit;
      const y = position.yOffset * unit;
      penX += position.xAdvance * unit;
      const { minX, maxX, minY, maxY } = glyph.bbox;
      if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return [];
      left = Math.min(left, x + minX * unit);
      right = Math.max(right, x + maxX * unit);
      top = Math.max(top, y + maxY * unit);
      bottom = Math.min(bottom, y + minY * unit);
      return [{ d: glyph.path.toSVG(), x, y, unit }];
    });
  });
  if (!paths.length) return { paths, scale: 0, x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(preferred, box.width / (right - left), box.height / (top - bottom));
  const width = (right - left) * scale;
  const height = (top - bottom) * scale;
  return { paths, scale, width, height,
    x: (box.width - width) / 2 - left * scale, y: (box.height - height) / 2 + top * scale };
}
