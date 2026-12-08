// @vitest-environment node
import { expect, it } from "vitest";
import { HANDWRITING_STYLES } from "@/lib/domain/signature-styles";
import { readSignatureFonts } from "@/lib/pdf/signature-layout";
import { layoutTypedPreview } from "@/lib/pdf/typed-signature-preview";
import { loadFixturePreviewFonts } from "./fixtures/signature-fonts";

it("fits the Polish name into the phone preview with all eight bundled preview fonts", async () => {
  const fonts = readSignatureFonts(await loadFixturePreviewFonts());
  const box = { width: 312, height: 70 };
  for (const style of HANDWRITING_STYLES) {
    const word = layoutTypedPreview(fonts, style, "Zofia Łęcka-Źróbek", box, 49);
    expect(word.paths.length, style).toBeGreaterThan(10);
    expect(word.width, style).toBeLessThanOrEqual(box.width + 0.0001);
    expect(word.height, style).toBeLessThanOrEqual(box.height + 0.0001);
  }
});
