// @vitest-environment node
import { expect, it } from "vitest";
import { drawingBounds, drawingPlacement, type DrawingStrokes } from "@/lib/domain/drawn-signature";

const strokeSample = [[[1, 2], [50, 60]], [[80, 90]]];

const placements: [string, DrawingStrokes][] = [
  ["wide", [[[70, 180], [903, 205]]]],
  ["tall", [[[190, 25], [208, 365]]]],
  ["tiny", [[[13, 382], [25, 394]]]],
  ["dot", [[[990, 5]]]],
];

it.each(placements)("centres %s ink independently of where it was drawn", (_kind, strokes) => {
  const width = 210;
  const height = 46;
  const band = 10;
  const bounds = drawingBounds(strokes);
  const { x, y, scale, weight } = drawingPlacement(strokes, width, height, band);
  expect(scale).toBeGreaterThan(0);
  const left = x + bounds.left * scale - weight / 2;
  const right = x + (bounds.left + bounds.width) * scale + weight / 2;
  const top = y + bounds.top * scale - weight / 2;
  const bottom = y + (bounds.top + bounds.height) * scale + weight / 2;
  expect((left + right) / 2).toBeCloseTo(width / 2);
  expect(Math.abs((top + bottom) / 2 - height / 2)).toBeLessThan(1);
  expect(Math.min(left, width - right, top, height - bottom)).toBeGreaterThanOrEqual(6);
  expect(height - band - bottom).toBeGreaterThan(2);
  const unbanded = drawingPlacement(strokes, width, height);
  expect(unbanded.y + (bounds.top + bounds.height / 2) * unbanded.scale).toBeCloseTo(height / 2);
});

it.each([
  ["empty", []],
  ["dot", [[[200, 200]]]],
  ["disconnected dots", [[[100, 100]], [[200, 200]]]],
  ["tiny bounds", [[[100, 100], [101, 101]]]],
  ["fractional coordinate", [[[100, 100], [101.5, 200]]]],
  ["string coordinate", [[[100, 100], ["120", 200]]]],
  ["out-of-bounds coordinate", [[[100, 100], [1001, 200]]]],
  ["path string", "M0 0 L12 12"],
  ["SVG", "<svg><path d='M0 0 L12 12'/></svg>"],
  ["HTML", "<span>Signature</span>"],
  ["too many strokes", Array.from({ length: 33 }, () => strokeSample[0])],
  ["too many points in one stroke", [Array.from({ length: 257 }, () => [1, 2])]],
  ["too many total points", Array.from({ length: 5 }, () => Array.from({ length: 205 }, () => [1, 2]))],
  ["too many bytes", Array.from({ length: 4 }, () =>
    Array.from({ length: 256 }, (_, i) => [i % 2 ? 980 : 1000, i % 2 ? 380 : 400]))],
] as const)("rejects an invalid drawing with %s", async (_description, strokes) => {
  const { validateDrawing } = await import("@/lib/data/real/drawn-signature");
  expect(() => validateDrawing({ strokes, pointerType: "pen" }, "signature")).toThrow();
});

it("applies the initials box and accepts only captured pointer types and expected keys", async () => {
  const { validateDrawing } = await import("@/lib/data/real/drawn-signature");
  const input = { strokes: [[[100, 100], [600, 300]]], pointerType: "touch" };
  expect(validateDrawing(input, "signature").pointerType).toBe("touch");
  expect(() => validateDrawing(input, "initials")).toThrow();
  expect(() => validateDrawing({ ...input, pointerType: "trackpad" }, "signature")).toThrow();
  expect(() => validateDrawing({ ...input, path: "<svg/>" }, "signature")).toThrow();
});

it("builds a deterministic vector path from validated coordinates", async () => {
  const { drawingPath, validateDrawing } = await import("@/lib/data/real/drawn-signature");
  const { strokes } = validateDrawing({ strokes: strokeSample, pointerType: "pen" }, "signature");
  expect(drawingPath(strokes)).toBe("M 1 2 L 50 60 M 80 90 L 80 90");
  expect(drawingPath(structuredClone(strokes))).toBe(drawingPath(strokes));
});

it("fingerprints canonical stroke data independently of pointer type", async () => {
  const { validateDrawing } = await import("@/lib/data/real/drawn-signature");
  const pen = validateDrawing({ strokes: strokeSample, pointerType: "pen" }, "signature");
  const mouse = validateDrawing({ pointerType: "mouse", strokes: structuredClone(strokeSample) }, "signature");
  expect(pen.sha256).toBe("3452aba09c85aa6dc73da65b3c0b32b754d98eb02cc014579b841d05f124ac3a");
  expect(mouse.sha256).toBe(pen.sha256);
  const changed = validateDrawing({ strokes: [[[1, 2], [50, 61]], [[80, 90]]], pointerType: "pen" }, "signature");
  expect(changed.sha256).not.toBe(pen.sha256);
});

it("offers only handwriting faces with glyphs for both the name and initials", async () => {
  const { handwritingStylesFor } = await import("@/lib/pdf/signature-styles-node");
  expect(await handwritingStylesFor("Zofia Łęcka-Źróbek", "ZŁ")).toEqual([
    "allura", "great-vibes", "dancing-script", "caveat", "parisienne", "alex-brush", "sacramento", "pinyon-script",
  ]);
  expect(await handwritingStylesFor("Zofia", "山")).toEqual([]);
  expect(await handwritingStylesFor("山", "Z")).toEqual([]);
  const forCyrillic = await handwritingStylesFor("Яна", "Я");
  expect(forCyrillic).toContain("caveat");
  expect(forCyrillic).not.toContain("sacramento");
});

it("keeps all three old typed wire requests and accepts the two new adoption forms", async () => {
  const { signingOperationSchema } = await import("@/lib/data/real/signing-validation");
  for (const style of ["script", "serif", "print"]) {
    const request = { kind: "style", revision: 1, style };
    expect(signingOperationSchema.parse(request)).toEqual(request);
  }
  expect(signingOperationSchema.parse({ kind: "style", revision: 1, style: "caveat" })).toMatchObject({ style: "caveat" });
  expect(signingOperationSchema.parse({
    kind: "drawn", revision: 1, signature: { strokes: strokeSample, pointerType: "pen" },
  })).toMatchObject({ kind: "drawn", revision: 1 });
});
