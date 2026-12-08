// @vitest-environment node

import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";
import { stampAgreementPdf } from "@/lib/pdf/stamp";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";

const cases = (["script", "serif", "print"] as const).flatMap((style) => [
  { style, type: "signature" as const, value: "Jürgen Pyjąg Łęcka-Źróbek", width: 254, height: 28 },
  { style, type: "initials" as const, value: "ŁĘ", width: 68, height: 20 },
]);

it.each(cases)("paints $style $type and keeps the adjacent proof mark out of the stamp", async ({ style, type, value, width, height }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const rect = { page: 1, x: 56, y: 84, width, height };
  const stamped = await stampAgreementPdf(await pdf.save(), {
    code: "AGR-TEST-INK",
    signers: [{ id: "signer", adoptedStyle: style, signedAt: "2026-12-04T08:14:00Z" }],
    fields: [{ id: "sig", type, signerId: "signer", required: true, rect, value }],
  }, createNodePdfStampFontLoader());
  const rendered = await pdfjs.getDocument({ data: new Uint8Array(stamped), useWasm: false }).promise;
  try {
    const page = await rendered.getPage(1);
    const scale = 4;
    const viewport = page.getViewport({ scale });
    const factory = rendered.canvasFactory as {
      create(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
    };
    const { canvas, context } = factory.create(viewport.width, viewport.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const { data } = context.getImageData(rect.x * scale, (800 - rect.y - rect.height) * scale, width * scale, height * scale);
    const auditBand = 10 * scale;
    let signaturePixels = 0;
    let inkInBand = 0;
    for (let i = 0; i < data.length; i += 4) {
      const inBand = Math.floor(i / (4 * width * scale)) >= height * scale - auditBand;
      const darkInk = data[i] < 75 && data[i + 1] < 75 && data[i + 2] < 75;
      if (darkInk && inBand) inkInBand += 1;
      if (darkInk && !inBand) signaturePixels += 1;
    }
    const below = context.getImageData(rect.x * scale, (800 - rect.y) * scale, 240 * scale, 13 * scale).data;
    let markPixels = 0;
    for (let i = 0; i < below.length; i += 4) {
      if (below[i] < 125 && below[i + 1] < 130 && below[i + 2] < 140) markPixels += 1;
    }
    expect(signaturePixels).toBeGreaterThan(20);
    expect(markPixels).toBeGreaterThan(20);
    expect(inkInBand).toBe(0);
  } finally {
    await rendered.loadingTask.destroy();
  }
});
