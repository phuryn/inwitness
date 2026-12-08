import { createHash, sign } from "node:crypto";
import * as asn1 from "asn1js";
import {
  AlgorithmIdentifier, Attribute, Certificate, ContentInfo, EncapsulatedContentInfo, IssuerAndSerialNumber,
  SignedAndUnsignedAttributes, SignedData, SignerInfo,
} from "pkijs";
import type { SealMaterial } from "./seal-material";

export const SHA256 = "2.16.840.1.101.3.4.2.1";
export const CONTENT_TYPE = "1.2.840.113549.1.9.3";
export const MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
export const SIGNING_CERTIFICATE_V2 = "1.2.840.113549.1.9.16.2.47";
export const SIGNATURE_TIMESTAMP = "1.2.840.113549.1.9.16.2.14";
export const TIMESTAMP_INFO = "1.2.840.113549.1.9.16.1.4";

export function sha256Digest(data: Uint8Array) {
  return createHash("sha256").update(data).digest();
}

export function signingCertificateV2(certificateBytes: Uint8Array) {
  // SHA-256 is the default in ESSCertIDv2, so the DER omits the algorithm.
  return new Attribute({ type: SIGNING_CERTIFICATE_V2, values: [
    new asn1.Sequence({ value: [new asn1.Sequence({ value: [
      new asn1.Sequence({ value: [new asn1.OctetString({ valueHex: sha256Digest(certificateBytes) })] }),
    ] })] }),
  ] });
}

export function createSealCms(documentDigest: Uint8Array, { certificate, key }: SealMaterial) {
  const cert = Certificate.fromBER(certificate.raw);
  const attrs = [
    new Attribute({ type: CONTENT_TYPE, values: [new asn1.ObjectIdentifier({ value: ContentInfo.DATA })] }),
    new Attribute({ type: MESSAGE_DIGEST, values: [new asn1.OctetString({ valueHex: documentDigest })] }),
    signingCertificateV2(certificate.raw),
  ].sort((a, b) => Buffer.compare(Buffer.from(a.toSchema().toBER()), Buffer.from(b.toSchema().toBER())));
  const signedAttrs = new SignedAndUnsignedAttributes({ type: 0, attributes: attrs });
  const signedDer = new Uint8Array(signedAttrs.toSchema().toBER());
  signedDer[0] = 0x31; // RFC 5652 signs the DER SET OF tag instead of the implicit [0] tag.
  const signature = sign("sha256", signedDer, key);
  const rsa = key.asymmetricKeyType === "rsa";
  const signer = new SignerInfo({
    version: 1,
    sid: new IssuerAndSerialNumber({ issuer: cert.issuer, serialNumber: cert.serialNumber }),
    digestAlgorithm: new AlgorithmIdentifier({ algorithmId: SHA256 }),
    signatureAlgorithm: new AlgorithmIdentifier({
      algorithmId: rsa ? "1.2.840.113549.1.1.11" : "1.2.840.10045.4.3.2",
      ...(rsa ? { algorithmParams: new asn1.Null() } : {}),
    }),
    signature: new asn1.OctetString({ valueHex: signature }),
    signedAttrs,
  });
  const cms = new SignedData({
    version: 1, certificates: [cert], signerInfos: [signer],
    digestAlgorithms: [signer.digestAlgorithm],
    encapContentInfo: new EncapsulatedContentInfo({ eContentType: ContentInfo.DATA }),
  });
  return {
    signature,
    encode(token?: ContentInfo) {
      if (token) signer.unsignedAttrs = new SignedAndUnsignedAttributes({ type: 1, attributes: [
        new Attribute({ type: SIGNATURE_TIMESTAMP, values: [token.toSchema()] }),
      ] });
      return new Uint8Array(new ContentInfo({ contentType: ContentInfo.SIGNED_DATA, content: cms.toSchema() }).toSchema().toBER());
    },
  };
}
