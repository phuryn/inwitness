import { notFound } from "next/navigation";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { TemplateSettingsForm } from "@/components/templates/TemplateSettingsForm";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { sentTemplateSource } from "@/lib/data/real/agreements";
import { listFolders, listLibraryDocuments, requireLibraryDocument } from "@/lib/data/real/library";
import { libraryHref } from "@/lib/domain/library";
import type { TemplateDefinition, TemplateSource } from "@/lib/domain/templates";
import { templatePageError } from "../template-page";

export default async function NewTemplatePage({ searchParams }: {
  searchParams: Promise<{ agreement?: string; document?: string; folder?: string }>;
}) {
  const { agreement, document, folder } = await searchParams;
  const query = new URLSearchParams();
  if (typeof agreement === "string") query.set("agreement", agreement);
  if (typeof document === "string") query.set("document", document);
  if (typeof folder === "string") query.set("folder", folder);
  const ctx = await requireMemberPage(query.size ? `/templates/new?${query}` : "/templates/new", "documents:write");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  const [folders, fromSent, fromLibrary, choices] = await Promise.all([
    listFolders(ctx.auth),
    typeof agreement === "string" ? sentTemplateSource(ctx.auth, ctx, agreement).catch(templatePageError) : null,
    !agreement && typeof document === "string" ? requireLibraryDocument(ctx.auth, document).catch(templatePageError) : null,
    !agreement && !document ? listLibraryDocuments(ctx.auth) : [],
  ]);
  let definition: TemplateDefinition = { roles: [{ id: "signer-1", kind: "signer", label: t("templates.signerRole", { number: 1 }) }],
    fields: [], values: [], signInOrder: false };
  let file: { name: string; url: string } | undefined;
  let source: TemplateSource | undefined;
  let folderId = typeof folder === "string" && folder ? folder.toLowerCase() : null;
  let backHref = typeof folder === "string" ? libraryHref(folderId) : "/templates";
  let name = "";
  if (fromSent && typeof agreement === "string") {
    definition = fromSent.definition;
    file = { name: fromSent.file.file_name, url: `/api/documents/${fromSent.documentId}` };
    source = { kind: "agreement", id: agreement };
    folderId = fromSent.folderId;
    backHref = `/agreements/${encodeURIComponent(agreement)}`;
    name = fromSent.name;
  } else if (fromLibrary) {
    file = { name: fromLibrary.original_name, url: `/library/documents/${fromLibrary.id}/file` };
    source = { kind: "library", id: fromLibrary.id, version: fromLibrary.version_id };
    folderId = fromLibrary.folder_id;
    backHref = libraryHref(folderId);
    name = fromLibrary.name.replace(/\.(pdf|docx?)$/i, "").trim() || fromLibrary.name;
  } else if (folderId && !folders.some(({ id }) => id === folderId)) notFound();

  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
    <TemplateSettingsForm key={`${ctx.auth.workspaceId}:${query}`} workspace={ctx.auth.workspaceId} folders={folders}
      initial={{ name, language: t("templates.languageDefault"), folderId, definition }} libraryChoices={choices}
      backHref={backHref} document={file} source={source} />
  </MemberDataBridge>;
}
