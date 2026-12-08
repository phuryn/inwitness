import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDF_PREVIEW_FONT_FILES, loadAdditionalHandwritingFonts } from "@/lib/pdf/fonts";
import { HANDWRITING_STYLES } from "@/lib/domain/signature-styles";

export async function loadFixturePreviewFonts() {
  const load = (file: string) => readFile(join(process.cwd(), "public", "fonts", "v1", file));
  const { script, serifItalic, sans } = PDF_PREVIEW_FONT_FILES;
  const [allura, serif, sourceSans, extra] = await Promise.all([load(script), load(serifItalic), load(sans),
    loadAdditionalHandwritingFonts(HANDWRITING_STYLES, "woff2", load)]);
  return { script: allura, serifItalic: serif, sans: sourceSans, ...extra };
}
