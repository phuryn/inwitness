import { createHash, randomBytes, webcrypto } from "node:crypto";
import { createServer } from "node:http";
import * as asn1 from "asn1js";
import {
  AlgorithmIdentifier, Attribute, AttributeTypeAndValue, BasicConstraints, Certificate, ContentInfo, CryptoEngine,
  EncapsulatedContentInfo, Extension, ExtKeyUsage, IssuerAndSerialNumber, PKIStatusInfo,
  SignedAndUnsignedAttributes, SignedData, SignerInfo, TimeStampReq, TimeStampResp, TSTInfo,
} from "pkijs";

const engine = new CryptoEngine({ name: "test", crypto: webcrypto });
const sha256 = "2.16.840.1.101.3.4.2.1";
const tstInfoType = "1.2.840.113549.1.9.16.1.4";
const hash = (bytes) => createHash("sha256").update(bytes).digest();
const serial = () => new asn1.Integer({ valueHex: Buffer.concat([Buffer.of(1), randomBytes(15)]) });
const pem = (type, bytes) =>
  `-----BEGIN ${type}-----\n${Buffer.from(bytes).toString("base64").match(/.{1,64}/g).join("\n")}\n-----END ${type}-----\n`;

async function certificateFixture(name, { parent, ca = false, tsa = false, rsa = false,
  days = 365, validFromDays = -1, padding = 0, now = Date.now() } = {}) {
  const keys = await webcrypto.subtle.generateKey(rsa ? {
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256",
  } : { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const certificate = new Certificate();
  certificate.version = 2;
  certificate.serialNumber = serial();
  certificate.subject.typesAndValues.push(new AttributeTypeAndValue({
    type: "2.5.4.3", value: new asn1.Utf8String({ value: name }),
  }));
  certificate.issuer = parent?.certificate.subject ?? certificate.subject;
  certificate.notBefore.value = new Date(now + validFromDays * 86400000);
  certificate.notAfter.value = new Date(now + days * 86400000);
  certificate.extensions = [
    new Extension({ extnID: "2.5.29.19", critical: true, extnValue: new BasicConstraints({ cA: ca }).toSchema().toBER() }),
    new Extension({ extnID: "2.5.29.15", critical: true,
      extnValue: new asn1.BitString({ valueHex: Uint8Array.of(ca ? 0x06 : 0xc0), unusedBits: ca ? 1 : 6 }).toBER(),
    }),
  ];
  if (tsa) certificate.extensions.push(new Extension({ extnID: "2.5.29.37", critical: true,
    extnValue: new ExtKeyUsage({ keyPurposes: ["1.3.6.1.5.5.7.3.8"] }).toSchema().toBER(),
  }));
  if (padding) certificate.extensions.push(new Extension({ extnID: "1.3.6.1.4.1.55555.1",
    extnValue: new asn1.OctetString({ valueHex: new Uint8Array(padding) }).toBER(),
  }));
  await certificate.subjectPublicKeyInfo.importKey(keys.publicKey, engine);
  await certificate.sign(parent?.keys.privateKey ?? keys.privateKey, "SHA-256", engine);
  return { certificate, keys };
}

export async function makeSealTestIdentity(options = {}) {
  const { certificate, keys } = await certificateFixture("Inwitness Seal (test)", { rsa: true, ...options });
  const publicCertificate = pem("CERTIFICATE", certificate.toSchema().toBER());
  const key = pem("PRIVATE KEY", await webcrypto.subtle.exportKey("pkcs8", keys.privateKey));
  return { publicCertificate, env: {
    SEAL_CERTIFICATE: Buffer.from(publicCertificate).toString("base64"),
    SEAL_PRIVATE_KEY: Buffer.from(key).toString("base64"),
  } };
}

export async function startSealTestTsa({ padding = 0 } = {}) {
  const root = await certificateFixture("Inwitness TSA test root", { ca: true });
  const { certificate, keys } = await certificateFixture("Inwitness TSA test", { parent: root, tsa: true, padding });
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      const request = TimeStampReq.fromBER(Buffer.concat(await Array.fromAsync(req)));
      requests.push(request);
      if (req.url === "/down") { res.writeHead(503).end(); return; }
      const info = new TSTInfo({
        version: 1, policy: "1.3.6.1.4.1.55555.2", serialNumber: serial(), genTime: new Date(),
        nonce: req.url === "/wrong-nonce" ? serial() : request.nonce,
        messageImprint: request.messageImprint,
      });
      if (req.url === "/wrong-imprint") info.messageImprint.hashedMessage = new asn1.OctetString({ valueHex: new Uint8Array(32) });
      const eContent = info.toSchema().toBER();
      const attributes = [
        new Attribute({ type: "1.2.840.113549.1.9.3", values: [new asn1.ObjectIdentifier({ value: tstInfoType })] }),
        new Attribute({ type: "1.2.840.113549.1.9.4", values: [new asn1.OctetString({ valueHex: hash(new Uint8Array(eContent)) })] }),
        new Attribute({ type: "1.2.840.113549.1.9.16.2.47", values: [
          new asn1.Sequence({ value: [new asn1.Sequence({ value: [
            new asn1.Sequence({ value: [new asn1.OctetString({ valueHex: hash(new Uint8Array(certificate.toSchema().toBER())) })] }),
          ] })] }),
        ] }),
      ].sort((a, b) => Buffer.compare(Buffer.from(a.toSchema().toBER()), Buffer.from(b.toSchema().toBER())));
      const signer = new SignerInfo({
        version: 1, sid: new IssuerAndSerialNumber({ issuer: certificate.issuer, serialNumber: certificate.serialNumber }),
        digestAlgorithm: new AlgorithmIdentifier({ algorithmId: sha256 }),
        signedAttrs: new SignedAndUnsignedAttributes({ type: 0, attributes }),
      });
      const encapContentInfo = new EncapsulatedContentInfo({ eContentType: tstInfoType });
      // Keep RFC 3161 eContent primitive DER. PKI.js uses constructed BER when it is a constructor option.
      encapContentInfo.eContent = new asn1.OctetString({ valueHex: eContent });
      const cms = new SignedData({
        version: 3, certificates: [certificate, root.certificate], signerInfos: [signer],
        encapContentInfo,
      });
      await cms.sign(keys.privateKey, 0, "SHA-256", undefined, engine);
      if (req.url === "/bad-signature") signer.signature.valueBlock.valueHexView[0] ^= 1;
      const token = new ContentInfo({ contentType: ContentInfo.SIGNED_DATA, content: cms.toSchema() });
      const reply = new TimeStampResp({ status: new PKIStatusInfo({ status: 0 }), timeStampToken: token });
      res.writeHead(200, { "content-type": "application/timestamp-reply" }).end(Buffer.from(reply.toSchema().toBER()));
    } catch (error) {
      res.writeHead(500).end(error instanceof Error ? error.message : "Test TSA failure");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests, rootCertificate: pem("CERTIFICATE", root.certificate.toSchema().toBER()),
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
