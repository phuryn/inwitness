// @vitest-environment node
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { degrees, PDFDocument, StandardFonts } from "pdf-lib";
import { expect, it } from "vitest";
import { validateSend } from "@/lib/data/real/draft-validation";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { planProofMarks, visualPage } from "@/lib/pdf/proof-marks";
import { MIN_SIGNATURE_PROOF_SIZE_PT } from "@/lib/pdf/signature-layout";
import { stampAgreementPdf } from "@/lib/pdf/stamp";

const code = "AGR-7K2M-94QX";
const text = "Signed with Inwitness · AGR-7K2M-94QX · 4 Dec 2026, 09:14";
const name = "Zofia Łęcka-Źróbek";

it("passes sender value rectangles to the proof mark planner on their own pages", async () => {
  const source = await PDFDocument.create();
  source.addPage([420, 300]);
  source.addPage([420, 300]);
  const value = { page: 1, x: 0, y: 0, width: 420, height: 24 };
  const agreement = { code, fields: [], signers: [], senderValueRects: [value] };
  const bytes = await stampAgreementPdf(await source.save(), agreement, createNodePdfStampFontLoader());
  const task = getDocument({ data: bytes, useSystemFonts: false });
  try {
    const pdf = await task.promise;
    for (const page of [1, 2]) {
      const { items } = await (await pdf.getPage(page)).getTextContent();
      const footer = items.find((item) => "str" in item && item.str.endsWith(`Page ${page} of 2`));
      if (!footer || !("str" in footer)) throw new Error("Missing footer");
      if (page === 1) expect(footer.transform[5]).toBeGreaterThan(value.height);
      else expect(footer.transform[5]).toBeLessThan(12);
      expect(footer.height).toBeCloseTo(6.5);
    }
  } finally { await task.destroy(); }
});

it("stamps the dated proof mark and footer when filled fields occupy the entire slip", async () => {
  const source = await PDFDocument.create();
  const size = { width: 120, height: 60 };
  source.addPage([size.width, size.height]);
  const signer = {
    id: "s1", name: "Anna Nowak", email: "anna@example.test", initials: "AN", colorSlot: 1 as const,
    isOrgMember: true, status: "signed" as const, signedAt: "2026-12-04T08:14:00Z", adoptedStyle: "print" as const,
  };
  const fields = [
    { id: "f1", type: "signature" as const, signerId: signer.id, required: true,
      rect: { page: 1, x: 0, y: 30, width: 120, height: 30 }, value: signer.name },
    { id: "f2", type: "text" as const, signerId: signer.id, required: true,
      rect: { page: 1, x: 0, y: 0, width: 120, height: 30 }, value: "Approved" },
  ];
  const agreement = { code, fields, signers: [signer], copyRecipients: [] };
  expect(validateSend(agreement, [size])).toBeNull();

  const bytes = await stampAgreementPdf(await source.save(), agreement, createNodePdfStampFontLoader());
  const task = getDocument({ data: bytes, useSystemFonts: false });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const items = (await page.getTextContent()).items.filter((item) => "str" in item);
    expect(items.map(({ str }) => str)).toEqual(expect.arrayContaining([signer.name, "Approved"]));
    const proof = items.filter(({ str, transform }) => str.trim() && str !== signer.name &&
      str !== "Approved" && !str.includes("Page") && transform[5] > 30 && transform[5] < 48);
    expect(proof.map(({ str }) => str).filter(Boolean).join(" ")).toBe(text);
    expect(proof.every(({ height }) => height >= MIN_SIGNATURE_PROOF_SIZE_PT)).toBe(true);
    const footer = items.find(({ str }) => str === `Signed with Inwitness · ${code} · Page 1 of 1`);
    expect(footer).toBeDefined();
    expect(footer!.height).toBeGreaterThan(0);
  } finally { await task.destroy(); }
});

it.each([0, 90, 180, 270])("writes extractable marks and a visual-bottom footer with /Rotate %d and an offset CropBox", async (angle) => {
  const source = await PDFDocument.create();
  const page = source.addPage([680, 450]); // Landscape media.
  page.setCropBox(22, 38, 608, 362);
  page.setRotation(degrees(angle));
  const view = visualPage(page);
  const visual = { x: 12, y: 30, width: 190, height: 45 };
  const start = view.drawPoint(visual.x, visual.y);
  const end = view.drawPoint(visual.x + visual.width, visual.y + visual.height);
  const fields = [
    { id: "s1", type: "signature" as const, signerId: "s1", required: true,
      rect: { page: 1, x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
        width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) }, value: name },
  ];
  const bytes = await stampAgreementPdf(await source.save(), {
    code, fields, signers: fields.map(({ signerId }) => ({ id: signerId, signedAt: "2026-12-04T08:14:00Z" })),
  }, createNodePdfStampFontLoader());
  const task = getDocument({ data: bytes, useSystemFonts: false });
  try {
    const pdf = await task.promise;
    const printed = await pdf.getPage(1);
    const viewport = printed.getViewport({ scale: 1 });
    const extracted = (await printed.getTextContent()).items.filter((item) => "str" in item);
    const proof = extracted.find(({ str }) => str === text)!;
    const signature = extracted.find(({ str }) => str === name)!;
    expect(proof).toBeDefined();
    expect(signature).toBeDefined();
    const [markX, markY] = viewport.convertToViewportPoint(proof.transform[4], proof.transform[5]);
    const [endX, endY] = viewport.convertToViewportPoint(proof.transform[4] + proof.transform[0],
      proof.transform[5] + proof.transform[1]);
    expect(endX).toBeGreaterThan(markX);
    expect(endY).toBeCloseTo(markY);
    expect(markX).toBeCloseTo(visual.x + 4, 0);
    expect(markX + proof.width).toBeLessThan(visual.x + visual.width);
    expect(viewport.height - markY).toBeGreaterThan(visual.y);
    expect(viewport.height - markY).toBeLessThan(visual.y + 10);
    expect(proof.height).toBeCloseTo(7.5);
    const [, signatureY] = viewport.convertToViewportPoint(signature.transform[4], signature.transform[5]);
    expect(signatureY).toBeLessThan(markY);
    const footer = extracted.find(({ str }) => str === `Signed with Inwitness · ${code} · Page 1 of 1`)!;
    expect(footer).toBeDefined();
    const [x, y] = viewport.convertToViewportPoint(footer.transform[4], footer.transform[5]);
    expect(x).toBeGreaterThan(0);
    expect(x + footer.width / 2).toBeCloseTo(viewport.width / 2);
    expect(viewport.height - y).toBeGreaterThan(0);
    expect(viewport.height - y).toBeLessThan(12);
    expect(footer.height).toBeCloseTo(6.5);
  } finally { await task.destroy(); }
});

it("keeps the full wording outside a legacy field that is too small for the floor", async () => {
  const source = await PDFDocument.create();
  source.addPage([420, 300]);
  const rect = { page: 1, x: 30, y: 120, width: 48, height: 12 };
  const bytes = await stampAgreementPdf(await source.save(), {
    code,
    fields: [{ id: "initials", type: "initials", signerId: "s1", required: true, rect, value: "ZA" }],
    signers: [{ id: "s1", signedAt: "2026-12-04T08:14:00Z" }],
  }, createNodePdfStampFontLoader());
  const task = getDocument({ data: bytes, useSystemFonts: false });
  try {
    const page = await (await task.promise).getPage(1);
    const extracted = (await page.getTextContent()).items.filter((item) => "str" in item);
    const proof = extracted.find(({ str }) => str === text)!;
    expect(proof).toBeDefined();
    expect(proof.height).toBeCloseTo(MIN_SIGNATURE_PROOF_SIZE_PT);
    expect(proof.transform[5] + proof.height).toBeLessThan(rect.y);
    expect(extracted.find(({ str }) => str === "ZA")?.transform[5]).toBeGreaterThan(rect.y);
  } finally { await task.destroy(); }
});

it("prints the undated audit mark inside an unsigned field", async () => {
  const source = await PDFDocument.create();
  source.addPage([420, 300]);
  const rect = { page: 1, x: 30, y: 120, width: 196, height: 44 };
  const bytes = await stampAgreementPdf(await source.save(), {
    code,
    fields: [{ id: "signature", type: "signature", signerId: "s1", required: true, rect, value: name }],
    signers: [{ id: "s1" }],
  }, createNodePdfStampFontLoader());
  const task = getDocument({ data: bytes, useSystemFonts: false });
  try {
    const page = await (await task.promise).getPage(1);
    const items = (await page.getTextContent()).items.filter((item) => "str" in item);
    const proof = items.find(({ str }) => str === `Signed with Inwitness · ${code}`)!;
    expect(proof).toBeDefined();
    expect(proof.height).toBeCloseTo(7.5);
    expect(proof.transform[4]).toBeCloseTo(rect.x + 4, 0);
    expect(proof.transform[5]).toBeGreaterThan(rect.y);
    expect(proof.transform[5]).toBeLessThan(rect.y + 10);
  } finally { await task.destroy(); }
});

it("keeps closely placed marks inside the edge and clear of all signature ink and other marks", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([360, 250]);
  page.setCropBox(20, 32, 305, 186);
  page.setRotation(degrees(90));
  const view = visualPage(page);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const stamps = [
    { x: 0, y: 0, width: 53, height: 58 },
    { x: 0, y: 65, width: 61, height: 37 },
    { x: 90, y: 220, width: 80, height: 81 },
    { x: 92, y: 190, width: 80, height: 25 },
  ];
  const [footer, ...placements] = planProofMarks(view, font, "Page 1 of 1", stamps.map((rect) => ({ rect, text })), stamps);
  expect(footer.box.y).toBe(2);
  const boxes = [footer, ...placements].map(({ box }) => box);
  for (const [i, box] of boxes.entries()) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
    for (const other of [...stamps, ...boxes.slice(0, i)]) {
      expect(box.x + box.width <= other.x || other.x + other.width <= box.x ||
        box.y + box.height <= other.y || other.y + other.height <= box.y).toBe(true);
    }
  }
});
