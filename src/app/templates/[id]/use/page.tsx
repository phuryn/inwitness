import { notFound } from "next/navigation";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { UseTemplateForm } from "@/components/templates/UseTemplateForm";
import { requireMemberPage } from "@/lib/auth/require-member";
import { listFolders } from "@/lib/data/real/library";
import { isPdfTemplate, requireWorkspaceTemplate } from "@/lib/data/real/templates";
import { markdownTemplateDefinitionSchema, templateDefinitionSchema } from "@/lib/domain/templates";
import { templatePageError } from "../../template-page";

export default async function UseTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireMemberPage(`/templates/${encodeURIComponent(id)}/use`, "agreements:write", { hideFromNonMembers: true });
  if (ctx.state !== "ready") notFound();
  const [row, folders] = await Promise.all([
    requireWorkspaceTemplate(ctx.auth, id).catch(templatePageError), listFolders(ctx.auth),
  ]);
  const template = { id: row.id, name: row.name, revision: row.revision, folderId: row.folder_id, saveFolderId: row.save_folder_id };
  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities}>
    <UseTemplateForm key={`${ctx.auth.workspaceId}:${row.id}:${row.revision}`} workspace={ctx.auth.workspaceId}
      folders={folders} template={isPdfTemplate(row)
        ? { ...template, definition: templateDefinitionSchema.parse(row.definition), fileName: row.file_name }
        : { ...template, markdown: markdownTemplateDefinitionSchema.parse(row.definition) }} />
  </MemberDataBridge>;
}
