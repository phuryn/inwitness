import type { SignatureStyle } from "./signature-styles";

export const DRAWING_BOXES = {
  signature: { width: 1000, height: 400 },
  initials: { width: 400, height: 300 },
} as const;

export const DRAWING_LIMITS = {
  strokes: 32, pointsPerStroke: 256, totalPoints: 1024, strokeBytes: 10_240, minimumSpan: 12,
} as const;

export const DRAWING_POINTERS = ["mouse", "touch", "pen"] as const;
export type DrawingPointer = typeof DRAWING_POINTERS[number];
export type DrawingTarget = keyof typeof DRAWING_BOXES;
export type DrawingPoint = [x: number, y: number];
export type DrawingStrokes = DrawingPoint[][];
export type DrawingInput = { strokes: DrawingStrokes; pointerType: DrawingPointer };
export type DrawingEvidence = { sha256: string; pointerType: DrawingPointer };
export type DrawnMark = DrawingInput & DrawingEvidence;
export type DrawnAdoptionInput = { signature: DrawingInput; initials?: DrawingInput };
export type DrawnAdoption = { signature: DrawnMark; initials?: DrawnMark };
export type SignatureAdoptionEvidence =
  | { kind: "typed"; style: SignatureStyle }
  | { kind: "drawn"; signature: DrawingEvidence; initials?: DrawingEvidence };

// Drawn marks live on the signer. This reserved field value records the placement
// and makes an older typed renderer fail before it can upload a substitute PDF.
export const DRAWN_FIELD_VALUE = "\u001f";

export function drawingBounds(strokes: DrawingStrokes) {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  let hasSegment = false;
  for (const stroke of strokes) {
    for (const [index, [x, y]] of stroke.entries()) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      const previous = stroke[index - 1];
      if (previous && (previous[0] !== x || previous[1] !== y)) hasSegment = true;
    }
  }
  return { left, top, width: right - left, height: bottom - top, hasSegment };
}

export function hasDrawingInk(strokes: DrawingStrokes) {
  const { width, height, hasSegment } = drawingBounds(strokes);
  return hasSegment && width >= DRAWING_LIMITS.minimumSpan && height >= DRAWING_LIMITS.minimumSpan;
}

/** Use validated stroke coordinates to generate the path in the drawing box. */
export function drawingPath(strokes: DrawingStrokes): string {
  return strokes.map(([start, ...rest]) => {
    const points = rest.length ? rest : [start];
    return [`M ${start[0]} ${start[1]}`, ...points.map(([x, y]) => `L ${x} ${y}`)].join(" ");
  }).join(" ");
}

export function signatureInkArea(width: number, height: number, bottomBand: number) {
  const writingHeight = height - bottomBand;
  const inset = Math.min(width, writingHeight) * 0.18;
  const inkHeight = writingHeight - 2 * inset;
  return {
    width: width - 2 * inset,
    height: inkHeight,
    centerX: width / 2,
    // Centre in the field where possible, leaving clearance above its proof mark.
    centerY: Math.min(height / 2, writingHeight - inset / 3 - inkHeight / 2),
    inset,
  };
}

export function drawingPlacement(strokes: DrawingStrokes, width: number, height: number, bottomBand = 0) {
  return drawingPlacementForBounds(drawingBounds(strokes), width, height, bottomBand);
}

export function drawingPlacementForBounds(
  bounds: Pick<ReturnType<typeof drawingBounds>, "left" | "top" | "width" | "height">, width: number, height: number,
  bottomBand = 0,
) {
  const area = signatureInkArea(width, height, bottomBand);
  const weight = Math.min(1.3, area.inset / 2);
  const scale = Math.min((area.width - weight) / Math.max(1, bounds.width),
    (area.height - weight) / Math.max(1, bounds.height));
  return {
    x: area.centerX - (bounds.left + bounds.width / 2) * scale,
    y: area.centerY - (bounds.top + bounds.height / 2) * scale,
    scale, weight,
  };
}
