import type { Metadata } from "next";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { FieldEditorStep } from "@/components/wizard/FieldEditorStep";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { assertDraftPage } from "@/lib/data/real/draft-page";

export const metadata: Metadata = {
  title: `${t("wizard.step2")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
};

export default async function NewAgreementFieldsPage({ searchParams }: {
  searchParams: Promise<{ draft?: string | string[] }>;
}) {
  const { draft } = await searchParams;
  const returnPath = typeof draft === "string" ? `/agreements/new/fields?draft=${encodeURIComponent(draft)}` : "/agreements/new/fields";
  const ctx = await requireMemberPage(returnPath, "agreements:write");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  await assertDraftPage(draft, ctx, "agreements:write");

  return (
    <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities}>
      <FieldEditorStep />
    </MemberDataBridge>
  );
}
