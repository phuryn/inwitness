// @vitest-environment node
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { expect, it } from "vitest";
import { DRAWN_FIELD_VALUE, type DrawingStrokes } from "@/lib/domain/drawn-signature";
import { validateDrawing } from "@/lib/data/real/drawn-signature";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { readSealMaterial } from "@/lib/pdf/seal-material";
import { sealAgreementPdf } from "@/lib/pdf/seal";
import { drawAgreementPdf } from "@/lib/pdf/stamp";
import { makeSealTestIdentity } from "./fixtures/seal-test-ca.mjs";

it("reuses one vector drawing object in 50 fields", async () => {
  const strokes: DrawingStrokes = Array.from({ length: 4 }, (_, band) =>
    Array.from({ length: 256 }, (_, point) =>
      [20 + Math.round(point * 3.5), 64 + band * 67 + Math.round(24 * Math.sin(point / 13 + band))]));
  const drawing = validateDrawing({ pointerType: "pen", strokes }, "signature");
  const source = await PDFDocument.create();
  source.addPage();
  const pdf = await drawAgreementPdf(await source.save(), {
    code: "AGR-7K2M-94QX",
    signers: [{ id: "signer", drawnAdoption: { signature: drawing } }],
    fields: Array.from({ length: 50 }, (_, index) => ({
      id: String(index), signerId: "signer", type: "signature", required: true, value: DRAWN_FIELD_VALUE,
      rect: { page: 1, x: 20 + (index % 5) * 112, y: 30 + Math.floor(index / 5) * 70, width: 100, height: 45 },
    })),
  }, createNodePdfStampFontLoader());
  if (process.env.INWITNESS_DRAWING_PROOF) {
    const directory = process.env.INWITNESS_DRAWING_PROOF;
    const { env, publicCertificate } = await makeSealTestIdentity();
    const material = readSealMaterial(env.SEAL_CERTIFICATE, env.SEAL_PRIVATE_KEY);
    if (!material) throw new Error("Missing test seal.");
    const { bytes } = await sealAgreementPdf(pdf, {
      reference: "AGR-7K2M-94QX", signers: "Fixture signer", originalSha256: "f".repeat(64),
      contact: "https://example.test/fixture",
    }, material, []);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "fifty-fields.pdf"), bytes);
    await writeFile(join(directory, "fixture-seal-public.pem"), publicCertificate);
    console.log(`Fifty-field sealed PDF: ${bytes.length} bytes`);
  }
  const reloaded = await PDFDocument.load(await pdf.save());
  const page = reloaded.getPage(0);
  const xObjects = page.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  const forms = xObjects?.entries().filter(([, ref]) => {
    const object = reloaded.context.lookup(ref);
    return object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Form");
  }) ?? [];
  expect(forms).toHaveLength(1);
  const [name, ref] = forms[0];
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((entry) => reloaded.context.lookup(entry)) : [contents];
  const pageOperators = streams.filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream)
    .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString()).join("\n");
  expect(pageOperators.split(`${name} Do`)).toHaveLength(51);
  const form = reloaded.context.lookup(ref);
  expect(form).toBeInstanceOf(PDFRawStream);
  if (!(form instanceof PDFRawStream)) throw new Error("Missing drawing form stream.");
  const operators = Buffer.from(decodePDFRawStream(form).decode()).toString();
  expect(operators.match(/ l$/gm)).toHaveLength(1020);
  expect(operators).toContain("\nS");
});

