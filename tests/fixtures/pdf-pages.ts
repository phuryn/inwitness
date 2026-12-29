import { createDeflate } from "node:zlib";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

export type PageFixture =
  | "scan" | "inline-scan" | "cjk" | "missing-font" | "broken" | "ordinary"
  | "inline-in-pattern" | "dummy-shading" | "unsupported-filter"
  | "empty-flate" | "short-rgb" | "short-mono" | "invalid-grey"
  // One damaged part the viewer still shows something for.
  | "broken-glyph" | "missing-gstate"
  // One damaged part the viewer leaves off the page.
  | "missing-gstate-then-broken" | "bad-image" | "bad-mask" | "bad-shared-image" | "bad-inline-image" | "bad-colour"
  | "broken-font" | "broken-font-in-pattern" | "unknown-map"
  // A Type3 font whose unused glyph sets a font that can't load.
  | "odd-type3" | "unused-invalid-glyph"
  // An A4 page scanned at 600 dpi in black and white, and a colour page past the pixel limit.
  | "large-scan" | "huge-image"
  // Just past the pixel limit: a mask, and a small image drawn at its attached mask's size.
  | "huge-mask" | "masked-scan";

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
  if (kind === "scan" || kind === "inline-scan") {
    // CCITT Group 3, 1D. Eight rows of four white (1011) and four black
    // (011) pixels, packed continuously, with no EOL or end block.
    const bits = "1011011".repeat(8);
    const data = Uint8Array.from(bits.match(/.{8}/g)!, (byte) => parseInt(byte, 2));
    if (kind === "inline-scan") {
      const operators = Buffer.concat([
        Buffer.from("q 400 0 0 400 0 0 cm BI /W 8 /H 8 /BPC 1 /CS /G /F /CCF /DP << /K 0 /Columns 8 /Rows 8 /EndOfBlock false >> ID "),
        data, Buffer.from("\nEI Q\n"),
      ]);
      page.node.addContentStream(context.register(context.flateStream(operators)));
      return new Uint8Array(await pdf.save());
    }
    const image = context.stream(data, {
      Type: "XObject", Subtype: "Image", Width: 8, Height: 8, BitsPerComponent: 1,
      ColorSpace: "DeviceGray", Filter: "CCITTFaxDecode",
      DecodeParms: { K: 0, Columns: 8, Rows: 8, EndOfBlock: false },
    });
    const name = page.node.newXObject("Scan", context.register(image));
    content(`q 400 0 0 400 0 0 cm ${name} Do Q`);
  } else if (kind === "empty-flate" || kind === "short-rgb" || kind === "short-mono" || kind === "invalid-grey") {
    const dict = {
      Type: "XObject", Subtype: "Image", Width: 9, Height: 2, BitsPerComponent: kind === "short-mono" ? 1 : 8,
      ColorSpace: kind === "short-mono" || kind === "invalid-grey" ? "DeviceGray" : "DeviceRGB",
    };
    // A bad header, or a valid stream one byte short. Each nine-bit row needs two bytes.
    const image = kind === "empty-flate" || kind === "invalid-grey"
      ? context.stream(Uint8Array.of(0, 1, 2), { ...dict, Filter: "FlateDecode" })
      : context.flateStream(Buffer.alloc(kind === "short-mono" ? 3 : 53, 0xff), dict);
    content(`q 400 0 0 400 0 0 cm ${page.node.newXObject("Scan", context.register(image))} Do Q`);
  } else if (kind === "inline-in-pattern") {
    // Invalid Flate bytes. The forced RGBA conversion can still return a full buffer.
    const pattern = context.register(context.stream("q 20 0 0 20 0 0 cm BI /W 4 /H 4 /BPC 8 /CS /RGB /F /Fl ID bad\nEI Q", {
      Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 100, 100], XStep: 100, YStep: 100,
      Resources: {},
    }));
    page.node.normalizedEntries().Resources.set(PDFName.of("Pattern"), context.obj({ Stamp: pattern }));
    content("/Pattern cs /Stamp scn 20 20 300 300 re f");
  } else if (kind === "dummy-shading") {
    page.node.normalizedEntries().Resources.set(PDFName.of("Shading"), context.obj({ Fill: { ShadingType: 9 } }));
    content("/Fill sh");
  } else if (kind === "unsupported-filter") {
    const form = context.stream("q Q", {
      Type: "XObject", Subtype: "Form", BBox: [0, 0, 300, 300], Filter: "UnknownDecode",
    });
    content(`${page.node.newXObject("Form", context.register(form))} Do`);
  } else if (kind === "large-scan") {
    const [width, height] = [4960, 7016];
    // The left half is white, the right half black.
    const row = Buffer.alloc(width / 8, 0xff).fill(0, Math.ceil(width / 16));
    const image = context.flateStream(Buffer.concat(Array(height).fill(row)), {
      Type: "XObject", Subtype: "Image", Width: width, Height: height, BitsPerComponent: 1, ColorSpace: "DeviceGray",
    });
    content(`q 400 0 0 400 0 0 cm ${page.node.newXObject("Scan", context.register(image))} Do Q`);
  } else if (kind.startsWith("broken-font") || kind === "odd-type3" || kind === "unused-invalid-glyph") {
    page.drawText("Payment terms", { x: 20, y: 350 });
    const file = context.register(context.flateStream(oddGlyphFont(), { Subtype: "Type1C" }));
    // PDF.js can't name this font, so it gives up on it.
    const broken = context.register(context.obj({
      Type: "Font", Subtype: "Type1", FirstChar: 65, LastChar: 65, Widths: [700],
      FontDescriptor: { Type: "FontDescriptor", Flags: 4, FontBBox: [0, 0, 700, 700], FontFile3: file },
    }));
    if (kind === "broken-font") {
      content(`BT ${page.node.newFontDictionary("Broken", broken)} 80 Tf 20 160 Td (AAA) Tj ET`);
    } else if (kind === "broken-font-in-pattern") {
      const pattern = context.register(context.stream("BT /Broken 80 Tf 20 20 Td (A) Tj ET", {
        Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 100, 100], XStep: 100, YStep: 100,
        Resources: { Font: { Broken: broken } },
      }));
      page.node.normalizedEntries().Resources.set(PDFName.of("Pattern"), context.obj({ Stamp: pattern }));
      content("/Pattern cs /Stamp scn 20 20 300 300 re f");
    } else {
      const glyph = (operators: string) => context.register(context.stream(operators));
      const type3 = context.register(context.obj({
        Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 700, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        FirstChar: 65, LastChar: 66, Widths: [700, 700], Encoding: { Type: "Encoding", Differences: [65, "a", "b"] },
        CharProcs: {
          a: glyph("700 0 0 0 700 700 d1 0 0 500 500 re f"),
          b: kind === "unused-invalid-glyph"
            ? context.register(context.stream(Uint8Array.of(0, 1, 2), { Filter: "FlateDecode" }))
            : glyph("700 0 0 0 700 700 d1 BT /Broken 500 Tf (A) Tj ET"),
        },
        Resources: { Font: { Broken: broken } },
      }));
      content(`BT ${page.node.newFontDictionary("Drawn", type3)} 80 Tf 20 160 Td (AAA) Tj ET`);
    }
  } else if (kind === "cjk" || kind === "unknown-map") {
    const cid = context.obj({
      Type: "Font", Subtype: "CIDFontType0", BaseFont: "HeiseiMin-W3",
      CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Japan1"), Supplement: 2 },
    });
    const font = context.obj({
      Type: "Font", Subtype: "Type0", BaseFont: "HeiseiMin-W3",
      Encoding: kind === "cjk" ? "UniJIS-UCS2-H" : "Unknown-Map-H",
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
  } else if (kind === "masked-scan") {
    const side = 7_100;
    const mask = context.register(context.flateStream(Buffer.alloc(Math.ceil(side / 8) * side), {
      Type: "XObject", Subtype: "Image", Width: side, Height: side, BitsPerComponent: 1, ColorSpace: "DeviceGray",
    }));
    const image = context.register(context.flateStream(Buffer.alloc(64, 0x80), {
      Type: "XObject", Subtype: "Image", Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: "DeviceGray", SMask: mask,
    }));
    content(`q 400 0 0 400 0 0 cm ${page.node.newXObject("Scan", image)} Do Q`);
  } else if (kind === "bad-image" || kind === "bad-mask" || kind === "bad-shared-image" || kind === "huge-image" || kind === "huge-mask") {
    // Starts like a JPEG and has no picture in it.
    const side = kind.startsWith("huge") ? 7_100 : 300;
    const image = context.register(context.stream(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4), {
      Type: "XObject", Subtype: "Image", Width: side, Height: side, Filter: "DCTDecode",
      ...(kind === "bad-mask" || kind === "huge-mask" ? { ImageMask: true, BitsPerComponent: 1 } : { BitsPerComponent: 8, ColorSpace: "DeviceRGB" }),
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
