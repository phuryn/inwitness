// @vitest-environment node
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFStream, PDFString, StandardFonts } from "pdf-lib";
import { type Canvas, createCanvas } from "@napi-rs/canvas";
import { describe, expect, it, vi } from "vitest";
import { renderPreviews } from "@/lib/agreement-markdown/previews";
import { checkRenderedPdf } from "@/lib/agreement-markdown/rendered-pdf";
import type { ExpectedField } from "@/lib/agreement-markdown";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";

const signature: ExpectedField = {
  id: "sign", type: "signature", role: "signer", label: "Signature", required: true,
  size: "md", cssWidth: 264, cssHeight: 60,
};
const second = { ...signature, id: "second" };
const a4 = [594.95996, 841.91998] as const;
const printBox = [50, 180, 248, 225];
const annots = PDFName.of("Annots");

async function fixture(pageCount = 1) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) pdf.addPage([...a4]);
  return pdf;
}

function link(pdf: PDFDocument, {
  id = signature.id, page = 1, box = printBox, uri, hex = false, indirect = true,
}: { id?: string; page?: number; box?: number[]; uri?: string; hex?: boolean; indirect?: boolean } = {}) {
  const node = pdf.getPage(page - 1).node;
  const annotations = node.Annots() ?? pdf.context.obj([]);
  const address = uri ?? `https://field.invalid/${id}`;
  const annotation = pdf.context.obj({
    Type: "Annot", Subtype: "Link", Rect: box,
    A: { S: "URI", URI: hex ? PDFHexString.fromText(address) : PDFString.of(address) },
  });
  annotations.push(indirect ? pdf.context.register(annotation) : annotation);
  if (!node.has(annots)) node.set(annots, indirect ? pdf.context.register(annotations) : annotations);
}

async function check(pdf: PDFDocument, fields = [signature]) {
  return checkRenderedPdf(await pdf.save({ addDefaultPage: false }), fields);
}

function streams(pdf: PDFDocument) {
  return pdf.getPages().map((page) => {
    const content = page.node.Contents();
    const entries = content instanceof PDFArray ? content.asArray() : [content];
    return entries.map((entry) => pdf.context.lookup(entry, PDFStream).getContents());
  });
}

describe("rendered PDF validation", () => {
  it("keeps coordinates in bottom-left points, actual A4 sizes, field order and raw page streams", async () => {
    const pdf = await fixture(2);
    for (const page of pdf.getPages()) page.drawText("Agreement content", { x: 45, y: 740 });
    link(pdf, { id: second.id, page: 2, hex: true, indirect: false });
    link(pdf, { page: 1 });
    const original = await PDFDocument.load(await pdf.save());
    const result = await check(pdf, [signature, second]);
    expect(result).toMatchObject({
      ok: true, issues: [], pages: Array.from({ length: 2 }, () => ({ width: a4[0], height: a4[1] })),
      fields: [
        { ...signature, rect: { page: 1, x: 50, y: 180, width: 198, height: 45 } },
        { ...second, rect: { page: 2, x: 50, y: 180, width: 198, height: 45 } },
      ],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    const reopened = await PDFDocument.load(result.pdf);
    expect(reopened.getPageCount()).toBe(2);
    expect(reopened.getPages().map(({ node }) => node.has(annots))).toEqual([false, false]);
    expect(reopened.context.enumerateIndirectObjects().filter(([, object]) =>
      object instanceof PDFDict && object.lookup(PDFName.of("Subtype")) === PDFName.of("Link"),
    )).toEqual([]);
    expect(streams(reopened)).toEqual(streams(original));
  });

  it("reports a missing anchor", async () => {
    expect(await check(await fixture())).toMatchObject({ ok: false, issues: [{ code: "FIELD_MISSING" }] });
  });

  it.each([{ id: "extra" }, { uri: "https://example.test/other" }])("reports an unexpected link %j", async (options) => {
    const pdf = await fixture();
    link(pdf);
    link(pdf, options);
    expect(await check(pdf)).toMatchObject({ ok: false, issues: [{ code: "UNEXPECTED_FIELD" }] });
  });

  it.each([1, 2])("rejects a second rectangle on page %i for the same field", async (page) => {
    const pdf = await fixture(2);
    link(pdf);
    link(pdf, { page });
    expect(await check(pdf)).toMatchObject({
      ok: false, issues: [{ code: "FIELD_SPLIT_ACROSS_PAGE", message: expect.stringMatching(/:::keep-together.*shorter table.*\[\[page-break\]\]/) }],
    });
  });

  it.each([[397, 180, 595, 225], [50, -1, 248, 44], [50, 180, 50, 225], [50, 180, 248]])(
    "rejects an invalid or out-of-bounds rectangle %j %j %j %j",
    async (...box) => {
      const pdf = await fixture();
      link(pdf, { box });
      expect(await check(pdf)).toMatchObject({ ok: false, issues: [{ code: "FIELD_OUT_OF_BOUNDS" }] });
    },
  );

  it.each([[50, 180, 247.49, 225], [50, 180, 248, 224.49], [50, 180, 248.51, 225]])(
    "rejects a dimension outside tolerance (%j %j %j %j)",
    async (...box) => {
      const pdf = await fixture();
      link(pdf, { box });
      expect(await check(pdf)).toMatchObject({
        ok: false, issues: [{ code: "FIELD_CLIPPED", message: expect.stringContaining("smaller size or a wider column") }],
      });
    },
  );

  it("accepts exactly 0.5 pt of deviation", async () => {
    const pdf = await fixture();
    link(pdf, { box: [50, 180, 247.5, 225.5] });
    expect(await check(pdf)).toMatchObject({ ok: true, issues: [] });
  });

  it("rejects a rectangle below the app minimum even inside the tolerance", async () => {
    const pdf = await fixture();
    link(pdf, { box: [50, 180, 145.75, 208] });
    expect(await check(pdf, [{ ...signature, cssWidth: 128, cssHeight: 28 / 0.75 }])).toMatchObject({
      ok: false, issues: [{ code: "FIELD_TOO_SMALL" }],
    });
  });

  it("reports overlapping fields on the same page", async () => {
    const pdf = await fixture();
    link(pdf);
    link(pdf, { id: second.id, box: [247, 180, 445, 225] });
    expect(await check(pdf, [signature, second])).toMatchObject({ ok: false, issues: [{ code: "FIELD_OVERLAP" }] });
  });

  it("allows touching edges", async () => {
    const pdf = await fixture();
    link(pdf);
    link(pdf, { id: second.id, box: [248, 180, 446, 225] });
    expect(await check(pdf, [signature, second])).toMatchObject({ ok: true, issues: [] });
  });

  it.each(["label", "body", "optional", "single page", "multiple fields"] as const)(
    "checks for an orphaned signature with %s", async (scenario) => {
      const page = scenario === "single page" ? 1 : 2;
      const pdf = await fixture(page);
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      pdf.getPage(page - 1).drawText("Signature", { x: 50, y: 797, size: 8.25, font });
      if (scenario === "body") {
        pdf.getPage(page - 1).drawText("Agreement text", { x: 50, y: 805, size: 12, font });
      }
      link(pdf, { page, box: [50, 747, 248, 792] });
      if (scenario === "multiple fields") link(pdf, { page, id: second.id });
      const field = { ...signature, required: scenario !== "optional" };
      expect(await check(pdf, scenario === "multiple fields" ? [field, second] : [field])).toMatchObject({
        ok: true, issues: scenario === "label" ? [{ code: "SIGNATURE_ALONE_ON_LAST_PAGE", severity: "warning" }] : [],
      });
    },
  );

  it("rejects a non-link page annotation instead of returning an annotated PDF", async () => {
    const pdf = await fixture();
    link(pdf);
    pdf.getPage(0).node.Annots()!.push(pdf.context.obj({ Subtype: "Text", Rect: printBox }));
    expect(await check(pdf)).toMatchObject({ ok: false, issues: [{ code: "PDF_INVALID" }] });
  });

  it("rejects empty, unreadable and encrypted PDFs", async () => {
    const encrypted = await fixture();
    encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: "Standard" }));
    const empty = await fixture(0);
    for (const bytes of [await encrypted.save(), await empty.save({ addDefaultPage: false }), new Uint8Array()]) {
      expect(await checkRenderedPdf(bytes, [])).toMatchObject({ ok: false, issues: [{ code: "PDF_INVALID" }] });
    }
  });

  it("enforces upload byte and page limits", async () => {
    expect(await checkRenderedPdf(new Uint8Array(MAX_UPLOAD_BYTES + 1), [])).toMatchObject({
      ok: false, issues: [{ code: "PDF_TOO_LARGE" }],
    });
    expect(await check(await fixture(MAX_PDF_PAGES + 1), [])).toMatchObject({
      ok: false, issues: [{ code: "PDF_PAGE_LIMIT" }],
    });
  });
});

it("renders the first three PDF pages as PNGs and accepts custom preview options", async () => {
  const pdf = await fixture(4);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, page] of pdf.getPages().entries()) page.drawText(`Page ${index + 1}`, { x: 30, y: 700, font });
  const bytes = await pdf.save();
  const images = await renderPreviews(bytes);
  expect(images.map(({ page, width, height }) => ({ page, width, height }))).toEqual(
    [1, 2, 3].map((page) => ({ page, width: 816, height: 1155 })),
  );
  const [image] = await renderPreviews(bytes, { pages: 1, width: 320 });
  expect(image).toMatchObject({ page: 1, width: 320, height: 453 });
  expect(image.png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(image.png.readUInt32BE(16)).toBe(320);
  expect(image.png.readUInt32BE(20)).toBe(453);
});

it("encodes previews asynchronously with identical PNG bytes", async () => {
  const pdf = await fixture(1);
  pdf.getPage(0).drawRectangle({ x: 5, y: 6, width: 20, height: 60 });
  const prototype = Object.getPrototypeOf(createCanvas(1, 1));
  const encode = prototype.encode;
  let expected: Buffer | undefined;
  const asyncPng = vi.spyOn(prototype, "encode").mockImplementation(function (this: Canvas, format) {
    expected = this.toBuffer("image/png");
    return encode.call(this, format);
  });
  try {
    const [image] = await renderPreviews(await pdf.save(), { width: 100 });
    expect(asyncPng).toHaveBeenCalledExactlyOnceWith("png");
    expect(image.png).toEqual(expected);
  } finally { asyncPng.mockRestore(); }
});
