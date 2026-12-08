// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";

it("says the sample signing email goes only to the member", async () => {
  const bytes = await readFile("public/samples/sample-practice-agreement.pdf");
  const loading = getDocument({
    data: Uint8Array.from(bytes), useSystemFonts: false,
    standardFontDataUrl: join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts") + "/",
  });
  try {
    const pdf = await loading.promise;
    expect(pdf.numPages).toBe(1);
    const page = await pdf.getPage(1);
    const text = await page.getTextContent();
    expect(text.items.flatMap((item) => "str" in item ? [item.str] : []).join(" "))
      .toContain("The signing email goes only to you.");
    const operators = await page.getOperatorList();
    const lines = operators.argsArray.flatMap((args, index) =>
      operators.fnArray[index] === OPS.constructPath && args?.[0] === OPS.stroke ? [Array.from(args[2])] : []);
    // sendPracticeAgreement places the 210 × 46 pt field at (56, 185).
    // Its lower edge sits 3 pt above this line and its right edge 5 pt inside it.
    expect(lines).toContainEqual([56, 182, 271, 182]);
  } finally { await loading.destroy(); }
});
