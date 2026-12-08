import type { Metadata } from "next";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { ReviewAndSendStep } from "@/components/wizard/ReviewAndSendStep";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { assertDraftPage } from "@/lib/data/real/draft-page";

export const metadata: Metadata = {
  title: `${t("wizard.step3")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
};

export default async function NewAgreementReviewPage({ searchParams }: {
  searchParams: Promise<{ draft?: string | string[] }>;
}) {
  const { draft } = await searchParams;
  const returnPath = typeof draft === "string" ? `/agreements/new/review?draft=${encodeURIComponent(draft)}` : "/agreements/new/review";
  const ctx = await requireMemberPage(returnPath, "agreements:send");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  await assertDraftPage(draft, ctx, "agreements:send");

  return (
    <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities}>
      <ReviewAndSendStep />
    </MemberDataBridge>
  );
}
