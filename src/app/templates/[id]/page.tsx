import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { TemplateSettingsForm } from "@/components/templates/TemplateSettingsForm";
import { requireMemberPage } from "@/lib/auth/require-member";
import { listFolders } from "@/lib/data/real/library";
import { requireTemplate } from "@/lib/data/real/templates";
import { templateDefinitionSchema } from "@/lib/domain/templates";
import { templatePageError } from "../template-page";

export default async function TemplateSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const href = `/templates/${encodeURIComponent(id)}`;
  const ctx = await requireMemberPage(href, "documents:write");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  const [row, folders] = await Promise.all([
    requireTemplate(ctx.auth, id, true).catch(templatePageError), listFolders(ctx.auth),
  ]);
  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
    <TemplateSettingsForm key={`${row.id}:${row.revision}`} workspace={ctx.auth.workspaceId} folders={folders} backHref="/templates"
      existing={{ id: row.id, revision: row.revision }} document={{ name: row.file_name, url: `${href}/file` }}
      initial={{ name: row.name, language: row.language, folderId: row.folder_id, saveFolderId: row.save_folder_id,
        definition: templateDefinitionSchema.parse(row.definition) }} />
  </MemberDataBridge>;
}
