import { mkdir, readFile, writeFile } from "node:fs/promises";
import fontkit from "@pdf-lib/fontkit";
import postcss from "postcss";
import sharp from "sharp";
import yazl from "yazl";
import { en } from "../src/i18n/en.ts";

const root = new URL("../", import.meta.url);
const asset = (path) => new URL(path, root);
const light = postcss.parse(await readFile(asset("design/tokens.css"), "utf8")).nodes
  .find((node) => node.type === "rule" && node.selector === ":root");
const color = (name) => light.nodes.find((node) => node.prop === `--hb-color-${name}`).value;

function svg(width, height, contents) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${contents}</svg>`);
}

async function renderIcons() {
  const mark = await readFile(asset("design/logo/mark.svg"));
  const sizes = [16, 32, 48];
  const frames = await Promise.all(sizes.map((size) => sharp(mark).resize(size, size).png().toBuffer()));
  // ICO directory followed by one PNG frame per size.
  const directory = Buffer.alloc(6 + sizes.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16;
    directory[entry] = directory[entry + 1] = size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(frames[index].length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += frames[index].length;
  }
  const apple = await sharp(mark).resize(180, 180).flatten({ background: color("paper") }).png().toBuffer();
  await Promise.all([
    writeFile(asset("src/app/icon.svg"), mark),
    writeFile(asset("src/app/favicon.ico"), Buffer.concat([directory, ...frames])),
    writeFile(asset("src/app/apple-icon.png"), apple),
  ]);
}

async function renderBrandKit() {
  const zip = new yazl.ZipFile();
  const archive = Array.fromAsync(zip.outputStream);
  // The DOS time has no timezone, so supply a fixed local time and omit the Unix extension.
  const options = { mtime: new Date(2026, 0, 1), forceDosTimestamp: true };
  await mkdir(asset("public/brand/"), { recursive: true });
  for (const [kind, widths] of [
    ["mark", [64, 128, 256, 512, 1024]],
    ["logo", [512, 1024, 2048]],
    ["logo-dark", [512, 1024, 2048]],
  ]) {
    const artwork = await readFile(asset(`design/logo/${kind}.svg`));
    const filename = `inwitness-${kind}.svg`;
    await writeFile(asset(`public/brand/${filename}`), artwork);
    zip.addBuffer(artwork, filename, options);
    for (const width of widths) {
      const png = await sharp(artwork).resize({ width }).png().toBuffer();
      zip.addBuffer(png, `inwitness-${kind}-${width}.png`, { ...options, compress: false });
    }
    if (kind === "mark") {
      const icon = await sharp(artwork).resize(192, 192).png().toBuffer();
      await writeFile(asset("public/brand/inwitness-icon-192.png"), icon);
      // The white tile fills the mask. The full mark fits in the central 40% radius.
      const maskable = await sharp(artwork).resize(384, 384)
        .extend({ top: 64, bottom: 64, left: 64, right: 64, background: color("paper") })
        .flatten({ background: color("paper") }).png().toBuffer();
      await writeFile(asset("public/brand/inwitness-icon-maskable-512.png"), maskable);
    }
  }
  zip.addBuffer(Buffer.from(`Inwitness brand kit\n\n` +
    `inwitness-mark: square signature mark, as SVG and 64, 128, 256, 512 and 1024 px PNGs.\n` +
    `inwitness-logo: full logo for light backgrounds, as SVG and 512, 1024 and 2048 px wide PNGs.\n` +
    `inwitness-logo-dark: full logo for dark backgrounds, in the same formats and widths.\n\n` +
    `The PNGs have transparent backgrounds. The accent is ${color("accent")}.\n` +
    `Please don’t recolour or stretch the logo.\n\n` +
    `The MIT License covers the code and documentation. The Inwitness name and logo belong to HURYN Sp. z o.o. and MIT grants no rights to use them as marks.\n` +
    `Truthful credit such as “based on Inwitness” is fine. Give a fork its own name and logo and avoid implying that it is the hosted service or has its endorsement.\n`), "README.txt", options);
  zip.end();
  await writeFile(asset("public/brand/inwitness-brand-kit.zip"), Buffer.concat(await archive));
}

function outline(font, text, x, baseline, size, fill) {
  const { glyphs, positions } = font.layout(text);
  let advance = 0;
  const paths = glyphs.map((glyph, index) => {
    const pos = positions[index];
    const path = `<path transform="translate(${advance + pos.xOffset} ${pos.yOffset})" d="${glyph.path.toSVG()}"/>`;
    advance += pos.xAdvance;
    return path;
  }).join("");
  const scale = size / font.unitsPerEm;
  return `<g fill="${fill}" transform="translate(${x} ${baseline}) scale(${scale} ${-scale})">${paths}</g>`;
}

async function renderPublicImages() {
  const width = 1200;
  const height = 630;
  const serif = fontkit.create(await readFile(asset("src/fonts/InwitnessSerif-UI.woff2")));
  const [free, signature, forWord, small, organizations] = en["landing.hero.title"].split(" ");
  const headline = [`${free} ${signature}`, `${forWord} ${small}`, organizations]
    .map((line, index) => outline(serif, line, 67, 286 + index * 75, 64, color("ink"))).join("");
  const backdrop = svg(width, height, `
    <rect width="1200" height="630" fill="${color("surface")}"/>
    <rect x="688" y="63" width="465" height="650" rx="10" fill="${color("topbar-line")}"/>
    ${headline}
  `);

  const paperWidth = 447;
  const paperHeight = 575;
  const certificatePath = asset("public/samples/certificate-preview.webp");
  // Pass the Fernhill sample PDF from /dev/emails/certificate to refresh both images.
  const certificatePdf = process.argv[2];
  if (certificatePdf) await renderCertificatePreview(certificatePdf, certificatePath);
  const certificate = await readFile(certificatePath);
  const paper = await sharp(certificate)
    .resize({ width: paperWidth }).extract({ left: 0, top: 0, width: paperWidth, height: paperHeight })
    .png().toBuffer();
  const logo = await sharp(await readFile(asset("design/logo/logo.svg"))).resize({ height: 54 }).png().toBuffer();
  const card = await sharp(backdrop).composite([
    { input: logo, left: 61, top: 108 },
    { input: paper, left: 695, top: 55 },
  ]).png().toBuffer();
  await writeFile(asset("public/social-image.png"), card);
}

async function renderCertificatePreview(pdfPath, imagePath) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: new Uint8Array(await readFile(pdfPath)), useSystemFonts: false });
  try {
    const pdf = await loading.promise;
    const page = await pdf.getPage(1);
    const width = 952;
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const { canvas } = pdf.canvasFactory.create(width, Math.ceil(viewport.height));
    await page.render({ canvas, viewport }).promise;
    const preview = await sharp(canvas.toBuffer("image/png")).resize(width, 1347, { fit: "fill" })
      .webp({ lossless: true }).toBuffer();
    await writeFile(imagePath, preview);
  } finally { await loading.destroy(); }
}

await Promise.all([renderIcons(), renderBrandKit(), renderPublicImages()]);
