import type { Metadata } from "next";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { TemplatesWorkspace } from "@/components/templates/TemplatesWorkspace";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { listFolders } from "@/lib/data/real/library";
import { listTemplates } from "@/lib/data/real/templates";

export const metadata: Metadata = {
  title: `${t("templates.title")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
};

export default async function TemplatesPage() {
  const ctx = await requireMemberPage("/templates", "documents:read");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  const [folders, templates] = await Promise.all([listFolders(ctx.auth), listTemplates(ctx.auth)]);
  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
    <TemplatesWorkspace folders={folders} templates={templates} organization={ctx.organization} />
  </MemberDataBridge>;
}
