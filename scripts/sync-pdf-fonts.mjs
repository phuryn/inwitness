import fs from "node:fs";
import path from "node:path";

const FONT_FILES = [
  "Allura-Regular.ttf",
  "SourceSerif4-Italic[opsz,wght].ttf",
  "SourceSans3[wght].ttf",
  // The OFL travels with the fonts it covers.
  "OFL-allura.txt",
  "OFL-sourceserif4.txt",
  "OFL-sourcesans3.txt",
];

const rootDir = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(rootDir, "src", "fonts");
const destDir = path.join(rootDir, "public", "fonts", "v1");

fs.mkdirSync(destDir, { recursive: true });

for (const file of FONT_FILES) {
  const src = path.join(srcDir, file);
  const dest = path.join(destDir, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source font: ${src}`);
  }
  fs.copyFileSync(src, dest);
  console.log(`Synced ${file} (${fs.statSync(dest).size} bytes)`);
}
