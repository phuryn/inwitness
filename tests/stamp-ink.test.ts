// @vitest-environment node

import { PDFDocument } from "pdf-lib";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";
import { stampAgreementPdf } from "@/lib/pdf/stamp";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { layoutSignatureProof, MIN_SIGNATURE_PROOF_SIZE_PT, readOutlineFont } from "@/lib/pdf/signature-layout";
import { createStandaloneSigningSeeds } from "@/lib/data/sample/fixtures";
import { DRAWN_FIELD_VALUE, type DrawingStrokes } from "@/lib/domain/drawn-signature";
import { validateDrawing } from "@/lib/data/real/drawn-signature";

const cases = (["script", "serif", "print", "drawn"] as const).flatMap((style) => [
  { style, type: "signature" as const, value: "Łucja Żak", width: 254, height: 16 },
  { style, type: "initials" as const, value: "ŁĘ", width: 76, height: 34 },
]);

it.each(cases)("paints $style $type with the proof fully inside the band and clear of ink", async ({ style, type, value, width, height }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const rect = { page: 1, x: 56, y: 84, width, height };
  const signedAt = "2026-12-04T08:14:00Z";
  const strokes: DrawingStrokes = [[[10, 10], [50, 180], [150, 42], [250, 190], [390, 14]]];
  const drawing = { pointerType: "touch", strokes };
  const signer = style === "drawn" ? { drawnAdoption: {
    signature: validateDrawing(drawing, "signature"), initials: validateDrawing(drawing, "initials"),
  } } : { adoptedStyle: style };
  const loadFonts = createNodePdfStampFontLoader();
  const proofText = "Signed with Inwitness · AGR-7K2M-94QX · 4 Dec 2026, 09:14";
  const proof = layoutSignatureProof(readOutlineFont((await loadFonts()).sans), rect, proofText);
  const stamped = await stampAgreementPdf(await pdf.save(), {
    code: "AGR-7K2M-94QX",
    signers: [{ id: "signer", ...signer, signedAt }],
    fields: [{ id: "sig", type, signerId: "signer", required: true, rect,
      value: style === "drawn" ? DRAWN_FIELD_VALUE : value }],
  }, loadFonts);
  const rendered = await pdfjs.getDocument({ data: new Uint8Array(stamped), useWasm: false }).promise;
  try {
    const page = await rendered.getPage(1);
    const items = (await page.getTextContent()).items.filter((item) => "str" in item);
    expect(proof.runs.map(({ text }) => text).join(" ")).toBe(proofText);
    expect(proof.runs.length).toBe(type === "initials" ? 3 : 1);
    for (const run of proof.runs) {
      const item = items.find(({ str }) => str === run.text)!;
      expect(item).toBeDefined();
      expect(item.height).toBeGreaterThanOrEqual(MIN_SIGNATURE_PROOF_SIZE_PT);
      expect(item.height).toBeCloseTo(run.size);
      expect(item.transform[4]).toBeCloseTo(rect.x + run.x);
      expect(item.transform[5]).toBeCloseTo(rect.y + run.baseline);
    }

    const scale = 4;
    const viewport = page.getViewport({ scale });
    const factory = rendered.canvasFactory as {
      create(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
    };
    const { canvas, context } = factory.create(viewport.width, viewport.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const margin = 12;
    const rasterWidth = (width + margin * 2) * scale;
    const { data } = context.getImageData((rect.x - margin) * scale, (800 - rect.y - height - margin) * scale,
      rasterWidth, (height + margin * 2) * scale);
    let signaturePixels = 0;
    let markPixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] >= 210) continue;
      // The blue-to-red coverage ratio separates paper ink and muted ink even at antialiased edges.
      const mutedInk = (255 - data[i + 2]) / (255 - data[i]) < 0.905;
      const x = (i / 4 % rasterWidth + 0.5) / scale - margin;
      const y = height + margin - (Math.floor(i / (4 * rasterWidth)) + 0.5) / scale;
      expect(x >= 0 && x <= width && y >= 0 && y <= height).toBe(true);
      if (mutedInk) {
        expect(y).toBeLessThan(proof.band);
        markPixels += 1;
      } else {
        expect(y).toBeGreaterThan(proof.band);
        signaturePixels += 1;
      }
    }
    expect(signaturePixels).toBeGreaterThan(20);
    expect(markPixels).toBeGreaterThan(20);
  } finally {
    await rendered.loadingTask.destroy();
  }
});

it("centres stamped values using the cap height of their final font size", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const fields = [
    { type: "text", value: "Mila Avery", width: 210, height: 24 },
    { type: "company", value: "Maple Workshop Ltd", width: 68, height: 34 },
    { type: "date_signed", value: "2026-12-04T08:14:00Z", width: 130, height: 28 },
  ].map(({ type, value, width, height }, i) => ({
    id: String(i), type: type as "text" | "company" | "date_signed", value, signerId: "signer", required: true,
    rect: { page: 1, x: 56, y: 62 + i * 75, width, height },
  }));
  const loadFonts = createNodePdfStampFontLoader();
  const { capHeight, unitsPerEm } = readOutlineFont((await loadFonts()).sans);
  const bytes = await stampAgreementPdf(await pdf.save(), { code: "AGR-TEST-INK", signers: [], fields }, loadFonts);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useWasm: false });
  try {
    const page = await (await task.promise).getPage(1);
    const { items } = await page.getTextContent();
    const values = items.flatMap((item) => "str" in item && item.str.trim() ? [item] : []);
    expect(values.slice(0, 3).map(({ str }) => str)).toEqual(["Mila Avery", "Maple Workshop Ltd", "4 Dec 2026"]);
    for (const [i, { rect }] of fields.entries()) {
      const { transform: [, , , size, , baseline] } = values[i];
      expect(baseline + size * capHeight / unitsPerEm / 2).toBeCloseTo(rect.y + rect.height / 2);
    }
    expect(values[1].transform[3]).toBeLessThan(values[0].transform[3]);
  } finally { await task.destroy(); }
});

it("keeps every demo field below its label and clear of all the printed labels", async () => {
  const agreement = createStandaloneSigningSeeds(true).find(({ agreement }) => agreement.id === "agr-first-fernhill")!.agreement;
  const bytes = await readFile("public/samples/website-redesign-fernhill-demo.pdf");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), useWasm: false,
    standardFontDataUrl: join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts").replaceAll("\\", "/") + "/",
  });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(2);
    const { items, styles } = await page.getTextContent();
    const printed = items.flatMap((item) => {
      if (!("str" in item) || !item.str.trim()) return [];
      const [, , , size, x, baseline] = item.transform;
      const { ascent, descent } = styles[item.fontName];
      return [{ text: item.str, x, width: item.width,
        top: baseline + size * (Number.isFinite(ascent) ? ascent : 1),
        bottom: baseline + size * (Number.isFinite(descent) ? descent : -0.25) }];
    });
    const labels = ["Signature", "Date", "Signature", "Date", "Full name", "Company"];
    expect(agreement.fields).toHaveLength(labels.length);
    for (const [i, { rect }] of agreement.fields.entries()) {
      const roof = rect.y + rect.height;
      const ownLabel = printed.find(({ text, x }) => text === labels[i] && Math.abs(x - rect.x) < 0.1);
      expect(ownLabel?.bottom).toBeGreaterThan(roof + 2);
      expect(ownLabel!.bottom - roof).toBeLessThan(8);
      for (const text of printed) {
        const horizontal = text.x < rect.x + rect.width && text.x + text.width > rect.x;
        if (horizontal) expect(roof <= text.bottom || rect.y >= text.top + 6, text.text).toBe(true);
      }
    }
    const viewport = page.getViewport({ scale: 2 });
    const factory = pdf.canvasFactory as {
      create(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
    };
    const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    for (const { rect } of agreement.fields.filter(({ type }) => type === "signature")) {
      const [x, y] = viewport.convertToViewportPoint(rect.x, rect.y + rect.height);
      const { data } = context.getImageData(Math.ceil(x), Math.ceil(y),
        Math.floor(rect.width * viewport.scale), Math.floor(rect.height * viewport.scale));
      expect(data.every((channel) => channel === 255)).toBe(true);
    }
  } finally { await task.destroy(); }
});
