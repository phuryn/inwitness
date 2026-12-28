import { createDeflate } from "node:zlib";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

export type PageFixture =
  | "scan" | "cjk" | "missing-font" | "broken" | "ordinary"
  // One damaged part the viewer still shows something for.
  | "broken-glyph" | "missing-gstate"
  // One damaged part the viewer leaves off the page.
  | "missing-gstate-then-broken" | "bad-image" | "bad-mask" | "bad-shared-image" | "bad-inline-image" | "bad-colour"
  | "huge-image";

/** A CFF font whose "A" is a square drawn with the abs operator, which PDF.js can't turn into a path. */
function oddGlyphFont() {
  const number = (value: number) => [28, (value >> 8) & 255, value & 255];
  const index = (...items: number[][]) => {
    const offsets = items.reduce((ends, item) => [...ends, ends.at(-1)! + item.length], [1]);
    return [0, items.length, 1, ...offsets, ...items.flat()];
  };
  const start = [1, 0, 4, 1, ...index([...Buffer.from("Odd")])];
  const charset = [0, 0, 34]; // The standard name "A" for the glyph after .notdef.
  const outlines = index([14], [
    ...number(-100), 12, 9, ...number(100), 21, // -100 abs 100 rmoveto
    ...number(500), 6, ...number(500), 7, ...number(-500), 6, 14,
  ]);
  const top = (at: number) => index([
    ...number(at), 15, ...number(at + charset.length), 17, ...number(0), ...number(at + charset.length + outlines.length), 18,
  ]);
  const noStringsOrSubroutines = [0, 0, 0, 0];
  const at = start.length + top(0).length + noStringsOrSubroutines.length;
  return Uint8Array.from([...start, ...top(at), ...noStringsOrSubroutines, ...charset, ...outlines]);
}

/** A small file whose one image inflates to the given size. */
export async function inflatingPdf(megabytes: number) {
  const deflate = createDeflate({ level: 9 });
  const block = Buffer.alloc(1_000_000, 200);
  const compressed = (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of deflate) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  for (let written = 0; written < megabytes; written++) {
    if (!deflate.write(block)) await new Promise((resolve) => deflate.once("drain", resolve));
  }
  deflate.end();
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 400]);
  const name = page.node.newXObject("Scan", pdf.context.register(pdf.context.stream(await compressed, {
    Type: "XObject", Subtype: "Image", Width: 100, Height: 100, BitsPerComponent: 8, ColorSpace: "DeviceRGB",
    Filter: "FlateDecode",
  })));
  page.node.addContentStream(pdf.context.register(pdf.context.stream(`q 400 0 0 400 0 0 cm ${name} Do Q`)));
  return new Uint8Array(await pdf.save());
}

// Each ink fixture has just one mark, so a heading can't mask a blank render.
export async function pageFixture(kind: PageFixture) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  if (kind === "broken") pdf.addPage().drawText("Terms");
  const page = pdf.addPage([400, 400]);
  function content(operators: string) {
    page.node.addContentStream(context.register(context.stream(operators + "\n")));
  }
  if (kind === "scan") {
    // CCITT Group 3, 1D. Eight rows of four white (1011) and four black
    // (011) pixels, packed continuously, with no EOL or end block.
    const bits = "1011011".repeat(8);
    const data = Uint8Array.from(bits.match(/.{8}/g)!, (byte) => parseInt(byte, 2));
    const image = context.stream(data, {
      Type: "XObject", Subtype: "Image", Width: 8, Height: 8, BitsPerComponent: 1,
      ColorSpace: "DeviceGray", Filter: "CCITTFaxDecode",
      DecodeParms: { K: 0, Columns: 8, Rows: 8, EndOfBlock: false },
    });
    const name = page.node.newXObject("Scan", context.register(image));
    content(`q 400 0 0 400 0 0 cm ${name} Do Q`);
  } else if (kind === "cjk") {
    const cid = context.obj({
      Type: "Font", Subtype: "CIDFontType0", BaseFont: "HeiseiMin-W3",
      CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Japan1"), Supplement: 2 },
    });
    const font = context.obj({
      Type: "Font", Subtype: "Type0", BaseFont: "HeiseiMin-W3", Encoding: "UniJIS-UCS2-H",
      DescendantFonts: [context.register(cid)],
    });
    const name = page.node.newFontDictionary("Japanese", context.register(font));
    content(`BT ${name} 80 Tf 100 160 Td <65E5672C> Tj ET`); // 日本
  } else if (kind === "missing-font") {
    content("BT /Unavailable 24 Tf 20 200 Td (Payment due) Tj ET");
  } else if (kind === "broken-glyph") {
    const file = context.register(context.flateStream(oddGlyphFont(), { Subtype: "Type1C" }));
    const descriptor = context.register(context.obj({
      Type: "FontDescriptor", FontName: "Odd", Flags: 4, FontBBox: [0, 0, 700, 700], ItalicAngle: 0,
      Ascent: 700, Descent: 0, CapHeight: 700, StemV: 80, FontFile3: file,
    }));
    const font = context.register(context.obj({
      Type: "Font", Subtype: "Type1", BaseFont: "Odd", FirstChar: 65, LastChar: 65, Widths: [700],
      Encoding: "WinAnsiEncoding", FontDescriptor: descriptor,
    }));
    page.drawText("Payment terms", { x: 20, y: 350 });
    content(`BT ${page.node.newFontDictionary("Odd", font)} 80 Tf 20 160 Td (AAA) Tj ET`);
  } else if (kind === "bad-image" || kind === "bad-mask" || kind === "bad-shared-image" || kind === "huge-image") {
    // Starts like a JPEG and has no picture in it.
    const side = kind === "huge-image" ? 8000 : 300;
    const image = context.register(context.stream(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4), {
      Type: "XObject", Subtype: "Image", Width: side, Height: side, Filter: "DCTDecode",
      ...(kind === "bad-mask" ? { ImageMask: true, BitsPerComponent: 1 } : { BitsPerComponent: 8, ColorSpace: "DeviceRGB" }),
    }));
    for (const target of kind === "bad-shared-image" ? [page, pdf.addPage(), pdf.addPage()] : [page]) {
      const name = target.node.newXObject("Scan", image);
      target.node.addContentStream(context.register(context.stream(`q 400 0 0 400 0 0 cm ${name} Do Q`)));
    }
    if (kind === "bad-shared-image") pdf.addPage([400, 400]).drawText("Terms");
  } else if (kind === "bad-inline-image") {
    content("q 400 0 0 400 0 0 cm BI /W 20 /H 20 /BPC 8 /CS /RGB /F /DCT ID \xff\xd8garbage\nEI Q");
  } else if (kind === "bad-colour") {
    content("/Lost cs 1 0 0 sc 20 20 200 200 re f");
    const spaces = context.obj({ Lost: ["ICCBased", 7] });
    page.node.normalizedEntries().Resources.set(PDFName.of("ColorSpace"), spaces);
  } else {
    page.drawText("Payment terms", { x: 20, y: 350 });
    if (kind.startsWith("missing-gstate")) content("/Absent gs");
    if (kind === "broken" || kind === "missing-gstate-then-broken") {
      // Force intermediate operator chunks before the unresolved pattern.
      content("q Q\n".repeat(1200) + "q /Pattern cs /Absent scn Q");
    }
    // drawText would reuse the heading's stream, ahead of the fault.
    const font = await pdf.embedFont("Helvetica");
    const name = page.node.newFontDictionary("Body", font.ref);
    content(`BT ${name} 18 Tf 20 160 Td (Payment due in 30 days) Tj ET`);
  }
  return new Uint8Array(await pdf.save());
}
