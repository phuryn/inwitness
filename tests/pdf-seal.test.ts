// @vitest-environment node
import { createHash, webcrypto, X509Certificate } from "node:crypto";
import * as asn1 from "asn1js";
import { ContentInfo, CryptoEngine, SignedData } from "pkijs";
import { PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DEFAULT_SEAL_TSAS } from "@/lib/env";
import { MESSAGE_DIGEST, SIGNATURE_TIMESTAMP, SIGNING_CERTIFICATE_V2, sha256Digest } from "@/lib/pdf/seal-cms";
import { readSealMaterial } from "@/lib/pdf/seal-material";
import { readStoredSeal, sealAgreementPdf, SEAL_CONTENTS_BYTES } from "@/lib/pdf/seal";
import { timestampInfo } from "@/lib/pdf/seal-timestamp";
import { makeSealTestIdentity, startSealTestTsa } from "./fixtures/seal-test-ca.mjs";

const engine = new CryptoEngine({ name: "test", crypto: webcrypto as unknown as Crypto });
const properties = {
  reference: "AGR-7K2M-94QX",
  signers: "Zofia Łęcka-Źróbek (zofia@example.test, email link, IP 203.0.113.24)",
  originalSha256: "ab".repeat(32),
  contact: "https://inwitness.app/how-signing-works",
};
let identity: Awaited<ReturnType<typeof makeSealTestIdentity>>;
let authority: Awaited<ReturnType<typeof startSealTestTsa>>;

beforeAll(async () => {
  [identity, authority] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
});
afterAll(async () => { await authority?.close(); });

async function sealed(urls: readonly string[], supplied = identity) {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("The agreement text.");
  return sealAgreementPdf(pdf, properties, readSealMaterial(supplied.env.SEAL_CERTIFICATE, supplied.env.SEAL_PRIVATE_KEY), urls);
}

async function readSignature(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const fields = pdf.catalog.getAcroForm()?.getFields();
  expect(fields).toHaveLength(1);
  const field = fields![0][0];
  expect(field.dict.has(PDFName.of("Kids"))).toBe(false);
  expect(field.dict.has(PDFName.of("Subtype"))).toBe(false);
  const dict = field.dict.lookup(PDFName.of("V"), PDFDict);
  const contents = dict.lookup(PDFName.of("Contents"), PDFHexString).asBytes();
  const envelope = new ContentInfo({ schema: asn1.fromBER(contents).result });
  const cms = new SignedData({ schema: envelope.content });
  const timestamp = cms.signerInfos[0].unsignedAttrs?.attributes.find(({ type }) => type === SIGNATURE_TIMESTAMP);
  return { pdf, dict, cms, timestamp, contents };
}

it.each(["RSA", "P-256"])("seals one invisible approval signature with %s and a verified signature timestamp", async (method) => {
  const key = method === "P-256" ? await makeSealTestIdentity({ rsa: false }) : identity;
  const { bytes, seal } = await sealed([authority.url], key);
  expect(seal.source).toBe("tsa");
  expect(await readStoredSeal(bytes)).toEqual(seal);
  const { pdf, dict, cms, timestamp, contents } = await readSignature(bytes);
  const [zero, lower, upper, tail] = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(Buffer.from(bytes).toString("ascii"))!
    .slice(1).map(Number);
  expect(zero).toBe(0);
  expect(upper + tail).toBe(bytes.length);
  expect(bytes[lower]).toBe(0x3c);
  expect(bytes[upper - 1]).toBe(0x3e);
  expect(upper - lower).toBe(2 * SEAL_CONTENTS_BYTES + 2);
  expect(dict.lookup(PDFName.of("SubFilter"), PDFName).decodeText()).toBe("ETSI.CAdES.detached");
  expect(dict.has(PDFName.of("Reference"))).toBe(false);
  expect(dict.lookup(PDFName.of("Reason"), PDFHexString).decodeText()).toContain(properties.signers);
  expect(dict.lookup(PDFName.of("ContactInfo"), PDFHexString).decodeText()).toBe(properties.contact);
  expect(pdf.context.lookup(pdf.context.trailerInfo.Info, PDFDict)
    .lookup(PDFName.of("InwitnessOriginalPdfSha256"), PDFHexString).decodeText()).toBe(properties.originalSha256);

  const data = Buffer.concat([bytes.subarray(0, lower), bytes.subarray(upper)]);
  const signer = cms.signerInfos[0];
  const attrs = signer.signedAttrs!.attributes;
  const digest = attrs.find(({ type }) => type === MESSAGE_DIGEST)!.values[0] as asn1.OctetString;
  expect(Buffer.from(digest.getValue())).toEqual(createHash("sha256").update(data).digest());
  expect(attrs.some(({ type }) => type === SIGNING_CERTIFICATE_V2)).toBe(true);
  const verified = await cms.verify({ signer: 0, data: Uint8Array.from(data).buffer, extendedMode: true }, engine);
  expect(verified.signatureVerified).toBe(true);
  expect(Buffer.from(verified.signerCertificate!.toSchema().toBER()))
    .toEqual(new X509Certificate(key.publicCertificate).raw);
  data[0] ^= 1;
  await expect(cms.verify({ signer: 0, data: Uint8Array.from(data).buffer }, engine)).rejects.toThrow(/digest/i);
  expect(asn1.fromBER(contents).offset).toBeLessThan(SEAL_CONTENTS_BYTES);
  const token = new ContentInfo({ schema: timestamp!.values[0] });
  const { info } = timestampInfo(token);
  expect(Buffer.from(info.messageImprint.hashedMessage.getValue())).toEqual(sha256Digest(new Uint8Array(signer.signature.getValue())));
  expect(info.nonce!.isEqual(authority.requests.at(-1)!.nonce!)).toBe(true);
  expect(authority.requests.at(-1)!.certReq).toBe(true);
});

it("tries the next authority for bad nonce, imprint and signature replies", async () => {
  const before = authority.requests.length;
  const result = await sealed(["/wrong-nonce", "/wrong-imprint", "/bad-signature", ""].map((path) => authority.url + path));
  expect(result.seal.source).toBe("tsa");
  expect(authority.requests.length - before).toBe(4);
});

it("seals with the local clock if the authority is down and recovers that evidence from the PDF", async () => {
  const { bytes, seal } = await sealed([authority.url + "/down"]);
  expect(seal.source).toBe("clock");
  expect(await readStoredSeal(bytes)).toEqual(seal);
  expect((await readSignature(bytes)).timestamp).toBeUndefined();
});

it("uses the clock if the authority's otherwise valid token exceeds the Contents slot", async () => {
  const large = await startSealTestTsa({ padding: SEAL_CONTENTS_BYTES });
  try {
    const { bytes, seal } = await sealed([large.url]);
    expect(seal.source).toBe("clock");
    expect((await readSignature(bytes)).timestamp).toBeUndefined();
  } finally { await large.close(); }
});

it.runIf(process.env.SEAL_LIVE_TSA === "1")("validates a real SHA-256 token and its chain from each default authority", async () => {
  for (const url of DEFAULT_SEAL_TSAS) {
    const { bytes, seal } = await sealed([url]);
    expect(seal.source, url).toBe("tsa");
    const { contents } = await readSignature(bytes);
    expect(asn1.fromBER(contents).offset, url).toBeLessThan(SEAL_CONTENTS_BYTES);
  }
}, 20_000);
