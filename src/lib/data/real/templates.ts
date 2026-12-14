import "server-only";

import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { t } from "@/i18n";
import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import { canEditTemplate, hasPermission } from "@/lib/auth/permissions";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import {
  carryTemplateFields, markdownTemplateDefinitionSchema, templateAgreementFolder, templateDefinitionSchema, templateSettingsSchema,
  type SenderValue, type TemplateSettings,
} from "@/lib/domain/templates";
import { agreementFilePrefix } from "@/lib/domain/library-files";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { DocumentRow, LibraryDocumentRow, PdfTemplateRow, TemplateRow } from "@/lib/supabase/types";
import { SenderValueError, writeSenderValues } from "@/lib/pdf/sender-values";
import {
  admitUpload, copyDocumentFiles, copyPreparedDocumentFiles, DOCUMENT_BUCKET, fetchDocumentObject, requireMemberDocument, storedPdfResponse, uploadFile, verifyDocumentFingerprint,
} from "./documents";
import { checkedId, requireFolder } from "./library";
import { AgreementInputError, checkDb } from "./request";

const cardColumns = "id,workspace_id,author_id,author_name,editor_name,folder_id,name,language,format,definition,used_count,last_used_at,created_at,updated_at";
type CardRow = Pick<TemplateRow, "id" | "workspace_id" | "author_id" | "author_name" | "folder_id" | "name" |
  "format" | "language" | "definition" | "used_count" | "last_used_at" | "created_at" | "editor_name" | "updated_at">;

export function templateCard(auth: VerifiedMemberAuth, row: CardRow) {
  const reviewBefore = new Date();
  reviewBefore.setUTCFullYear(reviewBefore.getUTCFullYear() - 1);
  const { roles } = (row.format === "markdown" ? markdownTemplateDefinitionSchema : templateDefinitionSchema).parse(row.definition);
  return {
    id: row.id, name: row.name, format: row.format, language: row.language, folderId: row.folder_id,
    authorName: row.author_name, mine: row.author_id === auth.memberId,
    usedCount: row.used_count, lastUsedAt: row.last_used_at, createdAt: row.created_at,
    updatedAt: row.updated_at, editorName: row.editor_name, needsReview: Date.parse(row.updated_at) < reviewBefore.getTime(),
    editable: canEditTemplate(auth, row),
    roles: roles.map(({ label, kind }) => ({ label, kind })),
  };
}

export type TemplateCard = ReturnType<typeof templateCard>;

async function* templatePages(auth: VerifiedMemberAuth, folder: string | null | undefined, size: number, start = 0) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:read");
  if (folder !== undefined) await requireFolder(auth, folder);
  const query = getSupabaseAdmin().from("templates").select(cardColumns)
    .eq("workspace_id", auth.workspaceId).order("updated_at", { ascending: false }).order("id");
  const scoped = folder === undefined ? query : folder === null ? query.is("folder_id", null) : query.eq("folder_id", folder);
  for (let offset = start; ; offset += size) {
    const { data, error } = await scoped.range(offset, offset + size - 1);
    checkDb(error);
    yield data ?? [];
    if (!data || data.length < size) return;
  }
}

export async function listTemplates(auth: VerifiedMemberAuth, folder?: string | null) {
  const rows: TemplateCard[] = [];
  for await (const page of templatePages(auth, folder, 500)) {
    rows.push(...page.map((row) => templateCard(auth, row)));
  }
  return rows;
}

export async function listTemplateInputs(auth: VerifiedMemberAuth, offset: number, limit: number) {
  for await (const page of templatePages(auth, undefined, limit + 1, offset)) {
    return {
      templates: page.slice(0, limit).map((row) => {
        const { id, name, format, definition } = row;
        if (format === "markdown") {
          const { roles, variables } = markdownTemplateDefinitionSchema.parse(definition);
          return { id, name, format, roles, values: variables };
        }
        const { roles, values } = templateDefinitionSchema.parse(definition);
        return { id, name, format, roles, values };
      }),
      nextOffset: page.length > limit ? offset + limit : null,
    };
  }
  return { templates: [], nextOffset: null };
}

export async function requireWorkspaceTemplate(auth: VerifiedMemberAuth, id: string, write = false) {
  requireWorkspaceAccess(auth.workspaceId, auth, write ? "documents:write" : "documents:read");
  const { data, error } = await getSupabaseAdmin().from("templates").select()
    .eq("workspace_id", auth.workspaceId).eq("id", checkedId(id)).maybeSingle();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
  return data;
}

export function isPdfTemplate(row: TemplateRow): row is PdfTemplateRow {
  return row.format === "pdf";
}

export async function requireTemplate(auth: VerifiedMemberAuth, id: string, write = false): Promise<PdfTemplateRow> {
  const row = await requireWorkspaceTemplate(auth, id, write);
  if (!isPdfTemplate(row) || (write && !canEditTemplate(auth, row))) throw createNotFoundAuthzError();
  return row;
}

function templatePaths(workspace: string, id: string) {
  return `${workspace}/library/${id}`;
}

export function templateFileResponse(row: PdfTemplateRow) {
  return storedPdfResponse({
    path: `${templatePaths(row.workspace_id, row.id)}/frozen.pdf`, fileName: row.file_name,
    byteSize: row.byte_size, disposition: "inline", streamOnly: true, errorMessage: t("b2.documentReadFailed"),
  });
}

type SourceFile = Pick<PdfTemplateRow, "file_name" | "original_name" | "page_count" | "byte_size" | "sha256"> & { prefix: string };

export function fromAgreementDocument(row: DocumentRow): SourceFile {
  return {
    prefix: agreementFilePrefix(row.workspace_id, row.id), file_name: row.file_name,
    original_name: row.original_file_name ?? (row.original_pdf_available ? row.file_name : null),
    page_count: row.page_count, byte_size: row.byte_size, sha256: row.sha256,
  };
}

export function fromLibraryDocument(row: LibraryDocumentRow): SourceFile {
  return {
    prefix: templatePaths(row.workspace_id, row.version_id),
    file_name: row.extension === "pdf" ? row.original_name : row.original_name.replace(/\.[^.]+$/, ".pdf"),
    original_name: row.original_name, page_count: row.page_count, byte_size: row.byte_size, sha256: row.sha256,
  };
}

export async function requireOwnedDocument(auth: VerifiedMemberAuth, id: string) {
  const document = await requireMemberDocument(checkedId(id), auth);
  if (document.uploaded_by !== auth.memberId) throw createNotFoundAuthzError();
  return document;
}

async function sourcePages(file: SourceFile) {
  const response = await fetchDocumentObject(`${file.prefix}/frozen.pdf`, t("b2.documentReadFailed"));
  const bytes = new Uint8Array(await response.arrayBuffer());
  verifyDocumentFingerprint(bytes, file.sha256);
  return (await PDFDocument.load(bytes)).getPages().map((page) => page.getSize());
}

export async function uploadedTemplatePages(auth: VerifiedMemberAuth, id: string) {
  return sourcePages(fromAgreementDocument(await requireOwnedDocument(auth, id)));
}

function storedTemplate(row: PdfTemplateRow): SourceFile {
  return {
    prefix: templatePaths(row.workspace_id, row.id), file_name: row.file_name,
    original_name: row.original_name, page_count: row.page_count, byte_size: row.byte_size, sha256: row.sha256,
  };
}

function originalLeaf(file: SourceFile) {
  return file.original_name === null ? null : `original.${uploadFile(file.original_name).ext}`;
}

function objectPaths(file: SourceFile, prefix: string) {
  const original = originalLeaf(file);
  return original ? [`${prefix}/frozen.pdf`, `${prefix}/${original}`] : [`${prefix}/frozen.pdf`];
}

export async function removeTemplateObjects(paths: string[]) {
  if (paths.length) await getSupabaseAdmin().storage.from(DOCUMENT_BUCKET).remove(paths).catch(() => undefined);
}

async function copySource(file: SourceFile, prefix: string) {
  const targets = objectPaths(file, prefix);
  const sources = objectPaths(file, file.prefix);
  return copyDocumentFiles(sources.map((source, index) => ({ source, target: targets[index] })));
}

export async function copyTemplateFile(row: PdfTemplateRow, targetId: string) {
  const file = storedTemplate(row);
  const leaves = ["frozen.pdf"];
  const original = originalLeaf(file);
  if (original) leaves.push(original);
  return copyPreparedDocumentFiles(row.workspace_id, targetId, leaves.map((leaf) => ({
    source: `${file.prefix}/${leaf}`, leaf,
  })));
}

async function validateSettings(auth: VerifiedMemberAuth, file: SourceFile, input: unknown): Promise<TemplateSettings> {
  const result = templateSettingsSchema.safeParse(input);
  if (!result.success) {
    const overlap = result.error.issues.find((issue) => issue.code === "custom" && issue.params?.valueOverlap === true);
    throw new AgreementInputError(overlap?.message ?? t("templates.invalid"));
  }
  const settings = result.data;
  const [pages] = await Promise.all([
    sourcePages(file), requireFolder(auth, settings.folderId), requireFolder(auth, templateAgreementFolder(settings)),
  ]);
  if (carryTemplateFields(settings.definition.fields, settings.definition.values, pages).dropped.length) {
    throw new AgreementInputError(t("templates.fieldOutside"));
  }
  return settings;
}

function settingsPatch(settings: TemplateSettings) {
  return {
    name: settings.name, language: settings.language, folder_id: settings.folderId,
    save_folder_id: templateAgreementFolder(settings), definition: settings.definition,
  };
}

export async function createTemplate(auth: VerifiedMemberAuth, author: string, file: SourceFile, input: unknown) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:write");
  const settings = await validateSettings(auth, file, input);
  const id = randomUUID();
  await admitUpload(auth.workspaceId, id);
  const paths = await copySource(file, templatePaths(auth.workspaceId, id));
  const { error } = await getSupabaseAdmin().from("templates").insert({
    ...settingsPatch(settings), id, workspace_id: auth.workspaceId, author_id: auth.memberId, author_name: author,
    editor_name: author,
    file_name: file.file_name, original_name: file.original_name, page_count: file.page_count,
    byte_size: file.byte_size, sha256: file.sha256,
  });
  // Keep the copied objects if a transport failure makes the insert result ambiguous.
  if (error?.code && /^(?:PT|23|PGRST)/.test(error.code)) await removeTemplateObjects(paths);
  if (error?.code === "23503") throw new AgreementInputError(t("library.folderChanged"));
  checkDb(error);
  return id;
}

export async function editTemplate(auth: VerifiedMemberAuth, editorName: string, id: string, revision: number, input: unknown) {
  const row = await requireTemplate(auth, id, true);
  if (row.revision !== revision) throw new AgreementInputError(t("templates.stale"));
  const settings = await validateSettings(auth, storedTemplate(row), input);
  const query = getSupabaseAdmin().from("templates").update({
    ...settingsPatch(settings), revision: revision + 1, updated_at: new Date().toISOString(), editor_name: editorName,
  }).eq("workspace_id", auth.workspaceId).eq("id", row.id).eq("revision", revision);
  const { data, error } = await (hasPermission(auth.orgRole, "organization:manage") ? query : query.eq("author_id", auth.memberId))
    .select("id").maybeSingle();
  if (error?.code === "23503") throw new AgreementInputError(t("library.folderChanged"));
  checkDb(error);
  if (!data) throw new AgreementInputError(t("templates.stale"));
  return row.id;
}

export async function deleteTemplate(auth: VerifiedMemberAuth, id: string, revision: number) {
  const row = await requireWorkspaceTemplate(auth, id, true);
  if (!canEditTemplate(auth, row)) throw createNotFoundAuthzError();
  const query = getSupabaseAdmin().from("templates").delete()
    .eq("workspace_id", auth.workspaceId).eq("id", row.id).eq("revision", revision);
  const { data, error } = await (hasPermission(auth.orgRole, "organization:manage") ? query : query.eq("author_id", auth.memberId))
    .select("id").maybeSingle();
  checkDb(error);
  if (!data) throw new AgreementInputError(t("templates.stale"));
  if (isPdfTemplate(row)) await removeTemplateObjects(objectPaths(storedTemplate(row), templatePaths(auth.workspaceId, row.id)));
  return row.id;
}

export async function stagePdfWithSenderValues(
  source: DocumentRow, bytes: Uint8Array, values: readonly SenderValue[],
) {
  const pdf = await writeSenderValues(bytes, values).catch((error: unknown) => {
    if (error instanceof SenderValueError) {
      throw new AgreementInputError(t("templates.invalidValue", { label: error.fieldLabel }), "invalid_sender_value");
    }
    throw error;
  });
  const id = randomUUID();
  const sourceFile = fromAgreementDocument(source);
  const prefix = agreementFilePrefix(source.workspace_id, id);
  const paths = objectPaths(sourceFile, prefix);
  await admitUpload(source.workspace_id, id);
  const bucket = getSupabaseAdmin().storage.from(DOCUMENT_BUCKET);
  const result = await bucket.upload(paths[0], pdf.bytes, { contentType: "application/pdf", upsert: false });
  if (result.error) throw new Error(t("b2.uploadFailed"));
  if (paths[1]) {
    const { error } = await bucket.copy(`${sourceFile.prefix}/${originalLeaf(sourceFile)}`, paths[1]);
    if (error) {
      await removeTemplateObjects(paths);
      throw new Error(t("b2.uploadFailed"));
    }
  }
  return { id, paths, size: pdf.bytes.length, sha256: pdf.sha256 };
}
