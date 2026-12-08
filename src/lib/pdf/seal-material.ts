import { createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";

export type SealMaterial = { certificate: X509Certificate; key: KeyObject };

// Keep parsed material on the server and avoid reparsing it on each request.
let cached: { pemCertificate: string; pemKey: string; material: SealMaterial } | undefined;

export function readSealMaterial(pemCertificate: string, pemKey: string): SealMaterial {
  if (cached?.pemCertificate === pemCertificate && cached.pemKey === pemKey) return cached.material;
  const certificatePem = Buffer.from(pemCertificate, "base64");
  const pkcs8 = Buffer.from(pemKey, "base64");
  if (!certificatePem.toString("ascii", 0, 27).startsWith("-----BEGIN CERTIFICATE-----")) throw new Error("Expected a PEM certificate.");
  if (!pkcs8.toString("ascii", 0, 27).startsWith("-----BEGIN PRIVATE KEY-----")) throw new Error("Expected PKCS#8.");
  const certificate = new X509Certificate(certificatePem);
  const key = createPrivateKey(pkcs8);
  const details = key.asymmetricKeyDetails;
  const supported = (key.asymmetricKeyType === "rsa" && (details?.modulusLength ?? 0) >= 2048) ||
    (key.asymmetricKeyType === "ec" && details?.namedCurve === "prime256v1");
  if (!supported || !certificate.checkPrivateKey(key)) throw new Error("Unsupported or mismatched seal key.");
  const material = { certificate, key };
  cached = { pemCertificate, pemKey, material };
  return material;
}

export function certificateCovers(certificate: X509Certificate, at: number, days = 0) {
  return certificate.validFromDate.getTime() <= at &&
    certificate.validToDate.getTime() > at + days * 86_400_000;
}
