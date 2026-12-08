import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AgreementDetailView } from "@/components/agreements/AgreementDetailView";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { AuthzError } from "@/lib/auth/errors";
import { readAgreement } from "@/lib/data/real/agreements";
import { listFolders } from "@/lib/data/real/library";

export const metadata: Metadata = {
  title: `${t("detail.breadcrumbHome")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
};

export default async function AgreementDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await requireMemberPage(
    `/agreements/${encodeURIComponent(id)}`,
    "agreements:read"
  );
  if (ctx.state === "pending-organization") {
    return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  }
  const [agreement, folders] = await Promise.all([
    readAgreement(id, ctx.auth, ctx).catch((error: unknown) => {
      if (error instanceof AuthzError && error.status === 404) notFound();
      throw error;
    }),
    listFolders(ctx.auth),
  ]);
  if (agreement.status === "draft") redirect(`/agreements/new?draft=${encodeURIComponent(agreement.id)}`);

  return (
    <MemberDataBridge
      member={ctx.member}
      organization={ctx.organization}
      capabilities={ctx.capabilities}
      serverContent
    >
      <AgreementDetailView key={`${ctx.auth.workspaceId}:${id}`} agreementId={id}
        folders={folders}
        initial={{ agreement, member: ctx.member, timezone: ctx.organization.timezone }} />
    </MemberDataBridge>
  );
}
