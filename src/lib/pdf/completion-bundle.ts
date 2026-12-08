import { PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";

export async function drawCombinedProof(signedBytes: Uint8Array, certificateBytes: Uint8Array, title: string) {
  const output = await PDFDocument.create();
  output.setTitle(title);
  const signed = await PDFDocument.load(signedBytes);
  const certificate = await PDFDocument.load(certificateBytes);
  // Copy pages to a fresh catalog. Both input signatures belong to their original byte ranges.
  for (const source of [signed, certificate]) {
    const pages = await output.copyPages(source, source.getPageIndices());
    for (const page of pages) output.addPage(page);
  }
  const info = certificate.context.lookupMaybe(certificate.context.trailerInfo.Info, PDFDict);
  const signers = info?.lookupMaybe(PDFName.of("InwitnessSigners"), PDFHexString)?.decodeText();
  const originalSha256 = info?.lookupMaybe(PDFName.of("InwitnessOriginalPdfSha256"), PDFHexString)?.decodeText();
  if (!signers || !originalSha256) throw new Error("Missing certificate seal properties.");
  return { pdf: output, properties: { signers, originalSha256 } };
}
