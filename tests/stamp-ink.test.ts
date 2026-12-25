// @vitest-environment node

import { PDFDocument } from "pdf-lib";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";
import { stampAgreementPdf } from "@/lib/pdf/stamp";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { readOutlineFont } from "@/lib/pdf/signature-layout";
import { createStandaloneSigningSeeds } from "@/lib/data/sample/fixtures";
import { signatureFieldBand } from "@/lib/pdf/fit";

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
    const auditBand = signatureFieldBand(height) * scale;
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
    const page = await (await task.promise).getPage(2);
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
  } finally { await task.destroy(); }
});
