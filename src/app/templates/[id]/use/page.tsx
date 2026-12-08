import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { UseTemplateForm } from "@/components/templates/UseTemplateForm";
import { requireMemberPage } from "@/lib/auth/require-member";
import { listFolders } from "@/lib/data/real/library";
import { requireTemplate } from "@/lib/data/real/templates";
import { templateDefinitionSchema } from "@/lib/domain/templates";
import { templatePageError } from "../../template-page";

export default async function UseTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireMemberPage(`/templates/${encodeURIComponent(id)}/use`, "agreements:write");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  const [row, folders] = await Promise.all([
    requireTemplate(ctx.auth, id).catch(templatePageError), listFolders(ctx.auth),
  ]);
  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities}>
    <UseTemplateForm key={`${ctx.auth.workspaceId}:${row.id}:${row.revision}`} workspace={ctx.auth.workspaceId}
      folders={folders} template={{ id: row.id, name: row.name, revision: row.revision, folderId: row.folder_id,
        saveFolderId: row.save_folder_id, definition: templateDefinitionSchema.parse(row.definition), fileName: row.file_name }} />
  </MemberDataBridge>;
}
