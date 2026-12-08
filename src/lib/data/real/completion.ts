import "server-only";

import { channel } from "node:diagnostics_channel";
import { joinNames, t } from "@/i18n";
import { createNotFoundAuthzError } from "@/lib/auth/errors";
import type { MemberProfile } from "@/lib/auth/session";
import { DEFAULT_SEAL_TSAS, getServerEnv } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow } from "@/lib/supabase/types";
import type { EvidenceSigner } from "../agreement-evidence";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { senderValueSchema } from "@/lib/domain/templates";
import { drawAgreementPdf } from "@/lib/pdf/stamp";
import { readStoredSeal, sealAgreementPdf, type SealEvidence } from "@/lib/pdf/seal";
import { completionFileName } from "../completion-files";
import { readAgreementEvidence } from "./agreement-evidence";
import {
  DOCUMENT_BUCKET, proofReadBucket, proofWriteBucket, sha256, signedPdfName, storedPdfResponse, verifyDocumentFingerprint,
} from "./documents";
import { fieldView, withCommittedSignerMarks } from "./signing-projection";
import { withCommittedDrawings } from "./committed-drawings";
import { checkDb } from "./request";

const loadFonts = createNodePdfStampFontLoader();
const completionTrace = channel("inwitness:completion");

function measure(stage: string, start: number) {
  if (completionTrace.hasSubscribers) completionTrace.publish({ stage, ms: performance.now() - start });
}

export { signedPdfName };

export function sealSignerList(signers: readonly EvidenceSigner[]) {
  return joinNames(signers.map((signer) => t("seal.signer", {
    name: signer.name, email: signer.email,
    method: t(signer.identification === "member" ? "seal.member" : "seal.emailLink"),
    ip: signer.ip ?? t("seal.ipUnavailable"),
  })));
}

export class SealUnavailableError extends Error {
  constructor() {
    super(t("b3.sealUnavailable"));
  }
}

function finalPath(row: AgreementRow) {
  return [row.workspace_id, row.document_id, "signed-" + row.id + ".pdf"].join("/");
}

export async function readAgreementRow(workspaceId: string, agreementId: string) {
  const { data, error } = await getSupabaseAdmin().from("agreements").select()
    .eq("workspace_id", workspaceId).eq("id", agreementId).maybeSingle();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
  return data;
}

/** Publish the same immutable object even if the previous attempt stopped after upload. */
export async function completeAgreement(
  row: AgreementRow, { fresh = false, sender }: { fresh?: boolean; sender?: MemberProfile } = {},
): Promise<AgreementRow> {
  if (row.status !== "waiting" || !row.completion_event_id) return row;
  const db = getSupabaseAdmin();
  const bucket = db.storage.from(DOCUMENT_BUCKET);
  const path = finalPath(row);
  const existingBucket = fresh ? null : await proofReadBucket(path);
  const exists = existingBucket && (await db.storage.from(existingBucket).exists(path)).data;

  let bytes: Uint8Array;
  let seal: SealEvidence | null;
  if (exists) {
    bytes = await readFinalObject(row, existingBucket);
    seal = await readStoredSeal(bytes);
  } else {
    const start = performance.now();
    const [frozen, fields, evidence] = await Promise.all([
      bucket.download(`${row.workspace_id}/${row.document_id}/frozen.pdf`),
      db.from("agreement_fields").select().eq("workspace_id", row.workspace_id)
        .eq("agreement_id", row.id).not("value", "is", null).order("position"),
      readAgreementEvidence(row, sender ? Promise.resolve(sender) : undefined),
    ]);
    checkDb(fields.error);
    const committedFields = fields.data ?? [];
    const env = getServerEnv();
    if (!env.seal) throw new SealUnavailableError();
    if (frozen.error || !frozen.data) throw new Error(t("b2.documentReadFailed"));
    const source = new Uint8Array(await frozen.data.arrayBuffer());
    try {
      verifyDocumentFingerprint(source, evidence.files.original.sha256);
    } catch (error) {
      console.error("Frozen PDF fingerprint mismatch", { agreementId: row.id });
      throw error;
    }
    measure("read frozen PDF and committed fields", start);
    const signers = await withCommittedDrawings(row, withCommittedSignerMarks(evidence.signers, committedFields));
    const pdf = await drawAgreementPdf(source, {
      code: row.reference, fields: committedFields.map((field) => ({ ...fieldView(field), value: field.value ?? undefined })), signers,
      senderValueRects: senderValueSchema.array().parse(row.sender_values ?? []).map(({ rect }) => rect),
    }, loadFonts, measure);
    ({ bytes, seal } = await sealAgreementPdf(pdf, {
      reference: row.reference, signers: sealSignerList(signers), originalSha256: evidence.files.original.sha256,
      contact: new URL("/how-signing-works", env.APP_BASE_URL).href,
    }, env.seal, env.SEAL_TSA_URLS ?? DEFAULT_SEAL_TSAS, measure));
    const destination = proofWriteBucket(bytes.byteLength);
    const upload = await db.storage.from(destination).upload(path, bytes, { contentType: "application/pdf", upsert: false });
    if (upload.error) {
      bytes = await readFinalObject(row, destination);
      seal = await readStoredSeal(bytes);
    }
  }

  const { data, error } = await db.rpc("finalize_agreement", {
    p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_sha256: sha256(bytes), p_byte_size: bytes.byteLength,
    p_seal_time_source: seal?.source ?? null, p_sealed_at: seal?.at ?? null, p_with_certificate: true,
  });
  checkDb(error);
  if (!data) throw new Error(t("b3.completionFailed"));
  return data;
}

export async function drainDueAgreementCompletions(deadline: number) {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("agreements").select()
    .eq("status", "waiting").lt("completion_started_at", new Date(Date.now() - 60_000).toISOString())
    .order("completion_retry_at", { nullsFirst: true }).order("completion_started_at").order("id").limit(20);
  checkDb(error);
  for (const row of data ?? []) {
    if (Date.now() >= deadline) break;
    try {
      await completeAgreement(row);
    } catch {
      console.error("Agreement completion failed, moving to the back of the retry queue", { agreementId: row.id });
      const attempted = new Date().toISOString();
      try {
        const { error: updateError } = await db.from("agreements").update({ completion_retry_at: attempted })
          .eq("workspace_id", row.workspace_id).eq("id", row.id).eq("status", "waiting")
          .or(`completion_retry_at.is.null,completion_retry_at.lt.${attempted}`);
        checkDb(updateError);
      } catch {
        console.error("Could not rotate the completion retry", { agreementId: row.id });
      }
    }
  }
}

export async function readFinalObject(row: AgreementRow, bucketName?: string) {
  const path = finalPath(row);
  const bucket = bucketName ?? await proofReadBucket(path, row.signed_pdf_byte_size);
  const { data, error } = await getSupabaseAdmin().storage.from(bucket).download(path);
  if (error || !data) throw new Error(t("b3.completionFailed"));
  return new Uint8Array(await data.arrayBuffer());
}

export async function signedPdfResponse(row: AgreementRow, grantExpiresAt?: number) {
  if (row.status !== "completed") throw createNotFoundAuthzError();
  const path = finalPath(row);
  const bucketName = await proofReadBucket(path, row.signed_pdf_byte_size);
  if (row.certificate_required) return storedPdfResponse({
    path, bucketName, fileName: completionFileName(row.title, row.reference, "signed"),
    byteSize: row.signed_pdf_byte_size, disposition: "attachment", errorMessage: t("b3.completionFailed"), grantExpiresAt,
  });
  const db = getSupabaseAdmin();
  const document = await db.from("documents").select("file_name").eq("workspace_id", row.workspace_id)
    .eq("id", row.document_id).single();
  checkDb(document.error);
  if (!document.data) throw createNotFoundAuthzError();
  return storedPdfResponse({
    path, bucketName, fileName: signedPdfName(document.data.file_name),
    byteSize: row.signed_pdf_byte_size, disposition: "attachment", errorMessage: t("b3.completionFailed"), grantExpiresAt,
  });
}
