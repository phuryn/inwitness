import { degrees, type PDFFont, type PDFPage } from "pdf-lib";

type Rect = { x: number; y: number; width: number; height: number };
type Point = Pick<Rect, "x" | "y">;
type Mark = { text: string; rect: Rect };
type PlacedMark = { text: string; box: Rect; size: number };

// Matches --hb-color-paper-muted in design/tokens.css.
export const PAPER_MUTED = [0x59 / 255, 0x61 / 255, 0x6e / 255] as const;
const gap = 2;
const preferredSize = 6.5;
const smallestSize = 2.5;

export function visualPage(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(crop.x, media.x);
  const y = Math.max(crop.y, media.y);
  const w = Math.min(crop.x + crop.width, media.x + media.width) - x;
  const h = Math.min(crop.y + crop.height, media.y + media.height) - y;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;

  function toVisual(u: number, v: number): Point {
    u -= x;
    v -= y;
    switch (rotation) {
      case 90: return { x: v, y: w - u };
      case 180: return { x: w - u, y: h - v };
      case 270: return { x: h - v, y: u };
      default: return { x: u, y: v };
    }
  }

  return {
    width: sideways ? h : w,
    height: sideways ? w : h,
    rotate: degrees(rotation),
    drawPoint(u: number, v: number): Point {
      switch (rotation) {
        case 90: return { x: x + w - v, y: y + u };
        case 180: return { x: x + w - u, y: y + h - v };
        case 270: return { x: x + v, y: y + h - u };
        default: return { x: x + u, y: y + v };
      }
    },
    visualBox(r: Rect): Rect {
      const start = toVisual(r.x, r.y);
      const end = toVisual(r.x + r.width, r.y + r.height);
      return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
        width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) };
    },
  };
}

export function planProofMarks(
  bounds: { width: number; height: number },
  font: Pick<PDFFont, "widthOfTextAtSize" | "heightAtSize">,
  footerText: string,
  marks: Mark[],
  occupied: Rect[],
) {
  const used = [...occupied];
  function place(text: string, preferred: (width: number, height: number) => Point, maximum = preferredSize) {
    let result: PlacedMark | undefined;
    for (const size of new Set([maximum, 5.5, 4.5, 3.5, smallestSize].filter((size) => size > 0 && size <= maximum))) {
      const width = font.widthOfTextAtSize(text, size);
      const height = font.heightAtSize(size);
      const maxX = bounds.width - width - gap;
      const maxY = bounds.height - height - gap;
      if (maxX < gap || maxY < gap) continue;

      const ideal = preferred(width, height);
      const rows = new Set([ideal.y, gap, maxY, ...used.flatMap((box) => [box.y - height - gap, box.y + box.height + gap])]);
      let distance = Infinity;
      for (const y of rows) {
        if (y < gap || y > maxY) continue;
        const blocked = used.filter((box) => y < box.y + box.height + gap && y + height + gap > box.y)
          .sort((a, b) => a.x - b.x);
        let left = gap;
        for (const box of [...blocked, { x: bounds.width, width: 0 }]) {
          const right = Math.min(maxX, box.x - width - gap);
          if (left <= right) {
            const x = Math.min(right, Math.max(left, ideal.x));
            const delta = Math.abs(x - ideal.x) + Math.abs(y - ideal.y);
            if (delta < distance) {
              distance = delta;
              result = { text, size, box: { x, y, width, height } };
            }
          }
          left = Math.max(left, box.x + box.width + gap);
          if (left > maxX) break;
        }
      }
      if (result) break;
    }
    if (!result) {
      // Crowded pages still carry the proof. Keep the ideal position as far as the page allows.
      const size = Math.min(smallestSize, maximum > 0 ? maximum : smallestSize,
        bounds.width / font.widthOfTextAtSize(text, 1), bounds.height / font.heightAtSize(1));
      const width = font.widthOfTextAtSize(text, size);
      const height = font.heightAtSize(size);
      const ideal = preferred(width, height);
      const x = Math.max(0, Math.min(ideal.x, bounds.width - width));
      const y = Math.max(0, Math.min(ideal.y, bounds.height - height));
      result = { text, size, box: { x, y, width, height } };
    }
    used.push(result.box);
    return result;
  }

  const footerSize = Math.min(preferredSize, (bounds.width - 4 * gap) / font.widthOfTextAtSize(footerText, 1));
  const footer = place(footerText, (width) => ({ x: (bounds.width - width) / 2, y: gap }), footerSize);
  return [footer, ...marks.map(({ text, rect }) => place(text, (_width, height) => ({
    x: rect.x, y: rect.y - height - gap,
  })))];
}
