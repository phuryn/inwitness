import { createHash, randomBytes, timingSafeEqual, webcrypto, X509Certificate } from "node:crypto";
import { getCACertificates } from "node:tls";
import * as asn1 from "asn1js";
import {
  AlgorithmIdentifier, Certificate, ContentInfo, CryptoEngine, ExtKeyUsage, MessageImprint,
  SignedData, TimeStampReq, TimeStampResp, TSTInfo,
} from "pkijs";
import { SHA256, SIGNING_CERTIFICATE_V2, TIMESTAMP_INFO, sha256Digest } from "./seal-cms";

const engine = new CryptoEngine({ name: "node", crypto: webcrypto as unknown as Crypto });
const MAX_REPLY_BYTES = 64 * 1024;
const freeTsaRoot = "A6:37:9E:7C:EC:C0:5F:AA:3C:BF:07:60:13:D7:45:E3:27:BB:BA:A3:8C:0B:9A:F2:24:69:D4:70:1D:18:AA:BC";
const digiCertRoot = "55:2F:7B:DC:F1:A7:AF:9E:6C:E6:72:01:7F:4F:12:AB:F7:72:40:C7:8E:76:1A:C2:03:D1:D9:D2:0A:C8:99:88";
let freeTsaNextAt = 0;
let bundledRoots: X509Certificate[] | undefined;
let systemRoots: Certificate[] | undefined;
let digiCertAnchor: Certificate | undefined;

function trustAnchors(url: URL, certificates: Certificate[]) {
  if (url.hostname === "freetsa.org") {
    return certificates.filter((cert) => new X509Certificate(Buffer.from(cert.toSchema().toBER())).fingerprint256 === freeTsaRoot);
  }
  // A local responder is used by development tests. SEAL_TSA_URLS forbids it in production.
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    return certificates.filter((cert) => cert.subject.isEqual(cert.issuer));
  }
  if (url.hostname === "timestamp.digicert.com") {
    if (!digiCertAnchor) {
      bundledRoots ??= getCACertificates("bundled").map((pem) => new X509Certificate(pem));
      const root = bundledRoots.find((candidate) => candidate.fingerprint256 === digiCertRoot);
      if (root) digiCertAnchor = Certificate.fromBER(root.raw);
    }
    return digiCertAnchor ? [digiCertAnchor] : [];
  }
  return systemRoots ??= getCACertificates("default").map((pem) => Certificate.fromBER(new X509Certificate(pem).raw));
}

function secureEqual(a: Uint8Array, b: Uint8Array) {
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

export function timestampInfo(token: ContentInfo) {
  if (token.contentType !== ContentInfo.SIGNED_DATA) throw new Error("Invalid timestamp CMS type.");
  const cms = new SignedData({ schema: token.content });
  const { eContentType, eContent } = cms.encapContentInfo;
  if (eContentType !== TIMESTAMP_INFO || !eContent || cms.signerInfos.length !== 1) {
    throw new Error("Invalid timestamp signed content.");
  }
  return { cms, info: TSTInfo.fromBER(eContent.getValue()) };
}

function isBoundTimestampSigner(certificate: Certificate, cms: SignedData) {
  const eku = certificate.extensions?.find((extension) => extension.extnID === "2.5.29.37");
  if (!eku?.critical) return false;
  const usages = ExtKeyUsage.fromBER(eku.extnValue.getValue()).keyPurposes;
  if (usages.length !== 1 || usages[0] !== "1.3.6.1.5.5.7.3.8") return false;
  const attrs = cms.signerInfos[0].signedAttrs?.attributes ?? [];
  const v1 = "1.2.840.113549.1.9.16.2.12";
  const binding = attrs.find(({ type }) => type === SIGNING_CERTIFICATE_V2) ?? attrs.find(({ type }) => type === v1);
  const outer = binding?.values[0];
  if (!(outer instanceof asn1.Sequence)) return false;
  const ids = outer.valueBlock.value[0];
  if (!(ids instanceof asn1.Sequence)) return false;
  const first = ids.valueBlock.value[0];
  if (!(first instanceof asn1.Sequence)) return false;
  const [algorithmOrHash, explicitHash] = first.valueBlock.value;
  const hash = algorithmOrHash instanceof asn1.Sequence ? explicitHash : algorithmOrHash;
  const oid = algorithmOrHash instanceof asn1.Sequence
    ? new AlgorithmIdentifier({ schema: algorithmOrHash }).algorithmId
    : binding?.type === v1 ? "1.3.14.3.2.26" : SHA256;
  const algorithm = { [SHA256]: "sha256", "1.3.14.3.2.26": "sha1",
    "2.16.840.1.101.3.4.2.2": "sha384", "2.16.840.1.101.3.4.2.3": "sha512" }[oid];
  return !!algorithm && hash instanceof asn1.OctetString &&
    secureEqual(new Uint8Array(hash.getValue()), createHash(algorithm).update(new Uint8Array(certificate.toSchema().toBER())).digest());
}

async function boundedReply(response: Response) {
  if (!response.ok || !response.body) throw new Error("Timestamp HTTP request failed.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (let result = await reader.read(); !result.done; result = await reader.read()) {
      length += result.value.byteLength;
      if (length > MAX_REPLY_BYTES) {
        await reader.cancel();
        throw new Error("Timestamp HTTP reply is too large.");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

export async function requestSignatureTimestamp(
  signature: Uint8Array,
  urls: readonly string[],
  maxTokenBytes: number,
): Promise<{ token: ContentInfo; at: string } | null> {
  const imprint = sha256Digest(signature);
  const nonceBytes = randomBytes(16);
  nonceBytes[0] = (nonceBytes[0] & 0x3f) | 0x40;
  const nonce = new asn1.Integer({ valueHex: nonceBytes });
  const query = new TimeStampReq({
    version: 1, certReq: true, nonce,
    messageImprint: new MessageImprint({
      hashAlgorithm: new AlgorithmIdentifier({ algorithmId: SHA256 }),
      hashedMessage: new asn1.OctetString({ valueHex: imprint }),
    }),
  }).toSchema().toBER();

  for (const address of urls) {
    try {
      const url = new URL(address);
      if (url.hostname === "freetsa.org") {
        const now = performance.now();
        if (now < freeTsaNextAt) continue;
        freeTsaNextAt = now + 1000;
      }
      const reply = await boundedReply(await fetch(url, {
        method: "POST", headers: { "content-type": "application/timestamp-query", accept: "application/timestamp-reply" },
        body: query, signal: AbortSignal.timeout(5000), redirect: "error", cache: "no-store",
      }));
      const decoded = asn1.fromBER(reply);
      if (decoded.offset !== reply.length) continue;
      const { status, timeStampToken: token } = new TimeStampResp({ schema: decoded.result });
      if (status.status !== 0 || !token || token.toSchema().toBER().byteLength > maxTokenBytes) continue;
      const { cms, info } = timestampInfo(token);
      if (!info.nonce?.isEqual(nonce) || info.version !== 1 || info.messageImprint.hashAlgorithm.algorithmId !== SHA256 ||
          !secureEqual(new Uint8Array(info.messageImprint.hashedMessage.getValue()), imprint)) continue;
      const trustedCerts = trustAnchors(url, (cms.certificates ?? []).filter((item) => item instanceof Certificate));
      if (!trustedCerts.length) continue;
      if (url.hostname === "timestamp.digicert.com") {
        // The reply includes a cross-signed copy of G4. Validate to the pinned
        // self-signed root with the same subject and public key.
        cms.certificates = cms.certificates?.filter((cert) => !(cert instanceof Certificate) ||
          !trustedCerts.some((root) => root.subject.isEqual(cert.subject) &&
            secureEqual(new Uint8Array(root.subjectPublicKeyInfo.toSchema().toBER()),
              new Uint8Array(cert.subjectPublicKeyInfo.toSchema().toBER()))));
      }
      const result = await cms.verify({
        signer: 0, data: Uint8Array.from(signature).buffer, checkChain: true, trustedCerts, extendedMode: true,
      }, engine);
      if (result.signatureVerified && result.signerCertificateVerified &&
          result.signerCertificate && isBoundTimestampSigner(result.signerCertificate, cms)) {
        return { token, at: info.genTime.toISOString() };
      }
    } catch {
      // The next authority can still stamp the same imprint and nonce.
    }
  }
  return null;
}
