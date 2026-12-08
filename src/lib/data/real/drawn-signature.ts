import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { t } from "@/i18n";
import {
  DRAWING_BOXES, DRAWING_LIMITS, DRAWING_POINTERS, hasDrawingInk,
  type DrawingPoint, type DrawingStrokes, type DrawingTarget, type DrawnMark,
} from "@/lib/domain/drawn-signature";
import { SigningInputError } from "./signing-validation";

const markInput = z.strictObject({
  strokes: z.unknown(),
  pointerType: z.enum(DRAWING_POINTERS),
});

export function validateDrawing(input: unknown, target: DrawingTarget): DrawnMark {
  const parsed = markInput.safeParse(input);
  if (!parsed.success || !Array.isArray(parsed.data.strokes)) throw new SigningInputError(t("sign.drawing.invalid"));
  const { width, height } = DRAWING_BOXES[target];
  const { pointsPerStroke, totalPoints, strokeBytes } = DRAWING_LIMITS;
  if (parsed.data.strokes.length > DRAWING_LIMITS.strokes) throw new SigningInputError(t("sign.drawing.tooLarge"));
  const strokes: DrawingStrokes = [];
  let count = 0;
  for (const rawStroke of parsed.data.strokes) {
    if (!Array.isArray(rawStroke) || rawStroke.length === 0) throw new SigningInputError(t("sign.drawing.invalid"));
    if (rawStroke.length > pointsPerStroke) throw new SigningInputError(t("sign.drawing.tooLarge"));
    count += rawStroke.length;
    if (count > totalPoints) throw new SigningInputError(t("sign.drawing.tooLarge"));
    const stroke: DrawingPoint[] = [];
    for (const rawPoint of rawStroke) {
      if (!Array.isArray(rawPoint) || rawPoint.length !== 2) throw new SigningInputError(t("sign.drawing.invalid"));
      const [x, y] = rawPoint as unknown[];
      if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) ||
          x < 0 || x > width || y < 0 || y > height) {
        throw new SigningInputError(t("sign.drawing.invalid"));
      }
      stroke.push([x, y]);
    }
    strokes.push(stroke);
  }
  if (!hasDrawingInk(strokes)) {
    throw new SigningInputError(t(target === "signature" ? "sign.drawing.tooSmall" : "sign.drawing.initialsTooSmall"));
  }
  const canonical = JSON.stringify(strokes);
  if (Buffer.byteLength(canonical, "utf8") > strokeBytes) throw new SigningInputError(t("sign.drawing.tooLarge"));
  return {
    strokes, pointerType: parsed.data.pointerType,
    sha256: createHash("sha256").update(canonical, "utf8").digest("hex"),
  };
}

export { drawingPath } from "@/lib/domain/drawn-signature";
