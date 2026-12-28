import { PDFDocument, PDFString } from "pdf-lib";

// Each ink fixture has just one mark, so a heading can't mask a blank render.
export async function pageFixture(kind: "scan" | "cjk" | "missing-font" | "broken" | "ordinary") {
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
  } else {
    page.drawText("Payment terms", { x: 20, y: 350 });
    if (kind === "broken") {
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
