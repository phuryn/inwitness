import "server-only";

import { t } from "@/i18n";
import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { DEFAULT_SEAL_TSAS, getServerEnv } from "@/lib/env";
import { drawCombinedProof } from "@/lib/pdf/completion-bundle";
import { drawCompletionCertificate } from "@/lib/pdf/certificate";
import { fetchCertificateLogo } from "@/lib/pdf/certificate-logo";
import { createNodePdfStampFontLoader, loadNodeCertificateDocumentFont } from "@/lib/pdf/fonts-node";
import { sealAgreementPdf } from "@/lib/pdf/seal";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow } from "@/lib/supabase/types";
import { completionFileName, type CompletionFile } from "../completion-files";
import { readAgreementEvidence } from "./agreement-evidence";
import { readAgreementRow, readFinalObject, sealSignerList, signedPdfResponse, SealUnavailableError } from "./completion";
import { proofReadBucket, proofWriteBucket, sha256, storedPdfResponse } from "./documents";
import { checkDb } from "./request";
import { withCommittedSignerMarks } from "./signing-projection";
import { withCommittedDrawings } from "./committed-drawings";

const loadFonts = createNodePdfStampFontLoader();
const publishing = new Map<string, Promise<AgreementRow>>();
type ProofFile = Exclude<CompletionFile, "signed">;

function proofPath(row: AgreementRow, file: ProofFile) {
  return `${row.workspace_id}/${row.document_id}/${file}-${row.id}.pdf`;
}

function signingMaterial() {
  const env = getServerEnv();
  if (!env.seal) throw new SealUnavailableError();
  return {
    material: env.seal, authorities: env.SEAL_TSA_URLS ?? DEFAULT_SEAL_TSAS,
    contact: new URL("/how-signing-works", env.APP_BASE_URL).href,
  };
}

export async function readProofObject(row: AgreementRow, file: ProofFile, bucketName?: string) {
  const path = proofPath(row, file);
  const bucket = bucketName ?? await proofReadBucket(path, file === "certificate" ? row.certificate_byte_size : row.combined_byte_size);
  const { data, error } = await getSupabaseAdmin().storage.from(bucket).download(path);
  if (error || !data) throw new Error(t("proof.unavailable"));
  return new Uint8Array(await data.arrayBuffer());
}

async function makeCertificate(row: AgreementRow) {
  const { material, authorities, contact } = signingMaterial();
  const [evidence, document, fields] = await Promise.all([
    readAgreementEvidence(row, undefined, row.completed_at ?? undefined), loadNodeCertificateDocumentFont(),
    getSupabaseAdmin().from("agreement_fields").select("type, signer_id, value")
      .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id)
      .in("type", ["signature", "initials"]).not("value", "is", null).order("position"),
  ]);
  checkDb(fields.error);
  const signers = await withCommittedDrawings(row, withCommittedSignerMarks(evidence.signers, fields.data ?? []));
  const [logo, fonts] = await Promise.all([
    fetchCertificateLogo(evidence.organization.logoUrl), loadFonts(signers.map(({ adoptedStyle }) => adoptedStyle)),
  ]);
  const pdf = await drawCompletionCertificate({ ...evidence, signers }, contact, { ...fonts, document }, logo);
  return (await sealAgreementPdf(pdf, {
    reference: row.reference, signers: sealSignerList(signers), originalSha256: evidence.files.original.sha256, contact,
  }, material, authorities)).bytes;
}

async function makeCombined(row: AgreementRow) {
  const { material, authorities, contact } = signingMaterial();
  const [signed, certificate] = await Promise.all([readFinalObject(row), readProofObject(row, "certificate")]);
  if (sha256(signed) !== row.signed_pdf_sha256 || sha256(certificate) !== row.certificate_sha256) {
    throw new Error(t("proof.unavailable"));
  }
  const { pdf, properties } = await drawCombinedProof(signed, certificate, row.title);
  return (await sealAgreementPdf(pdf, { ...properties, reference: row.reference, contact }, material, authorities)).bytes;
}

async function publish(row: AgreementRow, file: ProofFile) {
  const db = getSupabaseAdmin();
  const path = proofPath(row, file);
  const sizeColumn = file === "certificate" ? "certificate_byte_size" : "combined_byte_size";
  const current = await readAgreementRow(row.workspace_id, row.id);
  if (current.status !== "completed" || !current.certificate_required) throw createNotFoundAuthzError();
  if (current[sizeColumn]) return current;

  // Storage returns data=false with a not-found error for an absent object.
  // Other failures are thrown by exists().
  const existingBucket = await proofReadBucket(path);
  const { data: exists } = await db.storage.from(existingBucket).exists(path);
  let bytes: Uint8Array;
  if (exists) {
    bytes = await readProofObject(current, file, existingBucket);
  } else {
    bytes = await (file === "certificate" ? makeCertificate(current) : makeCombined(current));
    const destination = proofWriteBucket(bytes.byteLength);
    const uploaded = await db.storage.from(destination).upload(path, bytes, { contentType: "application/pdf", cacheControl: "0", upsert: false });
    if (uploaded.error) bytes = await readProofObject(current, file, destination);
  }

  const fingerprint = file === "certificate" ? sha256(bytes) : null;
  const values = file === "certificate"
    ? { certificate_sha256: fingerprint, certificate_byte_size: bytes.byteLength }
    : { combined_byte_size: bytes.byteLength };
  const result = await db.from("agreements").update(values).eq("id", current.id)
    .eq("workspace_id", current.workspace_id).eq("status", "completed").is(sizeColumn, null).select().maybeSingle();
  checkDb(result.error);
  const saved = result.data ?? await readAgreementRow(current.workspace_id, current.id);
  if (saved.status !== "completed" || saved[sizeColumn] !== bytes.byteLength ||
      (fingerprint && saved.certificate_sha256 !== fingerprint)) throw new Error(t("proof.unavailable"));
  return saved;
}

function ensureProof(row: AgreementRow, file: ProofFile) {
  const key = `${row.workspace_id}:${row.id}:${file}`;
  const existing = publishing.get(key);
  if (existing) return existing;
  const pending = publish(row, file).finally(() => publishing.delete(key));
  publishing.set(key, pending);
  return pending;
}

/** Called after Finish, by the drain and on demand by authorized downloads. */
export function ensureCompletionCertificate(row: AgreementRow) {
  if (row.status !== "completed" || !row.certificate_required || row.certificate_sha256) return Promise.resolve(row);
  return ensureProof(row, "certificate");
}

export async function readExportCertificate(row: AgreementRow) {
  if (!row.certificate_required) return makeCertificate(row);
  return readProofObject(await ensureCompletionCertificate(row), "certificate");
}

export async function drainDueCompletionCertificates(deadline: number) {
  const { data, error } = await getSupabaseAdmin().from("agreements").select()
    .eq("status", "completed").eq("certificate_required", true).is("certificate_sha256", null)
    .order("completed_at").limit(20);
  checkDb(error);
  for (const row of data ?? []) {
    if (Date.now() >= deadline) break;
    await ensureCompletionCertificate(row).catch(() => undefined);
  }
}

export async function completionFileResponse(row: AgreementRow, file: CompletionFile, grantExpiresAt?: number) {
  if (file === "signed") return signedPdfResponse(row, grantExpiresAt);
  if (row.status !== "completed" || !row.certificate_required) throw createNotFoundAuthzError();
  const withCertificate = await ensureCompletionCertificate(row);
  const ready = file === "combined" && !withCertificate.combined_byte_size
    ? await ensureProof(withCertificate, file) : withCertificate;
  const path = proofPath(ready, file);
  const byteSize = (file === "combined" ? ready.combined_byte_size : ready.certificate_byte_size) ?? null;
  return storedPdfResponse({
    path, bucketName: await proofReadBucket(path, byteSize),
    fileName: completionFileName(ready.title, ready.reference, file), byteSize,
    disposition: "attachment", errorMessage: t("proof.unavailable"), grantExpiresAt,
  });
}
