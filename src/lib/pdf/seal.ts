import { createHash, randomBytes } from "node:crypto";
import * as asn1 from "asn1js";
import {
  PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFString,
} from "pdf-lib";
import { ContentInfo, SignedData } from "pkijs";
import { t } from "@/i18n";
import { createSealCms, SIGNATURE_TIMESTAMP } from "./seal-cms";
import type { SealMaterial } from "./seal-material";
import { requestSignatureTimestamp, timestampInfo } from "./seal-timestamp";

const fieldName = "InwitnessSeal";
export const SEAL_CONTENTS_BYTES = 48 * 1024;
export type SealEvidence = { source: "tsa" | "clock"; at: string };
export type SealProperties = {
  reference: string;
  signers: string;
  originalSha256: string;
  contact: string;
};

function documentInfo(pdf: PDFDocument) {
  const { context } = pdf;
  const existing = context.lookupMaybe(context.trailerInfo.Info, PDFDict);
  if (existing) return existing;
  const info = context.obj({});
  context.trailerInfo.Info = context.register(info);
  return info;
}

function signatureSlot(pdf: PDFDocument, properties: SealProperties, at: Date) {
  const { context } = pdf;
  const { reference, signers, originalSha256, contact } = properties;
  const name = t("app.name");
  const location = "inwitness.app";
  const reason = t("seal.reason", { reference, signers, sha256: originalSha256 });

  const token = randomBytes(16).toString("hex");
  // Both slots have fixed width so writing the range and the CMS never moves an xref offset.
  const range = `[0 /${token} /${token} /${token}]`;
  const contentsMarker = token.toUpperCase();
  const signature = context.obj({
    Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "ETSI.CAdES.detached",
    ByteRange: PDFInvalidObject.of(Buffer.from(range)),
    Contents: PDFHexString.of(contentsMarker.padEnd(2 * SEAL_CONTENTS_BYTES, "0")),
    M: PDFString.fromDate(at),
    Name: PDFHexString.fromText(name), Location: PDFHexString.fromText(location),
    ContactInfo: PDFHexString.fromText(contact), Reason: PDFHexString.fromText(reason),
  });
  // The writer keeps PDFInvalidObject entries out of compressed object streams.
  // The serialized entry is a regular PDF signature dictionary with two writable slots.
  const dictBytes = new Uint8Array(signature.sizeInBytes());
  signature.copyBytesInto(dictBytes, 0);
  const ref = context.register(PDFInvalidObject.of(dictBytes));
  const form = pdf.catalog.getOrCreateAcroForm();
  const field = context.obj({ FT: "Sig", T: PDFHexString.fromText(fieldName), V: ref });
  form.addField(context.register(field));
  form.dict.set(PDFName.of("SigFlags"), context.obj(3));
  const info = documentInfo(pdf);
  for (const [label, value] of Object.entries({
    InwitnessAgreementReference: reference, InwitnessSigners: signers, InwitnessOriginalPdfSha256: originalSha256,
    InwitnessSealName: name, InwitnessSealLocation: location, InwitnessSigningInformation: contact,
  })) {
    info.set(PDFName.of(label), PDFHexString.fromText(value));
  }
  return { range, contentsMarker };
}

/** Serialize once, then hash the two covered views and backfill the reserved PDF bytes in place. */
export async function sealAgreementPdf(
  pdf: PDFDocument,
  properties: SealProperties,
  material: SealMaterial,
  authorities: readonly string[],
  measure?: (stage: string, start: number) => void,
): Promise<{ bytes: Uint8Array; seal: SealEvidence }> {
  // PDF dates are precise to a second, so interrupted publication recovers the identical value.
  const at = new Date(Math.floor(Date.now() / 1000) * 1000);
  const slots = signatureSlot(pdf, properties, at);
  let started = performance.now();
  const bytes = await pdf.save({ updateFieldAppearances: false });
  measure?.("serialize PDF", started);
  started = performance.now();
  const target = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rangeAt = target.indexOf(slots.range);
  const lower = target.indexOf(`<${slots.contentsMarker}`, rangeAt);
  const upper = lower + SEAL_CONTENTS_BYTES * 2 + 2;
  if (rangeAt < 0 || lower < 0 || target[upper - 1] !== 0x3e) throw new Error("Missing PDF seal slot.");
  const replacement = `[0 ${lower} ${upper} ${target.length - upper}]`;
  if (replacement.length > slots.range.length) throw new Error("PDF seal byte range is too large.");
  target.write(replacement.padEnd(slots.range.length, " "), rangeAt, "ascii");
  const digest = createHash("sha256").update(target.subarray(0, lower)).update(target.subarray(upper)).digest();
  const cms = createSealCms(digest, material);
  const basic = cms.encode();
  if (basic.byteLength > SEAL_CONTENTS_BYTES) throw new Error("The PDF seal exceeds its reserved Contents slot.");
  measure?.("hash and sign PDF byte ranges", started);
  started = performance.now();
  // Reserve room for the unsigned attribute tag, OID and growing DER lengths.
  const timestamp = await requestSignatureTimestamp(cms.signature, authorities, SEAL_CONTENTS_BYTES - basic.byteLength - 32);
  measure?.("request and validate signature timestamp", started);
  const encoded = timestamp ? cms.encode(timestamp.token) : basic;
  if (encoded.byteLength > SEAL_CONTENTS_BYTES) throw new Error("The PDF seal exceeds its reserved Contents slot.");
  target.fill(0x30, lower + 1, upper - 1);
  target.write(Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength).toString("hex"), lower + 1, "ascii");
  return { bytes, seal: timestamp ? { source: "tsa", at: timestamp.at } : { source: "clock", at: at.toISOString() } };
}

/** Recover evidence from the very object that won the immutable Storage upload. */
export async function readStoredSeal(bytes: Uint8Array): Promise<SealEvidence | null> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const field = pdf.catalog.getAcroForm()?.getFields().find(([field]) => field.getFullyQualifiedName() === fieldName)?.[0];
  if (!field) return null; // A prior release can have interrupted publication before the migration.
  const signature = field.dict.lookup(PDFName.of("V"), PDFDict);
  const contents = signature.lookup(PDFName.of("Contents"), PDFHexString).asBytes();
  const decoded = asn1.fromBER(contents);
  if (decoded.offset < 0) throw new Error("The stored PDF seal could not be decoded.");
  const envelope = new ContentInfo({ schema: decoded.result });
  if (envelope.contentType !== ContentInfo.SIGNED_DATA) throw new Error("The stored PDF seal is not signed.");
  const cms = new SignedData({ schema: envelope.content });
  const attribute = cms.signerInfos[0]?.unsignedAttrs?.attributes.find(({ type }) => type === SIGNATURE_TIMESTAMP);
  if (attribute) {
    const token = new ContentInfo({ schema: attribute.values[0] });
    return { source: "tsa", at: timestampInfo(token).info.genTime.toISOString() };
  }
  return { source: "clock", at: signature.lookup(PDFName.of("M"), PDFString).decodeDate().toISOString() };
}
