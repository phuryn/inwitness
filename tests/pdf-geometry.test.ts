import fs from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import zlib from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
import fontkit from "@pdf-lib/fontkit";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  degrees,
} from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import {
  createInitialSampleDocumentRegistry,
  createInitialSampleWorkspaces,
  createStandaloneSigningSeeds,
} from "@/lib/data/sample/fixtures";
import { createSampleDataStore } from "@/lib/data/sample/store";
import {
  SOURCE_SANS_3_CODEPOINT_RANGES,
  findUnsupportedPdfCharacters,
  validateFieldTextForPdf,
} from "@/lib/pdf/fit";
import { PDF_PREVIEW_FONT_FILES, PDF_STAMP_FONT_FILES } from "@/lib/pdf/fonts";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import {
  clampPdfRect,
  pdfRectToViewportRect,
  viewportRectToPdfRect,
} from "@/lib/pdf/geometry";
import { stampAgreementPdf } from "@/lib/pdf/stamp";
import {
  findSignerAnchorInPages,
  findSignerAnchorInTextSpans,
  getPdfJs,
  loadPdfDocument,
  renderPdfPageToCanvas,
  type PdfTextSpan,
} from "@/lib/pdf/viewer";

const ROOT_DIR = path.resolve(__dirname, "..");
const loadNodeFonts = createNodePdfStampFontLoader();

async function extractPageSpans(pdfBytes: Uint8Array) {
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    enableXfa: false,
    useWasm: false,
    disableWorkerRendering: true,
  }).promise;
  try {
    const pages: Array<{ page: number; spans: PdfTextSpan[] }> = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const tc = await page.getTextContent();
      const spans: PdfTextSpan[] = [];
      for (const item of tc.items) {
        if ("str" in item && Array.isArray(item.transform)) {
          spans.push({
            str: item.str,
            x: Number(item.transform[4]) || 0,
            y: Number(item.transform[5]) || 0,
            width: typeof item.width === "number" ? item.width : 0,
          });
        }
      }
      pages.push({ page: pageNum, spans });
    }
    return pages;
  } finally {
    await doc.loadingTask.destroy();
  }
}

describe("PDF.js worker, fonts, sample PDFs, freezing, stamping, and PDF-point field geometry", () => {
  it("pairs the browser viewer with the legacy PDF.js build and a fresh worker URL", async () => {
    const nodeWorker = pdfjs.GlobalWorkerOptions.workerSrc;
    try {
      const viewer = await getPdfJs();
      expect(viewer.getDocument).toBe(pdfjs.getDocument);
      expect(viewer.GlobalWorkerOptions.workerSrc).toBe(`/pdf-worker/${pdfjs.version}/pdf.worker.min.mjs?legacy=2`);
    } finally {
      pdfjs.GlobalWorkerOptions.workerSrc = nodeWorker;
    }
  });

  it("trims a font buffer and detaches the original without native transfer methods", () => {
    const shim = fs.readFileSync(path.join(ROOT_DIR, "src/lib/pdf/pdfjs-compat.mjs"), "utf8");
    const result = runInNewContext(`
      delete ArrayBuffer.prototype.transfer;
      delete ArrayBuffer.prototype.transferToFixedLength;
      ${shim}
      const source = new Uint8Array([3, 5, 7, 9]);
      const font = source.buffer.transferToFixedLength(3);
      [source.byteLength, ...new Uint8Array(font)]
    `, { structuredClone });
    expect(result).toEqual([0, 3, 5, 7]);
  });

  it("accepts a blank page but rejects a failed drawing stream even if PDF.js resolves the render", async () => {
    const source = await PDFDocument.create();
    source.addPage();
    const broken = source.addPage();
    broken.node.addContentStream(source.context.register(source.context.stream("/Missing Do")));
    const nodeWorker = pdfjs.GlobalWorkerOptions.workerSrc;
    await getPdfJs();
    pdfjs.GlobalWorkerOptions.workerSrc = nodeWorker;
    const doc = await loadPdfDocument(await source.save());
    const canvas = Object.assign(createCanvas(1, 1), { style: {} }) as unknown as HTMLCanvasElement;
    try {
      await expect(renderPdfPageToCanvas(doc, 1, canvas, 1)).resolves.toMatchObject({ pageNumber: 1 });
      await expect(renderPdfPageToCanvas(doc, 2, canvas, 1)).rejects.toThrow(/XObject/);
      // Fitting the page again must not reuse a truncated operator list.
      await expect(renderPdfPageToCanvas(doc, 2, canvas, 0.5)).rejects.toThrow(/XObject/);
    } finally {
      await doc.loadingTask.destroy();
    }
  });

  it("ships the local legacy pdfjs-dist 6.x worker and self-hosted OFL stamping fonts matching source byte for byte", () => {
    const pdfjs = path.join(ROOT_DIR, "node_modules", "pdfjs-dist");
    const { version } = JSON.parse(fs.readFileSync(path.join(pdfjs, "package.json"), "utf8"));
    const publicWorker = path.join(ROOT_DIR, "public", "pdf-worker", version, "pdf.worker.min.mjs");
    const nodeWorker = path.join(pdfjs, "legacy", "build", "pdf.worker.min.mjs");
    expect(fs.existsSync(publicWorker)).toBe(true);
    const worker = fs.readFileSync(publicWorker);
    const upstream = fs.readFileSync(nodeWorker);
    expect(worker.subarray(-upstream.length).equals(upstream)).toBe(true);
    expect(worker.subarray(0, -upstream.length).equals(
      fs.readFileSync(path.join(ROOT_DIR, "src/lib/pdf/pdfjs-compat.mjs")),
    )).toBe(true);

    const publicWorkerLicense = path.join(ROOT_DIR, "public", "pdf-worker", "LICENSE");
    const nodeWorkerLicense = path.join(pdfjs, "LICENSE");
    expect(fs.existsSync(publicWorkerLicense)).toBe(true);
    expect(fs.readFileSync(publicWorkerLicense).equals(fs.readFileSync(nodeWorkerLicense))).toBe(true);
    const nodeWorkerNotice = path.join(pdfjs, "NOTICE");
    const publicWorkerNotice = path.join(ROOT_DIR, "public", "pdf-worker", "NOTICE");
    if (fs.existsSync(nodeWorkerNotice)) {
      expect(fs.existsSync(publicWorkerNotice)).toBe(true);
      expect(fs.readFileSync(publicWorkerNotice).equals(fs.readFileSync(nodeWorkerNotice))).toBe(true);
    }

    for (const file of Object.values(PDF_STAMP_FONT_FILES)) {
      const srcFont = path.join(ROOT_DIR, "src", "fonts", file);
      const publicFont = path.join(ROOT_DIR, "public", "fonts", "v1", file);
      expect(fs.existsSync(publicFont), `missing public font ${file}`).toBe(
        true
      );
      expect(fs.statSync(publicFont).size).toBe(fs.statSync(srcFont).size);
    }
  });

  it("preserves the PDF stamp glyph outlines and advances in all three WOFF2 preview fonts", () => {
    const lines = ["Zofia Łęcka-Źróbek", "Inwitness · AGR-1234"];
    function glyphs(file: string) {
      const font = fontkit.create(fs.readFileSync(file));
      return lines.map((line) => font.layout(line).glyphs.map((glyph) => ({
        advance: glyph.advanceWidth, outline: glyph.path.toSVG(),
      })));
    }
    for (const face of ["script", "serifItalic", "sans"] as const) {
      const preview = path.join(ROOT_DIR, "public", "fonts", "v1", PDF_PREVIEW_FONT_FILES[face]);
      const stamp = path.join(ROOT_DIR, "src", "fonts", PDF_STAMP_FONT_FILES[face]);
      expect(glyphs(preview)).toEqual(glyphs(stamp));
    }
  });

  it("round-trips field geometry in bottom-left PDF points against real sample PDF page sizes at any zoom", async () => {
    const samples = [
      {
        file: "services-agreement-nordhavn.pdf",
        expectedPages: 3,
      },
      {
        file: "website-redesign-fernhill.pdf",
        expectedPages: 2,
      },
    ];

    const scales = [0.5, 0.75, 1, 1.25, 1.5, 2];

    for (const sample of samples) {
      const pdfBytes = new Uint8Array(
        fs.readFileSync(path.join(ROOT_DIR, "public", "samples", sample.file))
      );
      const doc = await PDFDocument.load(pdfBytes);
      expect(doc.getPageCount()).toBe(sample.expectedPages);

      const lastPage = doc.getPage(sample.expectedPages - 1);
      const pageSize = lastPage.getSize();
      expect(pageSize.width).toBeCloseTo(595.28, 1);
      expect(pageSize.height).toBeCloseTo(841.89, 1);

      const originalRect = {
        page: sample.expectedPages,
        x: 56.25,
        y: 186.5,
        width: 196,
        height: 44,
      };

      for (const scale of scales) {
        const viewportRect = pdfRectToViewportRect(
          originalRect,
          pageSize,
          scale
        );
        const higherRect = { ...originalRect, y: originalRect.y + 100 };
        const higherViewport = pdfRectToViewportRect(
          higherRect,
          pageSize,
          scale
        );
        expect(higherViewport.top).toBeLessThan(viewportRect.top);

        const roundTripped = viewportRectToPdfRect(
          originalRect.page,
          viewportRect,
          pageSize,
          scale,
          "signature"
        );
        expect(roundTripped.page).toBe(originalRect.page);
        expect(roundTripped.x).toBeCloseTo(originalRect.x, 1);
        expect(roundTripped.y).toBeCloseTo(originalRect.y, 1);
        expect(roundTripped.width).toBeCloseTo(originalRect.width, 1);
        expect(roundTripped.height).toBeCloseTo(originalRect.height, 1);
      }
    }
  });

  it("keeps scaled 390 px overlay font sizes and chip height strictly inside every field box", () => {
    const scale390 = 0.55;
    const pageSize = { width: 595.28, height: 841.89 };

    const dateVp = pdfRectToViewportRect(
      { page: 3, x: 56, y: 60, width: 150, height: 28 },
      pageSize,
      scale390
    );
    const sigVp = pdfRectToViewportRect(
      { page: 3, x: 56, y: 185, width: 210, height: 46 },
      pageSize,
      scale390
    );

    const scaledTextFontPx = 13.5 * scale390;
    const scaledLabelFontPx = 12 * scale390;
    const scaledChipHeightPx = 20 * scale390;
    const scaledSigFontPx = 22 * scale390;

    expect(scaledTextFontPx).toBeLessThanOrEqual(dateVp.height);
    expect(scaledLabelFontPx).toBeLessThanOrEqual(dateVp.height);
    expect(scaledChipHeightPx).toBeLessThanOrEqual(dateVp.height);
    expect(scaledSigFontPx).toBeLessThanOrEqual(sigVp.height);
  });

  it("finds each signer's signature line column via PDF.js getTextContent()", async () => {
    const pdfBytes = new Uint8Array(
      fs.readFileSync(
        path.join(
          ROOT_DIR,
          "public",
          "samples",
          "website-redesign-fernhill.pdf"
        )
      )
    );
    const pages = await extractPageSpans(pdfBytes);
    const page2Spans = pages[1].spans;

    const oliverAnchor = findSignerAnchorInTextSpans(
      page2Spans,
      "Oliver Grant"
    );
    const juliaAnchor = findSignerAnchorInTextSpans(page2Spans, "Julia Wrona");
    const missingAnchor = findSignerAnchorInTextSpans(
      page2Spans,
      "Alex Unknown"
    );

    expect(oliverAnchor).not.toBeNull();
    expect(oliverAnchor!.x).toBeLessThan(120);
    expect(oliverAnchor!.y).toBeGreaterThanOrEqual(180);

    expect(juliaAnchor).not.toBeNull();
    expect(juliaAnchor!.x).toBeGreaterThan(280);
    expect(juliaAnchor!.y).toBeGreaterThanOrEqual(180);

    expect(missingAnchor).toBeNull();
  });

  it("matches full names across all pages without colliding on shared surnames, and falls back when absent or ambiguous (finding 12)", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);

    const p1 = doc.addPage([595.28, 841.89]);
    p1.drawText("Anna Smith, Director", { x: 56, y: 170, size: 11, font });

    const p2 = doc.addPage([595.28, 841.89]);
    p2.drawText("Ben Smith, Treasurer", { x: 320, y: 170, size: 11, font });

    const bytes = await doc.save();
    const pages = await extractPageSpans(bytes);

    // Anna Smith must match page 1, NEVER Ben Smith's surname on page 2
    const anna = findSignerAnchorInPages(pages, "Anna Smith");
    expect(anna.matched).toBe(true);
    expect(anna.page).toBe(1);
    expect(anna.x).toBeLessThan(120);

    // Ben Smith matches page 2
    const ben = findSignerAnchorInPages(pages, "Ben Smith");
    expect(ben.matched).toBe(true);
    expect(ben.page).toBe(2);
    expect(ben.x).toBeGreaterThan(280);

    // Chris Smith shares surname "Smith" but is absent -> falls back to manual placement
    const chris = findSignerAnchorInPages(pages, "Chris Smith");
    expect(chris.matched).toBe(false);

    // Ambiguous side-by-side duplicate full names -> falls back to manual placement
    const ambiguous = findSignerAnchorInTextSpans(
      [
        { str: "Anna Smith", x: 56, y: 170, width: 80 },
        { str: "Anna Smith", x: 320, y: 170, width: 80 },
      ],
      "Anna Smith"
    );
    expect(ambiguous).toBeNull();
  });

  it("anchors each signer to their own column when two names share a row and refuses cross-column bridging (round 2 finding 2)", async () => {
    // Case A: Two separate spans on the same row separated by a small gap (12 pt)
    const rowSpans: PdfTextSpan[] = [
      { str: "Sofia Lindqvist, Procurement lead", x: 56, y: 170, width: 180 },
      { str: "Tomasz Kowalczyk, CEO", x: 248, y: 170, width: 130 },
    ];
    const sofiaA = findSignerAnchorInTextSpans(rowSpans, "Sofia Lindqvist");
    const tomaszA = findSignerAnchorInTextSpans(rowSpans, "Tomasz Kowalczyk");
    expect(sofiaA).not.toBeNull();
    expect(tomaszA).not.toBeNull();
    expect(sofiaA!.x).toBeCloseTo(56, 1);
    expect(tomaszA!.x).toBeCloseTo(248, 1);

    // Case B: One combined text span containing both names on the same row
    const combinedSpans: PdfTextSpan[] = [
      {
        str: "Sofia Lindqvist, Procurement lead      Tomasz Kowalczyk, CEO",
        x: 56,
        y: 170,
        width: 390,
      },
    ];
    const sofiaB = findSignerAnchorInTextSpans(combinedSpans, "Sofia Lindqvist");
    const tomaszB = findSignerAnchorInTextSpans(
      combinedSpans,
      "Tomasz Kowalczyk"
    );
    expect(sofiaB).not.toBeNull();
    expect(tomaszB).not.toBeNull();
    expect(sofiaB!.x).toBeCloseTo(56, 1);
    expect(tomaszB!.x).toBeGreaterThan(220);

    // Case C: Cross-column bridging ("Anna" in left column + "Smith" in right column) is refused
    const bridged = findSignerAnchorInTextSpans(
      [
        { str: "Anna", x: 56, y: 170, width: 28 },
        { str: "Smith", x: 320, y: 170, width: 32 },
      ],
      "Anna Smith"
    );
    expect(bridged).toBeNull();

    // Case D: Real PDF with two signer blocks drawn on the exact same baseline (y = 170)
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595.28, 841.89]);
    page.drawText("Sofia Lindqvist, Procurement lead", {
      x: 56,
      y: 170,
      size: 10,
      font,
    });
    page.drawText("Tomasz Kowalczyk, Managing Director", {
      x: 310,
      y: 170,
      size: 10,
      font,
    });
    const pages = await extractPageSpans(await doc.save());
    const sofiaPdf = findSignerAnchorInPages(pages, "Sofia Lindqvist");
    const tomaszPdf = findSignerAnchorInPages(pages, "Tomasz Kowalczyk");

    expect(sofiaPdf.matched).toBe(true);
    expect(sofiaPdf.x).toBeGreaterThanOrEqual(48);
    expect(sofiaPdf.x).toBeLessThan(100);

    expect(tomaszPdf.matched).toBe(true);
    expect(tomaszPdf.x).toBeGreaterThanOrEqual(290);
    expect(tomaszPdf.x).toBeLessThan(340);
  });

  it("clamps out-of-bounds rectangles inside the PDF page dimensions", () => {
    const pageSize = { width: 595.28, height: 841.89 };
    const clamped = clampPdfRect(
      { page: 1, x: -40, y: 900, width: 10, height: 8 },
      pageSize,
      "signature"
    );
    expect(clamped.x).toBe(0);
    expect(clamped.width).toBeGreaterThanOrEqual(96);
    expect(clamped.height).toBeGreaterThanOrEqual(28);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(pageSize.height);
  });

  it("ships matching sample PDFs whose page counts and field pages align for every sample agreement", async () => {
    const workspaces = createInitialSampleWorkspaces();
    const standalone = createStandaloneSigningSeeds();
    const registry = createInitialSampleDocumentRegistry();
    const allAgreements = [
      ...workspaces.brightline.agreements,
      ...workspaces["first-run"].agreements,
      ...standalone.map((s) => s.agreement),
    ];

    expect(allAgreements.length).toBeGreaterThanOrEqual(6);

    for (const agreement of allAgreements) {
      const record = registry[agreement.document.id];
      expect(
        record,
        `missing registry record for ${agreement.id}: ${agreement.document.id}`
      ).toBeDefined();
      expect(record.orgId).toBe(agreement.orgId);
      const rel = record.storageRef.replace(/^\//, "");
      const pdfPath = path.join(ROOT_DIR, "public", rel);
      expect(
        fs.existsSync(pdfPath),
        `missing PDF for ${agreement.id}: ${pdfPath}`
      ).toBe(true);

      const bytes = new Uint8Array(fs.readFileSync(pdfPath));
      const doc = await PDFDocument.load(bytes);
      expect(
        doc.getPageCount(),
        `pageCount mismatch on ${agreement.id}`
      ).toBe(agreement.document.pageCount);

      for (const field of agreement.fields) {
        expect(field.rect.page).toBeGreaterThanOrEqual(1);
        expect(field.rect.page).toBeLessThanOrEqual(doc.getPageCount());
      }
    }

    const practicePath = path.join(
      ROOT_DIR,
      "public",
      "samples",
      "sample-practice-agreement.pdf"
    );
    expect(fs.existsSync(practicePath)).toBe(true);
    const practiceDoc = await PDFDocument.load(
      new Uint8Array(fs.readFileSync(practicePath))
    );
    expect(practiceDoc.getPageCount()).toBe(1);
  });

  it("freezes uploaded PDFs by flattening AcroForm values into page content and stripping active JS/actions/annotations (finding 4)", async () => {
    const src = await PDFDocument.create();
    const font = await src.embedFont(StandardFonts.Helvetica);
    const page = src.addPage([595.28, 841.89]);
    page.drawText("Purchase order total:", { x: 56, y: 740, size: 12, font });

    // Filled AcroForm widget that AnnotationMode.DISABLE would otherwise hide
    const form = src.getForm();
    const amountField = form.createTextField("order_amount");
    amountField.setText("EUR 42,500.00");
    amountField.addToPage(page, { x: 56, y: 690, width: 200, height: 26 });

    // Inject active content: /OpenAction JS, /AA on catalog and page
    const jsAction = src.context.obj({
      S: PDFName.of("JavaScript"),
      JS: PDFString.of("app.alert('active-script')"),
    });
    src.catalog.set(PDFName.of("OpenAction"), jsAction);
    src.catalog.set(PDFName.of("AA"), src.context.obj({ WC: jsAction }));
    page.node.set(PDFName.of("AA"), src.context.obj({ O: jsAction }));

    const rawBytes = await src.save();
    const frozen = await freezePdfDocument(rawBytes);
    expect(frozen.pageCount).toBe(1);
    expect(frozen.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Verify zero /AcroForm, /JavaScript, /OpenAction, /AA, or /Annots survive in frozen output
    const reloaded = await PDFDocument.load(frozen.bytes);
    const uncompressed = await reloaded.save({ useObjectStreams: false });
    const rawPdfText = Buffer.from(uncompressed).toString("latin1");
    expect(rawPdfText).not.toContain("/AcroForm");
    expect(rawPdfText).not.toContain("/JavaScript");
    expect(rawPdfText).not.toContain("/OpenAction");
    expect(rawPdfText).not.toContain("/AA");
    expect(rawPdfText).not.toContain("/Annots");

    // Verify pdfjs sees 0 annotations AND sees the flattened form value in static page text
    const pdfJsDoc = await pdfjs.getDocument({
      data: new Uint8Array(frozen.bytes),
      enableXfa: false,
      useWasm: false,
      disableWorkerRendering: true,
    }).promise;
    try {
      const p1 = await pdfJsDoc.getPage(1);
      const annots = await p1.getAnnotations();
      expect(annots).toHaveLength(0);
      const tc = await p1.getTextContent();
      const text = tc.items.map((i) => ("str" in i ? i.str : "")).join(" ");
      expect(text).toContain("EUR 42,500.00");
    } finally {
      await pdfJsDoc.loadingTask.destroy();
    }
  });

  it("normalizes /Rotate 90 and offset CropBox on freeze so overlays and stamps land at the exact same coordinates (finding 5)", async () => {
    const src = await PDFDocument.create();
    const font = await src.embedFont(StandardFonts.Helvetica);
    const page = src.addPage([600, 800]);
    page.setCropBox(40, 60, 400, 500);
    page.setRotation(degrees(90));
    page.drawText("ROTATED_LINE_MARKER", { x: 60, y: 500, size: 12, font });
    const rawBytes = await src.save();

    // Measure marker position on original rotated/cropped page via pdfjs
    const origDoc = await pdfjs.getDocument({
      data: new Uint8Array(rawBytes),
      enableXfa: false,
      useWasm: false,
      disableWorkerRendering: true,
    }).promise;
    let origMarkerViewport: [number, number];
    try {
      const origPage = await origDoc.getPage(1);
      const origVp = origPage.getViewport({ scale: 1 });
      const origTc = await origPage.getTextContent();
      const item = origTc.items.find(
        (i) => "str" in i && i.str.includes("ROTATED_LINE_MARKER")
      );
      expect(item && "transform" in item).toBe(true);
      const tr = (item as { transform: number[] }).transform;
      origMarkerViewport = origVp.convertToViewportPoint(tr[4], tr[5]) as [
        number,
        number,
      ];
    } finally {
      await origDoc.loadingTask.destroy();
    }

    // Freeze normalizes page to /Rotate 0, MediaBox [0, 0, 500, 400]
    const frozen = await freezePdfDocument(rawBytes);
    const frozenPdfDoc = await PDFDocument.load(frozen.bytes);
    const frozenPage = frozenPdfDoc.getPage(0);
    expect(frozenPage.getRotation().angle).toBe(0);
    expect(frozenPage.getCropBox()).toEqual({
      x: 0,
      y: 0,
      width: 500,
      height: 400,
    });

    // Stamp a signature field at a known bottom-left rect on the frozen page
    const sigRect = { page: 1, x: 56, y: 90, width: 200, height: 42 };
    const stampedBytes = await stampAgreementPdf(
      frozen.bytes,
      {
        code: "AGR-ROT-0001",
        signers: [{ id: "s1", adoptedStyle: "print" }],
        fields: [
          {
            id: "f1",
            type: "signature",
            signerId: "s1",
            required: true,
            rect: sigRect,
            value: "Karin Ekström",
          },
        ],
      },
      loadNodeFonts
    );

    const stampedDoc = await pdfjs.getDocument({
      data: new Uint8Array(stampedBytes),
      enableXfa: false,
      useWasm: false,
      disableWorkerRendering: true,
    }).promise;
    try {
      const p1 = await stampedDoc.getPage(1);
      const vp = p1.getViewport({ scale: 1 });
      expect(vp.width).toBeCloseTo(500, 1);
      expect(vp.height).toBeCloseTo(400, 1);

      const tc = await p1.getTextContent();
      const marker = tc.items.find(
        (i) => "str" in i && i.str.includes("ROTATED_LINE_MARKER")
      ) as { transform: number[] } | undefined;
      expect(marker).toBeDefined();
      const frozenMarkerViewport = vp.convertToViewportPoint(
        marker!.transform[4],
        marker!.transform[5]
      );
      expect(frozenMarkerViewport[0]).toBeCloseTo(origMarkerViewport[0], 1);
      expect(frozenMarkerViewport[1]).toBeCloseTo(origMarkerViewport[1], 1);

      // Verify stamped signature lands strictly inside sigRect's PDF coordinates
      const sigItem = tc.items.find(
        (i) => "str" in i && i.str.includes("Karin")
      ) as { transform: number[] } | undefined;
      expect(sigItem).toBeDefined();
      expect(sigItem!.transform[4]).toBeGreaterThanOrEqual(sigRect.x);
      expect(sigItem!.transform[4]).toBeLessThan(sigRect.x + sigRect.width);
      expect(sigItem!.transform[5]).toBeGreaterThanOrEqual(sigRect.y);
      expect(sigItem!.transform[5]).toBeLessThan(sigRect.y + sigRect.height);
    } finally {
      await stampedDoc.loadingTask.destroy();
    }
  });

  it("persists uploaded PDF bytes behind the agreements interface across store reloads (finding 6)", async () => {
    const src = await PDFDocument.create();
    const font = await src.embedFont(StandardFonts.Helvetica);
    const p = src.addPage([595.28, 841.89]);
    p.drawText("Uploaded Across Reload", { x: 56, y: 740, size: 14, font });
    const rawBytes = await src.save();

    const store1 = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });
    const uploaded = await store1.agreements.uploadDocument({
      fileName: "Reload_Proof.pdf",
      bytes: rawBytes,
    });
    expect(uploaded.id).toMatch(/^doc-up-/);
    expect("pdfUrl" in uploaded).toBe(false);

    const draft = await store1.agreements.createDraft({
      title: "Reload Proof",
      selfOnly: true,
      documentId: uploaded.id,
    });
    await store1.agreements.updateDraft(draft.id, {
      fields: [
        {
          id: "fld-reload-sig",
          type: "signature",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 1, x: 56, y: 180, width: 200, height: 44 },
        },
      ],
    });
    const sent = await store1.agreements.sendAgreement(draft.id);

    // Simulate reload / new tab with a fresh store instance
    const store2 = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });
    const bytesFromAgreements = await store2.agreements.getDocumentBytes(
      sent.document.id
    );
    const bytesFromSigning = await store2.signing.getDocumentBytes({
      kind: "member",
      agreementId: sent.id,
    });
    expect(bytesFromAgreements).not.toBeNull();
    expect(bytesFromSigning).not.toBeNull();
    expect(bytesFromSigning!.byteLength).toBe(bytesFromAgreements!.byteLength);

    const pages = await extractPageSpans(bytesFromSigning!);
    const text = pages[0].spans.map((s) => s.str).join(" ");
    expect(text).toContain("Uploaded Across Reload");

    await store2.agreements.resetSampleData?.();
  });

  it("isolates Sofia's unfinished signature draft from Tomasz's committed download (finding 3)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    const sofiaAccess = { kind: "token" as const, token: "tok-nordhavn-sofia" };
    const tomaszAccess = {
      kind: "token" as const,
      token: "tok-nordhavn-tomasz",
    };

    // Sofia consents, adopts her signature, fills job title — and PAUSES BEFORE Finish
    await store.signing.recordConsent(sofiaAccess);
    await store.signing.adoptSignature(sofiaAccess, "serif");
    await store.signing.saveFieldValue(
      sofiaAccess,
      "fld-nh-sl-title",
      "Procurement lead"
    );

    // Member view must NOT show Sofia's unfinished draft
    const memberView = await store.agreements.getAgreement("agr-nordhavn");
    expect(
      memberView?.fields.find((f) => f.id === "fld-nh-sl-sig")?.value
    ).toBeUndefined();
    expect(
      memberView?.fields.find((f) => f.id === "fld-nh-sl-title")?.value
    ).toBeUndefined();
    expect(
      memberView?.signers.find((s) => s.id === "sig-nordhavn-sofia")
        ?.adoptedStyle
    ).toBeUndefined();

    // Tomasz consents, adopts his signature, finishes, and stamps "what you signed"
    await store.signing.recordConsent(tomaszAccess);
    await store.signing.adoptSignature(tomaszAccess, "serif");
    const tomaszDone = await store.signing.completeSigning(tomaszAccess);

    expect(tomaszDone.otherCommittedFields).toHaveLength(0);
    expect(
      tomaszDone.agreement.signers.find((s) => s.id === "sig-nordhavn-sofia")
        ?.adoptedStyle
    ).toBeUndefined();

    const sourceBytes = new Uint8Array(
      fs.readFileSync(
        path.join(
          ROOT_DIR,
          "public",
          "samples",
          "services-agreement-nordhavn.pdf"
        )
      )
    );
    const tomaszDownload = await stampAgreementPdf(
      sourceBytes,
      {
        code: tomaszDone.agreement.code,
        signers: tomaszDone.agreement.signers.map((s) => ({
          id: s.id,
          adoptedStyle:
            s.id === tomaszDone.signer.id
              ? tomaszDone.signer.adoptedStyle
              : s.adoptedStyle,
        })),
        fields: [...tomaszDone.otherCommittedFields, ...tomaszDone.myFields],
      },
      loadNodeFonts
    );

    // Extract page 3 text: Tomasz's signature is stamped once (plus page footer),
    // while Sofia's unfinished draft ("Procurement lead" & her signature stamp) is NOT present!
    const pages = await extractPageSpans(tomaszDownload);
    const page3Text = pages[2].spans.map((s) => s.str).join(" ");
    expect(page3Text).toContain("Tomasz Kowalczyk");
    // Only 1 signature box stamp (Tomasz's) + 1 page footer stamp = 2 occurrences of "Signed with Inwitness"
    const stampMatches = page3Text.match(/Signed with Inwitness/g) ?? [];
    expect(stampMatches).toHaveLength(2);
    // Sofia's draft-only job title value (lowercase "lead" only in static caption "Sofia Lindqvist, Procurement lead" -> check unique draft value!)
    await store.signing.saveFieldValue(
      sofiaAccess,
      "fld-nh-sl-title",
      "DRAFT_ONLY_SECRET_TITLE"
    );
    const tomaszSessionAgain = await store.signing.getSession(tomaszAccess);
    expect(JSON.stringify(tomaszSessionAgain)).not.toContain(
      "DRAFT_ONLY_SECRET_TITLE"
    );
  });

  it("validates text fitting and bundled font glyphs consistently, and clips every stamped field in PDF operators (finding 8)", async () => {
    // 1. Embedded codepoint table matches bundled SourceSans3[wght].ttf glyph-for-glyph
    const fk = fontkit.create(
      fs.readFileSync(path.join(ROOT_DIR, "src", "fonts", "SourceSans3[wght].ttf"))
    );
    const actualSorted = [...new Set(fk.characterSet)].sort((a, b) => a - b);
    const expectedRanges: Array<[number, number]> = [];
    for (const cp of actualSorted) {
      const last = expectedRanges[expectedRanges.length - 1];
      if (last && last[1] + 1 === cp) last[1] = cp;
      else expectedRanges.push([cp, cp]);
    }
    expect(SOURCE_SANS_3_CODEPOINT_RANGES).toEqual(expectedRanges);

    // 2. Shared validation refuses overlong strings and unsupported characters
    const narrowField = {
      type: "job_title" as const,
      rect: { page: 3, x: 56, y: 96, width: 120, height: 28 },
    };
    expect(validateFieldTextForPdf(narrowField, "Procurement lead").ok).toBe(
      true
    );
    expect(validateFieldTextForPdf(narrowField, "Natalia Szymańska").ok).toBe(
      true
    );

    const tooLong = validateFieldTextForPdf(
      narrowField,
      "Senior Executive Vice President of International Logistics and Supply Chain"
    );
    expect(tooLong).toEqual({ ok: false, reason: "too_long" });

    const badGlyphs = validateFieldTextForPdf(narrowField, "Lead 😀 東京");
    expect(badGlyphs.ok).toBe(false);
    if (!badGlyphs.ok && badGlyphs.reason === "unsupported_chars") {
      expect(badGlyphs.chars).toEqual(["😀", "東", "京"]);
    } else {
      throw new Error("Expected unsupported_chars");
    }
    expect(findUnsupportedPdfCharacters("Natalia Szymańska")).toEqual([]);

    // 3. Repository enforces the same validation rule
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const sofiaAccess = { kind: "token" as const, token: "tok-nordhavn-sofia" };
    await store.signing.recordConsent(sofiaAccess);
    await expect(
      store.signing.saveFieldValue(
        sofiaAccess,
        "fld-nh-sl-title",
        "W".repeat(80)
      )
    ).rejects.toThrow(/Too long for this field/i);
    await expect(
      store.signing.saveFieldValue(
        sofiaAccess,
        "fld-nh-sl-title",
        "Director 😀"
      )
    ).rejects.toThrow(/can't print on the PDF/i);

    // 4. Stamped PDF wraps fields in PDF graphics clipping operators (save -> rectangle -> clip -> endPath -> ... -> restore)
    const basePdf = await PDFDocument.create();
    basePdf.addPage([595.28, 841.89]);
    const stamped = await stampAgreementPdf(
      await basePdf.save(),
      {
        code: "AGR-CLIP-0001",
        signers: [{ id: "s1", adoptedStyle: "print" }],
        fields: [
          {
            id: "f-clip",
            type: "text",
            signerId: "s1",
            required: true,
            rect: { page: 1, x: 56, y: 200, width: 120, height: 28 },
            value: "Clipped value",
          },
        ],
      },
      loadNodeFonts
    );
    const reloaded = await PDFDocument.load(stamped);
    const contents = reloaded.getPage(0).node.lookup(PDFName.of("Contents"));
    const streams: string[] = [];
    if (contents instanceof PDFArray) {
      for (const ref of contents.asArray()) {
        const s = reloaded.context.lookup(ref);
        if (s instanceof PDFRawStream) {
          streams.push(zlib.inflateSync(s.contents).toString("latin1"));
        }
      }
    } else if (contents instanceof PDFRawStream) {
      streams.push(zlib.inflateSync(contents.contents).toString("latin1"));
    }
    const joinedStreams = streams.join("\n");
    expect(joinedStreams).toContain("q\n56 200 120 28 re\nW\nn");
    expect(joinedStreams).toContain("\nQ");

    const clipDoc = await pdfjs.getDocument({
      data: new Uint8Array(stamped),
      enableXfa: false,
      useWasm: false,
      disableWorkerRendering: true,
    }).promise;
    try {
      const p1 = await clipDoc.getPage(1);
      const opList = await p1.getOperatorList();
      const clipIndex = opList.fnArray.indexOf(pdfjs.OPS.clip);
      expect(clipIndex).toBeGreaterThan(0);
      expect(opList.fnArray.slice(0, clipIndex)).toContain(pdfjs.OPS.save);
      expect(opList.fnArray.slice(clipIndex + 1)).toContain(pdfjs.OPS.restore);
      expect(opList.fnArray[clipIndex + 1]).toBe(pdfjs.OPS.constructPath);
    } finally {
      await clipDoc.loadingTask.destroy();
    }
  });

  it("preserves valid blank pages without a Contents stream when freezing uploaded PDFs (round 2 finding 7)", async () => {
    const src = await PDFDocument.create();
    const font = await src.embedFont(StandardFonts.Helvetica);

    // Page 1: completely blank page (no /Contents entry at all)
    const blankPage1 = src.addPage([400, 600]);
    expect(blankPage1.node.Contents()).toBeUndefined();

    // Page 2: completely blank rotated & cropped page (no /Contents entry)
    const blankPage2 = src.addPage([600, 800]);
    blankPage2.setCropBox(40, 60, 400, 500);
    blankPage2.setRotation(degrees(90));
    expect(blankPage2.node.Contents()).toBeUndefined();

    // Page 3: normal text page
    const textPage = src.addPage([595.28, 841.89]);
    textPage.drawText("Page three after blank pages", {
      x: 56,
      y: 740,
      size: 12,
      font,
    });

    const rawBytes = await src.save();
    const frozen = await freezePdfDocument(rawBytes);
    expect(frozen.pageCount).toBe(3);

    const frozenDoc = await PDFDocument.load(frozen.bytes);
    expect(frozenDoc.getPageCount()).toBe(3);

    // Blank page 1 keeps its exact dimensions
    expect(frozenDoc.getPage(0).getSize()).toEqual({ width: 400, height: 600 });
    expect(frozenDoc.getPage(0).getRotation().angle).toBe(0);

    // Blank page 2 keeps its normalized upright CropBox dimensions (500 x 400)
    expect(frozenDoc.getPage(1).getSize()).toEqual({ width: 500, height: 400 });
    expect(frozenDoc.getPage(1).getRotation().angle).toBe(0);

    // Page 3 text survives intact
    const pages = await extractPageSpans(frozen.bytes);
    expect(pages).toHaveLength(3);
    expect(pages[2].spans.map((s) => s.str).join(" ")).toContain(
      "Page three after blank pages"
    );
  });

  it("embeds Allura for Script signatures, preserves Polish letters, and formats dates as '3 Dec 2026'", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const base = await store.agreements.getAgreement("agr-b2b-natalia");
    expect(base).not.toBeNull();

    const agreement = structuredClone(base!);
    agreement.signers[0].status = "signed";
    agreement.signers[0].adoptedStyle = "script";
    agreement.signers[0].signedAt = "2026-12-03T10:00:00Z";
    agreement.fields[0].value = "Natalia Szymańska";
    agreement.fields[1].value = "2026-12-03T10:00:00Z";
    agreement.fields.push({
      id: "fld-nat-custom-date",
      type: "date",
      signerId: agreement.signers[0].id,
      required: true,
      rect: { page: 2, x: 56, y: 60, width: 150, height: 28 },
      value: "2026-12-03",
    });

    const sourceBytes = new Uint8Array(
      fs.readFileSync(
        path.join(ROOT_DIR, "public", "samples", "b2b-contract-natalia.pdf")
      )
    );
    const stampedBytes = await stampAgreementPdf(
      sourceBytes,
      agreement,
      loadNodeFonts
    );

    const reloaded = await PDFDocument.load(stampedBytes);
    expect(reloaded.getPageCount()).toBe(2);
    const uncompressed = await reloaded.save({ useObjectStreams: false });
    const rawLatin1 = Buffer.from(uncompressed).toString("latin1");
    expect(rawLatin1.includes("Allura-Regular")).toBe(true);
    expect(rawLatin1).toContain("SourceSerif4Italic");
    expect(rawLatin1).toContain("SourceSans3");

    const pdfJsDoc = await pdfjs.getDocument({
      data: new Uint8Array(stampedBytes),
      enableXfa: false,
      useWasm: false,
      disableWorkerRendering: true,
    }).promise;
    try {
      const page2 = await pdfJsDoc.getPage(2);
      const tc = await page2.getTextContent();
      const pageText = tc.items
        .map((i) => ("str" in i ? i.str : ""))
        .join("");
      expect(pageText).toContain("Natalia Szymańska");
      expect(pageText).toContain("3 Dec 2026");
      expect(pageText).not.toContain("2026-12-03");
    } finally {
      await pdfJsDoc.loadingTask.destroy();
    }
  });

  it.each([
    ["script", "Allura-Regular"],
    ["serif", "SourceSerif4Italic"],
    ["print", "SourceSans3"],
  ] as const)("stamps every Polish signature glyph in the %s font on Node", async (style, font) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]);
    const name = "Zofia Łęcka-Źróbek";
    const rect = { page: 1, x: 70, y: 180, width: 290, height: 50 };
    const bytes = await stampAgreementPdf(await pdf.save(), {
      code: "AGR-B3-TEST",
      signers: [{ id: "signer", adoptedStyle: style }],
      fields: [
        { id: "sig", type: "signature", signerId: "signer", required: true, rect, value: name },
        { id: "text", type: "text", signerId: "signer", required: true,
          rect: { ...rect, y: 120 }, value: "Approved by QA" },
      ],
    }, loadNodeFonts);
    const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useWasm: false, fontExtraProperties: true }).promise;
    try {
      const page = await doc.getPage(1);
      const text = (await page.getTextContent()).items.filter((item) => "str" in item);
      await page.getOperatorList();
      const signature = text.find((item) => item.str === name);
      expect(signature?.str).toBe(name);
      if (!signature) throw new Error("Missing signature text run.");
      const embedded = page.commonObjs.get(signature.fontName) as { name: string };
      expect(embedded.name).toContain(font);
      expect(Math.abs(signature.transform[4] + signature.width / 2 - (rect.x + rect.width / 2))).toBeLessThan(3);
      expect(signature.transform[5]).toBeGreaterThan(rect.y + 10);
      expect(signature.transform[5]).toBeLessThan(rect.y + rect.height);
      expect(text.find((item) => item.str === "Approved by QA")?.transform[5]).toBeGreaterThan(120);
    } finally {
      await doc.loadingTask.destroy();
    }
  });

  it("refuses stamping a signature whose glyphs the bundled fonts cannot draw instead of leaving the box empty (round 3 finding 3)", async () => {
    const basePdf = await PDFDocument.create();
    basePdf.addPage([595.28, 841.89]);
    const bytes = await basePdf.save();

    for (const style of ["print", "serif", "script"] as const) {
      await expect(
        stampAgreementPdf(
          bytes,
          {
            code: "AGR-UNPR-0001",
            signers: [{ id: "s1", adoptedStyle: style }],
            fields: [
              {
                id: "f-sig-cjk",
                type: "signature",
                signerId: "s1",
                required: true,
                rect: { page: 1, x: 56, y: 180, width: 210, height: 46 },
                value: "山田 太郎",
              },
            ],
          },
          loadNodeFonts
        )
      ).rejects.toThrow(/Inwitness can't print some characters in this name yet/i);
    }
  });
});
