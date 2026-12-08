import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { t } from "@/i18n";
import type { AgreementEvidence } from "@/lib/data/agreement-evidence";
import { completionFileName } from "@/lib/data/completion-files";
import { buildSampleP1Emails } from "@/lib/email/sample-data";
import { drawCompletionCertificate } from "@/lib/pdf/certificate";
import { createNodePdfStampFontLoader, loadNodeCertificateDocumentFont } from "@/lib/pdf/fonts-node";

const loadFonts = createNodePdfStampFontLoader();
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function GET(request: Request) {
  const reference = new URL(request.url).searchParams.get("reference");
  if (process.env.NODE_ENV !== "development" || !reference) return new Response(t("auth.notFound"), { status: 404 });
  const samples = buildSampleP1Emails();
  const sample = [samples.completedSenderBrightline, samples.completedSenderFirstRun, samples.completionCopyAttached]
    .find((email) => email.attachments[1]?.fileName === completionFileName("", reference, "certificate"));
  if (!sample) return new Response(t("auth.notFound"), { status: 404 });

  const signed = sample.attachments[0];
  const base = new URL(signed.href).pathname.split("/").at(-1)!;
  const [signedBytes, source, fonts, document] = await Promise.all([
    readFile(join(process.cwd(), "public", "samples", "completed", base)),
    readFile(join(process.cwd(), "public", "samples", base.replace(/-signed\.pdf$/u, ".pdf"))),
    loadFonts(), loadNodeCertificateDocumentFont(),
  ]);
  const time = "2026-12-04T09:14:00Z";
  const evidence: AgreementEvidence = {
    agreementId: reference, reference, title: sample.subject,
    organization: { id: "sample", name: sample.orgName },
    sender: { id: "sender", name: sample.fromDisplay, email: sample.fromAddress },
    createdAt: time, sentAt: time, completedAt: time,
    files: {
      original: {
        id: "sample", fileName: base.replace(/-signed\.pdf$/u, ".pdf"),
        pageCount: 1, fileSizeLabel: "", sha256: sha256(source),
      },
      signed: { fileName: signed.fileName, sha256: sha256(signedBytes), byteSize: signedBytes.length },
    },
    signers: (sample.signers ?? []).map((signer, index) => ({
      ...signer, id: String(index), email: `signer${index + 1}@example.test`,
      isOrgMember: false, status: "signed", identification: "email_link",
      adoptedStyle: index === 0 ? "script" : "serif",
      signedAt: time, consentedAt: time, consentVersion: 1, openedAt: time, sentAt: time,
      ip: "192.0.2.3", device: "Chrome on Windows",
    })),
    copyRecipients: [],
    events: [],
  };
  const pdf = await drawCompletionCertificate(evidence, new URL("/how-signing-works", request.url).href, { ...fonts, document });
  return new Response(Buffer.from(await pdf.save()), {
    headers: {
      "content-type": "application/pdf", "cache-control": "private, no-store",
      "content-disposition": `attachment; filename="${completionFileName("", reference, "certificate")}"`,
    },
  });
}
