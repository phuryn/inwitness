import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { t } from "@/i18n";
import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireDocumentAccess } from "@/lib/auth/guards";
import { canReadAllAgreements } from "@/lib/auth/permissions";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import type { AgreementDocument } from "@/lib/data/types";
import { agreementFilePrefix, DOCUMENT_BUCKET, PROOF_BUCKET } from "@/lib/domain/library-files";
import { getServerEnv } from "@/lib/env";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";
import { PdfRefusedError, prepareUploadedPdf } from "@/lib/pdf/prepare-upload";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { DocumentRow } from "@/lib/supabase/types";
import { gotenbergConverter } from "./converter";
import { invitedAgreementRows } from "./visibility";
import { AgreementInputError, checkDb } from "./request";
import { MAX_UPLOAD_BYTES, readUpload, UploadLimitError } from "./upload-body";
import { UploadBudgetError, UploadBusyError, withPreparationSlot } from "./upload-capacity";

export { MAX_UPLOAD_BYTES, readUpload, UploadLimitError } from "./upload-body";
export { UploadBudgetError } from "./upload-capacity";
const MAX_STREAMED_PDF_BYTES = 19_000_000;
// Share slots across route entry points in the web process.
const webProcess = globalThis as typeof globalThis & {
  inwitnessConversionSlots?: Map<string, number>;
  inwitnessPracticeDocument?: Promise<PreparedDocument>;
};
const conversionSlots = webProcess.inwitnessConversionSlots ??= new Map();
export { DOCUMENT_BUCKET } from "@/lib/domain/library-files";
export function proofWriteBucket(size: number) {
  return size > MAX_UPLOAD_BYTES ? PROOF_BUCKET : DOCUMENT_BUCKET;
}

export async function proofReadBucket(path: string, size?: number | null) {
  if (size != null && size <= MAX_UPLOAD_BYTES) return DOCUMENT_BUCKET;
  const { data: inProofBucket } = await getSupabaseAdmin().storage.from(PROOF_BUCKET).exists(path);
  return inProofBucket ? PROOF_BUCKET : DOCUMENT_BUCKET;
}
export function signedPdfName(fileName: string) {
  return fileName.replace(/\.pdf$/i, "") + "_signed.pdf";
}
const types = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function fileSizeLabel(bytes: number) {
  return bytes >= 1024 * 1024
    ? t("b2.fileMegabytes", { size: (bytes / (1024 * 1024)).toFixed(1) })
    : t("b2.fileKilobytes", { size: Math.max(1, Math.round(bytes / 1024)) });
}

export function documentView(row: DocumentRow): AgreementDocument {
  return {
    id: row.id, fileName: row.file_name, originalFileName: row.original_file_name ?? undefined,
    hasUploadedOriginal: Boolean(row.original_file_name || row.original_pdf_available),
    pageCount: row.page_count, fileSizeLabel: fileSizeLabel(row.byte_size), sha256: row.sha256,
  };
}

export function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function verifyDocumentFingerprint(bytes: Uint8Array, expected: string | undefined) {
  if (sha256(bytes) !== expected) throw new Error(t("b2.documentReadFailed"));
}

const documentPrefix = agreementFilePrefix;

export function uploadFile(rawName: string): { fileName: string; ext: keyof typeof types } {
  const fileName = rawName.split(/[\\/]/).at(-1)?.trim() ?? "";
  const ext = fileName.split(".").at(-1)?.toLowerCase();
  if (fileName.length > 255 || !fileName.includes(".") || /\p{Cc}/u.test(fileName) ||
      (ext !== "pdf" && ext !== "doc" && ext !== "docx")) {
    throw new AgreementInputError(t("b2.uploadFileType"));
  }
  return { fileName, ext };
}

export function stagedPath(workspaceId: string, id: string, ext: keyof typeof types, library = false) {
  if (library) return `${workspaceId}/library/${id}/incoming.${ext}`;
  const name = ext === "pdf" ? "incoming.pdf" : `original.${ext}`;
  return `${documentPrefix(workspaceId, id)}/${name}`;
}

const libraryUploadTarget = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("upload"), folderId: z.uuid().nullable() }),
  z.object({ operation: z.literal("replace"), documentId: z.uuid(), versionId: z.uuid() }),
]);
const uploadGrant = z.object({
  id: z.uuid(), fileName: z.string(), expiresAt: z.number().int(), library: libraryUploadTarget.optional(),
  inline: z.boolean().optional(),
});

function signUploadGrant(auth: VerifiedMemberAuth, grant: string) {
  return createHmac("sha256", getServerEnv().SUPABASE_SECRET_KEY)
    .update(JSON.stringify(["document-upload-v1", auth.workspaceId, auth.memberId, grant]))
    .digest("base64url");
}

export function readUploadGrant(auth: VerifiedMemberAuth, token: string) {
  const match = /^([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(signUploadGrant(auth, match[1])))) {
    throw createNotFoundAuthzError();
  }
  const grant = uploadGrant.safeParse(JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")));
  if (!grant.success || grant.data.expiresAt <= Date.now()) throw createNotFoundAuthzError();
  return grant.data;
}

const budgetMessages = {
  daily_upload_limit: "b2.dailyUploadLimit",
  document_storage_limit: "b2.documentStorageLimit",
  word_conversion_limit: "b2.wordConversionLimit",
} as const;

/** Another request already used this ticket, and may still be reading its staged file. */
export class UploadTicketUsedError extends AgreementInputError {
  constructor() {
    super(t("b2.uploadFailed"));
  }
}

export async function admitUpload(workspaceId: string, id: string, conversionSlot = 0) {
  await checkUploadBudget(workspaceId, id, conversionSlot);
}

export async function assertUploadAllowed(workspaceId: string) {
  await checkUploadBudget(workspaceId, null, 0);
}

export async function assertDocumentStorageAllowed(workspaceId: string) {
  const { error } = await getSupabaseAdmin().rpc("assert_document_storage_allowed", { p_workspace_id: workspaceId });
  checkUploadBudgetError(error);
}

async function checkUploadBudget(workspaceId: string, id: string | null, conversionSlot: number) {
  const { error } = await getSupabaseAdmin().rpc("admit_document_upload", {
    p_workspace_id: workspaceId, p_upload_id: id, p_conversion_slot: conversionSlot,
  });
  checkUploadBudgetError(error);
}

function checkUploadBudgetError(error: Parameters<typeof checkDb>[0]) {
  if (error?.code === "PT429" && Object.hasOwn(budgetMessages, error.message)) {
    throw new UploadBudgetError(t(budgetMessages[error.message as keyof typeof budgetMessages]), error.message);
  }
  // This ticket already used its start. Another try needs a new one.
  if (error?.code === "23505") throw new UploadTicketUsedError();
  checkDb(error);
}

export async function startDocumentUpload(auth: VerifiedMemberAuth, rawName: string, staged = false) {
  const { fileName, ext } = uploadFile(rawName);
  if (ext !== "pdf" && !getServerEnv().GOTENBERG_URL) throw new AgreementInputError(t("b2.wordUnavailable"));
  const id = randomUUID();
  // A PDF posted to the app uses its start once its bytes arrive. Anything staged uses it here.
  if (ext === "pdf" && !staged) await assertUploadAllowed(auth.workspaceId);
  else await admitUpload(auth.workspaceId, id);
  return { id, fileName, ext };
}

export async function issueDocumentUpload(
  auth: VerifiedMemberAuth, rawName: string, size: unknown, postsPdf: boolean, library?: z.infer<typeof libraryUploadTarget>,
) {
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) {
    throw new AgreementInputError(t("wizard.people.pdfReadError"));
  }
  if (size > MAX_UPLOAD_BYTES) throw new UploadLimitError();
  const { id, fileName, ext } = await startDocumentUpload(auth, rawName, !postsPdf);
  // Bind the transport to the ticket. A tab opened before a release still stages its PDFs.
  const inline = ext === "pdf" && postsPdf;
  const grant = Buffer.from(JSON.stringify({ id, fileName, library, inline, expiresAt: Date.now() + 15 * 60_000 })).toString("base64url");
  const ticket = `${grant}.${signUploadGrant(auth, grant)}`;
  if (inline) return { ticket, contentType: types.pdf };
  const { data, error } = await getSupabaseAdmin().storage.from(DOCUMENT_BUCKET)
    .createSignedUploadUrl(stagedPath(auth.workspaceId, id, ext, Boolean(library)), { upsert: false });
  if (error || !data?.signedUrl) throw new Error(t("b2.uploadFailed"));
  return { uploadUrl: data.signedUrl, contentType: types[ext], ticket };
}

async function findUploadedDocument(auth: VerifiedMemberAuth, id: string) {
  return getSupabaseAdmin().from("documents").select().eq("workspace_id", auth.workspaceId)
    .eq("uploaded_by", auth.memberId).eq("id", id).maybeSingle();
}

export async function finalizeDocumentUpload(auth: VerifiedMemberAuth, ticket: string, body?: Request) {
  const { id, fileName, library, inline } = readUploadGrant(auth, ticket);
  if (library) throw createNotFoundAuthzError();
  const { ext } = uploadFile(fileName);
  const existing = await findUploadedDocument(auth, id);
  checkDb(existing.error);
  if (existing.data) return documentView(existing.data);
  if (Boolean(inline) !== Boolean(body)) throw createNotFoundAuthzError();
  if (body) return saveUploadedDocument(auth, fileName, () => readUpload(body), { id, staged: false });

  const path = stagedPath(auth.workspaceId, id, ext);
  const bucket = getSupabaseAdmin().storage.from(DOCUMENT_BUCKET);
  async function removeStaged() {
    await bucket.remove([path]).catch(() => undefined);
  }
  try {
    const result = await saveUploadedDocument(auth, fileName,
      async () => readUpload(await fetchDocumentObject(path, t("b2.uploadFailed"))), { id, staged: true });
    if (ext === "pdf") await removeStaged();
    return result;
  } catch (error) {
    if (error instanceof UploadBudgetError) throw error;
    if (error instanceof AgreementInputError && !(error instanceof UploadTicketUsedError)) {
      await removeStaged();
    } else {
      // Another finalize can commit the document and remove the incoming bytes.
      const replay = await findUploadedDocument(auth, id);
      if (replay.data) return documentView(replay.data);
    }
    throw error;
  }
}

type UploadSource = Uint8Array<ArrayBuffer> | (() => Promise<Uint8Array<ArrayBuffer>>);

// A staged PDF used its ticket's start when the upload URL was issued. Its check uses
// another, under an ID made from the ticket's, so the database refuses a repeat.
function stagedCheckId(id: string) {
  return sha256(Buffer.from(`staged-check:${id}`)).slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export async function prepareDocument(
  workspaceId: string, id: string, rawName: string, source: UploadSource, sentBy?: "post" | "staging",
) {
  const isPdf = uploadFile(rawName).ext === "pdf";
  const bytes = typeof source === "function" ? await source() : source;
  return withPreparationSlot(async () => {
    // Count a PDF before checking it, so refused files can't be retried without limit.
    if (isPdf && sentBy) await admitUpload(workspaceId, sentBy === "post" ? id : stagedCheckId(id));
    return { ...await freezeUpload(workspaceId, id, rawName, bytes), bytes };
  }, workspaceId);
}

async function freezeUpload(workspaceId: string, id: string, rawName: string, bytes: Uint8Array<ArrayBuffer>) {
  const { fileName, ext } = uploadFile(rawName);
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new UploadLimitError();
  const isWord = ext !== "pdf";
  let rawPdf = bytes;
  if (isWord) {
    const { GOTENBERG_URL: url, GOTENBERG_USERNAME: username, GOTENBERG_PASSWORD: password } = getServerEnv();
    if (!url || !username || !password) throw new AgreementInputError(t("b2.wordUnavailable"));
    const concurrent = (conversionSlots.get(workspaceId) ?? 0) + 1;
    conversionSlots.set(workspaceId, concurrent);
    try {
      await admitUpload(workspaceId, id, concurrent);
      rawPdf = await gotenbergConverter(url, username, password).toPdf(bytes, fileName, types[ext]);
    } catch (error) {
      if (error instanceof UploadLimitError || error instanceof UploadBudgetError) throw error;
      throw new AgreementInputError(t("b2.wordConversionFailed"));
    } finally {
      const remaining = (conversionSlots.get(workspaceId) ?? 1) - 1;
      if (remaining) conversionSlots.set(workspaceId, remaining);
      else conversionSlots.delete(workspaceId);
    }
  }
  const pdf = await prepareUploadedPdf(rawPdf, MAX_UPLOAD_BYTES)
    .then((frozen) => ({ ...frozen, sha256: sha256(frozen.bytes) }), refuseUpload);
  return { fileName, ext, pdf };
}

function refuseUpload(error: unknown): never {
  if (!(error instanceof PdfRefusedError)) throw error;
  switch (error.reason) {
    case "size": throw new UploadLimitError();
    case "pages": throw new AgreementInputError(t("b2.pdfPageLimit", { count: MAX_PDF_PAGES }));
    case "unreadable": throw new AgreementInputError(t("wizard.people.pdfReadError"));
    case "incomplete": throw new AgreementInputError(t("b2.pdfIncomplete"));
    // Trying the same file again can't pass the image limit.
    case "heavy": throw new AgreementInputError(t(error.detail === "image" ? "b2.pdfImageTooLarge" : "b2.pdfTooHeavy"));
  }
}

export async function saveUploadedDocument(
  auth: VerifiedMemberAuth, rawName: string, source: UploadSource, upload?: { id: string; staged: boolean },
) {
  const id = upload?.id ?? randomUUID();
  const issuedId = upload?.staged ? id : undefined;
  const prepared = await prepareDocument(
    auth.workspaceId, id, rawName, source, upload && (upload.staged ? "staging" : "post"),
  );
  return storeDocument(auth, id, prepared, issuedId);
}

type PreparedDocument = Awaited<ReturnType<typeof prepareDocument>>;

export async function savePracticeDocument(auth: VerifiedMemberAuth) {
  // Only the bundled bytes and their check are shared. Retry transient check failures.
  const id = randomUUID();
  const practice = webProcess.inwitnessPracticeDocument ??= prepareDocument(auth.workspaceId, id, t("b2.sampleFileName"), async () =>
    new Uint8Array(await readFile(join(process.cwd(), "public", "samples", "sample-practice-agreement.pdf"))),
  ).catch((error) => {
    webProcess.inwitnessPracticeDocument = undefined;
    throw error;
  });
  return storeDocument(auth, id, await practice);
}

async function storeDocument(
  auth: VerifiedMemberAuth, id: string, { fileName, ext, pdf, bytes }: PreparedDocument, issuedId?: string,
) {
  const isWord = ext !== "pdf";
  const db = getSupabaseAdmin();
  const bucket = db.storage.from(DOCUMENT_BUCKET);
  const prefix = documentPrefix(auth.workspaceId, id);
  const paths = [`${prefix}/frozen.pdf`];
  paths.push(`${prefix}/original.${ext}`);
  const frozen = await bucket.upload(paths[0], pdf.bytes, { contentType: types.pdf, upsert: false });
  if (frozen.error) {
    if (!issuedId) throw new Error(t("b2.uploadFailed"));
    // On overlapping finalizations, the immutable object is authoritative.
    const canonical = new Uint8Array(await (await fetchFrozenDocument(auth.workspaceId, id)).arrayBuffer());
    pdf = {
      bytes: canonical, sha256: sha256(canonical),
      pageCount: (await PDFDocument.load(canonical)).getPageCount(),
    };
  }
  if (!isWord || !issuedId) {
    const original = issuedId
      ? await bucket.copy(stagedPath(auth.workspaceId, id, ext), paths[1])
      : await bucket.upload(paths[1], bytes, { contentType: types[ext], upsert: false });
    if (original.error && !(issuedId && (await bucket.exists(paths[1])).data)) {
      if (!issuedId) await bucket.remove(paths);
      throw new Error(t("b2.uploadFailed"));
    }
  }

  const row = {
    id, workspace_id: auth.workspaceId, uploaded_by: auth.memberId,
    file_name: isWord ? fileName.replace(/\.[^.]+$/, ".pdf") : fileName,
    original_file_name: isWord ? fileName : null,
    original_pdf_available: !isWord,
    page_count: pdf.pageCount, byte_size: pdf.bytes.byteLength, sha256: pdf.sha256,
  };
  const saved = await db.from("documents").insert(row).select().single();
  if (saved.error) {
    const confirmed = await findUploadedDocument(auth, id);
    if (confirmed.data) return documentView(confirmed.data);
    if (!issuedId && !confirmed.error) await bucket.remove(paths);
    throw new Error(t("b2.uploadFailed"));
  }
  return documentView(saved.data);
}

export async function requireMemberDocument(id: string, auth: VerifiedMemberAuth) {
  const { document } = await requireDocumentAccess(id, auth, "documents:read");
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("documents").select()
    .eq("workspace_id", auth.workspaceId).eq("id", document.id).maybeSingle();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
  const { data: agreements, error: agreementError } = await db.from("agreements")
    .select("id, sender_id, sent_at, status, document_id").eq("workspace_id", auth.workspaceId)
    .or(`document_id.eq.${document.id},template_base_document_id.eq.${document.id}`);
  checkDb(agreementError);
  const references = agreements ?? [];
  if (references.some((row) => row.sender_id === auth.memberId) ||
      (data.uploaded_by === auth.memberId && !references.length) ||
      (canReadAllAgreements(auth, data.workspace_id) && references.some((row) => row.sent_at && row.document_id === document.id))) return data;
  if (references.some((row) => row.status === "waiting" && row.document_id === document.id) &&
      (await invitedAgreementRows(auth, { documentId: document.id })).length) return data;
  throw createNotFoundAuthzError();
}

export async function fetchFrozenDocument(workspaceId: string, documentId: string) {
  const path = `${documentPrefix(workspaceId, documentId)}/frozen.pdf`;
  return fetchDocumentObject(path, t("b2.documentReadFailed"));
}

export async function copyFrozenDocument(workspaceId: string, sourceId: string, targetId: string) {
  const bucket = getSupabaseAdmin().storage.from(DOCUMENT_BUCKET);
  const target = `${documentPrefix(workspaceId, targetId)}/frozen.pdf`;
  const { error } = await bucket.copy(`${documentPrefix(workspaceId, sourceId)}/frozen.pdf`, target);
  if (error) throw new Error(t("closure.copyFailed"));
  return target;
}

export async function copyPreparedDocumentFiles(workspaceId: string, targetId: string, files: {
  source: string; leaf: string;
}[]) {
  await admitUpload(workspaceId, targetId);
  const prefix = documentPrefix(workspaceId, targetId);
  return copyDocumentFiles(files.map(({ source, leaf }) => ({ source, target: `${prefix}/${leaf}` })));
}

export async function copyDocumentFiles(files: { source: string; target: string }[]) {
  const bucket = getSupabaseAdmin().storage.from(DOCUMENT_BUCKET);
  const targets = files.map(({ target }) => target);
  const results = await Promise.all(files.map(({ source, target }) => bucket.copy(source, target)));
  if (results.some(({ error }) => error)) {
    await bucket.remove(targets).catch(() => undefined);
    throw new Error(t("b2.uploadFailed"));
  }
  return targets;
}

async function signedDocumentUrl(path: string, errorMessage: string, fileName?: string, lifetime = 60, bucketName = DOCUMENT_BUCKET) {
  const bucket = getSupabaseAdmin().storage.from(bucketName);
  const { data, error } = await (fileName === undefined
    ? bucket.createSignedUrl(path, lifetime)
    : bucket.createSignedUrl(path, lifetime, { download: fileName }))
    .catch(() => { throw new Error(errorMessage); });
  if (error) throw new Error(errorMessage);
  if (fileName === undefined) return data.signedUrl;
  const url = URL.parse(data.signedUrl);
  if (!url) throw new Error(errorMessage);
  // The SDK applies encodeURI after encoding the download parameter.
  url.searchParams.set("download", fileName);
  return url.href;
}

export async function fetchDocumentObject(path: string, errorMessage: string, bucketName = DOCUMENT_BUCKET) {
  const signedUrl = await signedDocumentUrl(path, errorMessage, undefined, 60, bucketName);
  const response = await fetch(signedUrl, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
  }).catch(() => { throw new Error(errorMessage); });
  if (!response.ok) throw new Error(errorMessage);
  return response;
}

export function frozenPdfResponse(document: Pick<DocumentRow, "id" | "workspace_id" | "file_name" | "byte_size">, streamOnly = false) {
  return storedPdfResponse({
    path: `${documentPrefix(document.workspace_id, document.id)}/frozen.pdf`,
    fileName: document.file_name, byteSize: document.byte_size,
    disposition: "inline", errorMessage: t("b2.documentReadFailed"), streamOnly,
  });
}

export function originalDocumentResponse(document: DocumentRow) {
  const name = document.original_file_name ?? document.file_name;
  const { ext } = uploadFile(name);
  if (!document.original_file_name && !document.original_pdf_available) throw createNotFoundAuthzError();
  return storedPdfResponse({
    path: `${documentPrefix(document.workspace_id, document.id)}/original.${ext}`,
    fileName: name, byteSize: null, disposition: "attachment", contentType: types[ext],
    errorMessage: t("b2.documentReadFailed"),
  });
}

function verifiedPdfStream(byteSize: number, expectedSha256: string, errorMessage: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  let lastByte: number | undefined;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (!chunk.byteLength) return;
      bytes += chunk.byteLength;
      if (bytes > byteSize) throw new Error(errorMessage);
      hash.update(chunk);
      if (bytes < byteSize) {
        controller.enqueue(chunk);
      } else {
        // The client must receive fewer than Content-Length bytes if verification fails.
        lastByte = chunk[chunk.length - 1];
        controller.enqueue(chunk.subarray(0, -1));
      }
    },
    flush(controller) {
      if (bytes !== byteSize || hash.digest("hex") !== expectedSha256) throw new Error(errorMessage);
      if (lastByte !== undefined) controller.enqueue(Uint8Array.of(lastByte));
    },
  });
}

export function fileDisposition(disposition: "inline" | "attachment", fileName: string) {
  const name = encodeURIComponent(fileName.toWellFormed())
    .replace(/['()*]/g, (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase());
  return `${disposition}; filename*=UTF-8''${name}`;
}

export async function storedPdfResponse({
  path, fileName, byteSize, disposition, errorMessage, contentType = "application/pdf", streamOnly = false, grantExpiresAt,
  bucketName = DOCUMENT_BUCKET, expectedSha256,
}: {
  path: string; fileName: string; byteSize: number | null;
  disposition: "inline" | "attachment"; errorMessage: string; contentType?: string;
  streamOnly?: boolean; grantExpiresAt?: number;
  bucketName?: string; expectedSha256?: string;
}) {
  const headers = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
  const mustStream = streamOnly || expectedSha256 !== undefined;
  if (mustStream || byteSize === null || byteSize <= MAX_STREAMED_PDF_BYTES) {
    const pdf = await fetchDocumentObject(path, errorMessage, bucketName);
    if (!pdf.body) throw new Error(errorMessage);
    const actualSize = Number(pdf.headers.get("content-length"));
    if (mustStream || (Number.isSafeInteger(actualSize) && actualSize > 0 && actualSize <= MAX_STREAMED_PDF_BYTES)) {
      if (grantExpiresAt !== undefined && grantExpiresAt <= Date.now()) {
        await pdf.body.cancel().catch(() => undefined);
        throw createNotFoundAuthzError();
      }
      // Undici can cancel an unlocked fetch body when its Response is collected.
      // Lock the stream before signing rechecks access and Next starts writing it.
      let transform: TransformStream<Uint8Array, Uint8Array>;
      if (expectedSha256 !== undefined) {
        const hasUnencodedLength = pdf.headers.has("content-length") && !pdf.headers.has("content-encoding");
        if (byteSize === null || (hasUnencodedLength && actualSize !== byteSize)) {
          await pdf.body.cancel().catch(() => undefined);
          throw new Error(errorMessage);
        }
        transform = verifiedPdfStream(byteSize, expectedSha256, errorMessage);
      } else {
        transform = new TransformStream<Uint8Array, Uint8Array>();
      }
      const body = pdf.body.pipeThrough(transform);
      return new Response(body, {
        headers: {
          ...headers, "content-type": contentType, "x-content-type-options": "nosniff",
          "content-disposition": fileDisposition(disposition, fileName),
          ...(expectedSha256 !== undefined && { "content-length": String(byteSize) }),
        },
      });
    }
    await pdf.body.cancel().catch(() => undefined);
  }
  const remaining = grantExpiresAt === undefined ? Infinity : grantExpiresAt - Date.now();
  if (remaining <= 0) throw createNotFoundAuthzError();
  const lifetime = Math.min(60, Math.floor(remaining / 1000));
  if (lifetime < 1) {
    return storedPdfResponse({ path, fileName, byteSize, disposition, errorMessage, contentType, grantExpiresAt, bucketName, streamOnly: true });
  }
  const location = await signedDocumentUrl(path, errorMessage, fileName, lifetime, bucketName);
  if (grantExpiresAt !== undefined) {
    // Storage starts its clock when it signs. Check the returned expiry after the network round trip.
    const payload = new URL(location).searchParams.get("token")?.split(".")[1];
    let expiresAt = NaN;
    if (payload) {
      try { expiresAt = Number(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).exp) * 1000; }
      catch { /* Fall back to an app-only stream when Storage does not return a readable expiry. */ }
    }
    if (grantExpiresAt <= Date.now()) throw createNotFoundAuthzError();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > grantExpiresAt) {
      return storedPdfResponse({ path, fileName, byteSize, disposition, errorMessage, contentType, grantExpiresAt, bucketName, streamOnly: true });
    }
  }
  return new Response(null, { status: 302, headers: { ...headers, location } });
}

export function uploadErrorResponse(error: unknown) {
  const status = error instanceof AuthzError ? error.status : error instanceof UploadLimitError ? 413 :
    error instanceof UploadBudgetError ? 429 : error instanceof AgreementInputError ? 400 : 500;
  const message = error instanceof AuthzError || error instanceof AgreementInputError
    ? error.message : t("b2.uploadFailed");
  return Response.json({ error: message, ...(error instanceof UploadBusyError && { code: "upload_busy" }) }, { status });
}
