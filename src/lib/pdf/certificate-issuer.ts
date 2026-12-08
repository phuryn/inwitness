import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  concatTransformationMatrix, LineCapStyle, LineJoinStyle, popGraphicsState, pushGraphicsState,
  rgb, setLineJoin, type PDFPage,
} from "pdf-lib";

const markHeight = 20;

function color(hex: string) {
  const value = Number.parseInt(hex, 16);
  return rgb((value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

// The checked-in light logo consists of a rounded tile, a stroke and outlined
// glyphs with individual offsets in a single mirrored group.
function readLogo(svg: string) {
  const viewBox = svg.match(/viewBox="0 0 ([\d.]+) [\d.]+"/u);
  const tile = svg.match(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="([\d.]+)" fill="#([\da-f]{6})"/iu);
  const stroke = svg.match(/<path d="([^"]+)" fill="none" stroke="#([\da-f]{6})" stroke-width="([\d.]+)"/iu);
  const wordmark = svg.match(/<g fill="#([\da-f]{6})" transform="translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+) -[\d.]+\)">([\s\S]+?)<\/g>/iu);
  if (!viewBox || !tile || !stroke || !wordmark) throw new Error("Unrecognized Inwitness logo artwork.");
  const [x, y, width, height, radius] = tile.slice(1, 6).map(Number);
  const right = x + width;
  const bottom = y + height;
  const arc = `A${radius} ${radius} 0 0 1`;
  const tilePath = [
    `M${x + radius} ${y} H${right - radius} ${arc} ${right} ${y + radius}`,
    `V${bottom - radius} ${arc} ${right - radius} ${bottom}`,
    `H${x + radius} ${arc} ${x} ${bottom - radius} V${y + radius} ${arc} ${x + radius} ${y} Z`,
  ].join(" ");
  const glyphs = Array.from(wordmark[5].matchAll(/<path transform="translate\(([\d.]+) 0\)" d="([^"]+)"/gu),
    ([, offset, path]) => ({ offset: Number(offset), path }));
  if (!glyphs.length) throw new Error("Missing Inwitness wordmark outlines.");
  const scale = markHeight / height;
  return {
    x, centerY: y + height / 2, width: (Number(viewBox[1]) - x) * scale, scale,
    tile: { path: tilePath, color: color(tile[6]) },
    stroke: { path: stroke[1], color: color(stroke[2]), width: Number(stroke[3]) },
    wordmark: { x: Number(wordmark[2]), y: Number(wordmark[3]), scale: Number(wordmark[4]), color: color(wordmark[1]), glyphs },
  };
}

let issuerLogo: Promise<ReturnType<typeof readLogo>> | undefined;

export function loadCertificateIssuer() {
  return issuerLogo ??= readFile(join(process.cwd(), "design", "logo", "logo.svg"), "utf8")
    .then(readLogo).catch((error: unknown) => { issuerLogo = undefined; throw error; });
}

export function drawCertificateIssuer(page: PDFPage, logo: ReturnType<typeof readLogo>, left: number, center: number) {
  const { scale, tile, stroke, wordmark } = logo;
  const x = left - logo.x * scale;
  const y = center + logo.centerY * scale;
  page.drawSvgPath(tile.path, { x, y, scale, color: tile.color });
  page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
  page.drawSvgPath(stroke.path, {
    x, y, scale, borderColor: stroke.color, borderWidth: stroke.width, borderLineCap: LineCapStyle.Round,
  });
  page.pushOperators(popGraphicsState());

  // The glyphs in the SVG are in font coordinates. Counter pdf-lib's y flip
  // around their SVG baseline to preserve the same outlines and orientation.
  const baseline = y - wordmark.y * scale;
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, 0, baseline));
  for (const { offset, path } of wordmark.glyphs) {
    page.drawSvgPath(path, {
      x: x + (wordmark.x + offset * wordmark.scale) * scale,
      y: 0, scale: wordmark.scale * scale, color: wordmark.color,
    });
  }
  page.pushOperators(popGraphicsState());
}
