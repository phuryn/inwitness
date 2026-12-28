import "server-only";

import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { t } from "@/i18n";
import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { libraryName } from "@/lib/domain/library";
import { agreementFileCopies, libraryFilePaths } from "@/lib/domain/library-files";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { LibraryDocumentRow } from "@/lib/supabase/types";
import {
  admitUpload, DOCUMENT_BUCKET, fetchDocumentObject, issueDocumentUpload,
  prepareDocument, readUploadGrant, sha256, stagedPath, storedPdfResponse, uploadFile, UploadBudgetError, UploadTicketUsedError,
} from "./documents";
import { AgreementInputError, checkDb } from "./request";
import { readUpload } from "./upload-body";

const folderIdSchema = z.uuid().nullable();
const documentIdSchema = z.uuid();

export function checkedId(input: unknown) {
  const parsed = documentIdSchema.safeParse(input);
  if (!parsed.success) throw createNotFoundAuthzError();
  return parsed.data;
}

export function checkedFolderId(input: unknown) {
  return input === null ? null : checkedId(input);
}

export async function listFolders(auth: VerifiedMemberAuth) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:read");
  const folders = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await getSupabaseAdmin().from("folders").select("id,parent_id,name,updated_at")
      .eq("workspace_id", auth.workspaceId).order("id").range(offset, offset + 499);
    checkDb(error);
    folders.push(...(data ?? []).map((row) => ({
      id: row.id, parentId: row.parent_id, name: row.name, updatedAt: row.updated_at,
    })));
    if (!data || data.length < 500) return folders;
  }
}

export async function requireFolder(auth: VerifiedMemberAuth, id: string | null) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:read");
  if (id === null) return;
  const { data, error } = await getSupabaseAdmin().from("folders").select("id")
    .eq("workspace_id", auth.workspaceId).eq("id", checkedId(id)).maybeSingle();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
}

export async function listLibraryDocuments(auth: VerifiedMemberAuth, folder?: string | null) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:read");
  if (folder !== undefined) await requireFolder(auth, folder);
  const query = getSupabaseAdmin().from("library_documents").select("id,name,extension,page_count,updated_at,folder_id")
    .eq("workspace_id", auth.workspaceId).is("deleted_at", null).order("updated_at", { ascending: false }).order("id");
  const scoped = folder === undefined ? query : folder === null ? query.is("folder_id", null) : query.eq("folder_id", folder);
  const documents = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await scoped.range(offset, offset + 499);
    checkDb(error);
    documents.push(...(data ?? []));
    if (!data || data.length < 500) return documents;
  }
}

async function findDocument(auth: VerifiedMemberAuth, id: string) {
  const { data, error } = await getSupabaseAdmin().from("library_documents").select()
    .eq("workspace_id", auth.workspaceId).eq("id", checkedId(id)).maybeSingle();
  checkDb(error);
  return data;
}

export async function requireLibraryDocument(auth: VerifiedMemberAuth, id: string) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:read");
  const document = await findDocument(auth, id);
  if (!document || document.deleted_at) throw createNotFoundAuthzError();
  return document;
}

function libraryError(error: { code?: string; message: string } | null) {
  if (error?.code === "23503") throw new AgreementInputError(t("library.folderChanged"));
  if (error?.message === "folder_cycle") throw new AgreementInputError(t("library.folderCycle"));
  checkDb(error);
}

function checkedName(rawName: string) {
  const name = typeof rawName === "string" && libraryName(rawName);
  if (!name) throw new AgreementInputError(t("library.invalidName"));
  return name;
}

export async function editFolder(
  auth: VerifiedMemberAuth, operation: "create" | "rename" | "move" | "delete",
  id: string | null, parent: string | null, name: string | null,
) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:write");
  const { data, error } = await getSupabaseAdmin().rpc("edit_library_folder", {
    p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
    p_operation: operation, p_id: checkedFolderId(id), p_parent_id: checkedFolderId(parent),
    p_name: operation === "create" || operation === "rename" ? checkedName(name ?? "") : null,
  });
  if (operation === "delete" && error?.code === "23503") {
    throw new AgreementInputError(t(error.message.includes("templates_workspace_id_save_folder_id_fkey")
      ? "templates.folderDestinationInUse" : "library.folderNotEmpty"));
  }
  libraryError(error);
  return data!.id;
}

type DocumentEdit = { operation: "rename"; name: string } | { operation: "move"; folderId: string | null } | { operation: "delete" };
const documentEditSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("rename"), name: z.string() }),
  z.object({ operation: z.literal("move"), folderId: folderIdSchema }),
  z.object({ operation: z.literal("delete") }),
]);

export async function editLibraryDocument(auth: VerifiedMemberAuth, id: string, input: DocumentEdit) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:write");
  const parsed = documentEditSchema.safeParse(input);
  if (!parsed.success) throw createNotFoundAuthzError();
  const edit = parsed.data;
  const db = getSupabaseAdmin();
  const now = new Date().toISOString();
  if (edit.operation === "move") await requireFolder(auth, edit.folderId);
  const patch = edit.operation === "rename" ? { name: checkedName(edit.name) }
    : edit.operation === "move" ? { folder_id: edit.folderId } : { folder_id: null, deleted_at: now };
  const { data, error } = await db.from("library_documents").update({ ...patch, updated_at: now })
    .eq("workspace_id", auth.workspaceId).eq("id", checkedId(id)).is("deleted_at", null).select().maybeSingle();
  libraryError(error);
  if (!data) throw createNotFoundAuthzError();
  if (edit.operation === "delete") await removeVersion(data);
}

async function removeVersion(document: Pick<LibraryDocumentRow, "workspace_id" | "version_id" | "extension">) {
  const files = libraryFilePaths(document.workspace_id, document.version_id, document.extension);
  await getSupabaseAdmin().storage.from(DOCUMENT_BUCKET).remove(Object.values(files)).catch(() => undefined);
}

const uploadTargetInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("upload"), folderId: folderIdSchema }),
  z.object({ operation: z.literal("replace"), documentId: documentIdSchema }),
]);

export async function issueLibraryUpload(
  auth: VerifiedMemberAuth, fileName: string, size: unknown, target: unknown, postsPdf: boolean,
) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:write");
  const parsed = uploadTargetInput.safeParse(target);
  if (!parsed.success) throw createNotFoundAuthzError();
  const intent = parsed.data;
  if (intent.operation === "replace") {
    const document = await requireLibraryDocument(auth, intent.documentId);
    return issueDocumentUpload(auth, fileName, size, postsPdf, { ...intent, versionId: document.version_id });
  }
  await requireFolder(auth, intent.folderId);
  return issueDocumentUpload(auth, fileName, size, postsPdf, intent);
}

export async function finalizeLibraryUpload(auth: VerifiedMemberAuth, ticket: string, body?: Request) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:write");
  const grant = readUploadGrant(auth, ticket);
  const target = grant.library;
  if (!target) throw createNotFoundAuthzError();
  const { id: version, fileName } = grant;
  const { ext } = uploadFile(fileName);
  const documentId = target.operation === "upload" ? version : target.documentId;
  const before = await findDocument(auth, documentId);
  const replayed = (row: LibraryDocumentRow | null) => row?.version_id === version && !row.deleted_at;
  if (replayed(before)) return documentId;
  if (Boolean(grant.inline) !== Boolean(body)) throw createNotFoundAuthzError();
  if (before?.deleted_at || (target.operation === "replace" && before?.version_id !== target.versionId)) {
    throw new AgreementInputError(t("library.documentChanged"));
  }
  if (target.operation === "upload") await requireFolder(auth, target.folderId);

  const db = getSupabaseAdmin();
  const bucket = db.storage.from(DOCUMENT_BUCKET);
  const staged = stagedPath(auth.workspaceId, version, ext, true);
  const files = libraryFilePaths(auth.workspaceId, version, ext);
  const failed = t("b2.uploadFailed");
  let removeStaged = !body;
  try {
    const prepared = await prepareDocument(auth.workspaceId, version, fileName,
      async () => readUpload(body ?? await fetchDocumentObject(staged, failed)), body ? "post" : "staging");
    let { pdf } = prepared;
    const frozen = await bucket.upload(files.frozen, pdf.bytes, { contentType: "application/pdf", upsert: false });
    if (frozen.error) {
      if (body) throw new Error(failed);
      const canonical = new Uint8Array(await (await fetchDocumentObject(files.frozen, failed)).arrayBuffer());
      pdf = { bytes: canonical, sha256: sha256(canonical), pageCount: (await PDFDocument.load(canonical)).getPageCount() };
    }
    const original = body
      ? await bucket.upload(files.original, prepared.bytes, { contentType: "application/pdf", upsert: false })
      : await bucket.copy(staged, files.original);
    if (original.error && (body || !(await bucket.exists(files.original)).data)) throw new Error(failed);

    const metadata = {
      version_id: version, original_name: fileName, extension: ext, page_count: pdf.pageCount,
      byte_size: pdf.bytes.byteLength, sha256: pdf.sha256, updated_at: new Date().toISOString(),
    };
    const result = target.operation === "upload"
      ? await db.from("library_documents").insert({
        ...metadata, id: documentId, workspace_id: auth.workspaceId, name: fileName, folder_id: target.folderId,
      }).select("id").single()
      : await db.from("library_documents").update(metadata)
        .eq("workspace_id", auth.workspaceId).eq("id", documentId).is("deleted_at", null)
        .eq("version_id", target.versionId).select("id").maybeSingle();
    if (!result.data) {
      if (replayed(await findDocument(auth, documentId))) return documentId;
      // These responses are definitive. A transport failure can mean the write committed.
      if (!result.error || result.error.code === "23503") await bucket.remove(Object.values(files)).catch(() => undefined);
      libraryError(result.error);
      throw new AgreementInputError(t("library.documentChanged"));
    }
    if (before) await removeVersion(before);
    return documentId;
  } catch (error) {
    if (error instanceof UploadBudgetError) {
      removeStaged = false;
      throw error;
    }
    if (error instanceof UploadTicketUsedError) removeStaged = false;
    if (replayed(await findDocument(auth, documentId))) return documentId;
    throw error;
  } finally {
    if (removeStaged) await bucket.remove([staged]).catch(() => undefined);
  }
}

export async function copyLibraryFile(document: LibraryDocumentRow, target: string) {
  await admitUpload(document.workspace_id, target);
  const bucket = getSupabaseAdmin().storage.from(DOCUMENT_BUCKET);
  const copies = agreementFileCopies(document.workspace_id, document.version_id, target, document.extension);
  const paths = copies.map(({ target }) => target);
  try {
    for (const file of copies) {
      const { error } = await bucket.copy(file.source, file.target);
      if (error) throw new Error(t("closure.copyFailed"));
    }
  } catch (error) {
    await bucket.remove(paths).catch(() => undefined);
    throw error;
  }
  return paths;
}

export async function libraryFileResponse(auth: VerifiedMemberAuth, id: string, download: boolean) {
  const document = await requireLibraryDocument(auth, id);
  const paths = libraryFilePaths(auth.workspaceId, document.version_id, document.extension);
  const contentType = {
    pdf: "application/pdf", doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  }[document.extension];
  return storedPdfResponse({
    path: download ? paths.original : paths.frozen,
    fileName: download ? document.original_name : document.original_name.replace(/\.[^.]+$/, ".pdf"),
    byteSize: document.byte_size, streamOnly: true,
    disposition: download ? "attachment" : "inline",
    contentType: download ? contentType : "application/pdf",
    errorMessage: t("b2.documentReadFailed"),
  });
}
