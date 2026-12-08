import {
  drawObject, LineCapStyle, lineTo, moveTo, popGraphicsState, pushGraphicsState, scale as scaleBy,
  setDashPattern, setLineCap, setLineWidth, setStrokingColor, stroke, translate,
  type Color, type PDFDocument, type PDFName, type PDFPage, type PDFRef,
} from "pdf-lib";
import { drawingBounds, drawingPlacementForBounds, type DrawingStrokes } from "@/lib/domain/drawn-signature";

type Form = { ref: PDFRef; bounds: ReturnType<typeof drawingBounds>; names: WeakMap<PDFPage, PDFName> };

export function strokeMarks(pdf: PDFDocument, ink: Color) {
  const drawings = new Map<string, Form>();
  const reused = new WeakMap<DrawingStrokes, Form>();

  function formFor(strokes: DrawingStrokes) {
    const previous = reused.get(strokes);
    if (previous) return previous;
    const key = JSON.stringify(strokes);
    let form = drawings.get(key);
    if (!form) {
      const bounds = drawingBounds(strokes);
      // The field's padding is at most one quarter of either dimension. Leave
      // room for the inherited round stroke even at the smallest placement.
      const pad = Math.max(bounds.width, bounds.height) / 4;
      const path = strokes.flatMap(([start, ...points]) => [
        moveTo(...start), ...(points.length ? points : [start]).map(([x, y]) => lineTo(x, y)),
      ]);
      const contents = [...path, stroke()].join("\n");
      const stream = pdf.context.flateStream(contents, {
        Type: "XObject", Subtype: "Form", FormType: 1, Resources: {},
        BBox: [bounds.left - pad, bounds.top - pad, bounds.left + bounds.width + pad, bounds.top + bounds.height + pad],
      });
      form = { ref: pdf.context.register(stream), bounds, names: new WeakMap() };
      drawings.set(key, form);
    }
    reused.set(strokes, form);
    return form;
  }

  return (page: PDFPage, strokes: DrawingStrokes, box: { x: number; y: number; width: number; height: number }) => {
    const form = formFor(strokes);
    let name = form.names.get(page);
    if (!name) {
      name = page.node.newXObject("InwitnessDrawing", form.ref);
      form.names.set(page, name);
    }
    const { x, y, scale, weight } = drawingPlacementForBounds(form.bounds, box.width, box.height);
    page.pushOperators(
      pushGraphicsState(), translate(box.x + x, box.y + box.height - y), scaleBy(scale, -scale),
      setLineWidth(weight / scale), setLineCap(LineCapStyle.Round), setDashPattern([], 0),
      setStrokingColor(ink), drawObject(name), popGraphicsState(),
    );
  };
}
