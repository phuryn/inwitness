import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { SigningClosedNotice } from "@/components/signing/SigningClosedNotice";
import { SigningTurnNotice } from "@/components/signing/SigningTurnNotice";
import { SigningExperience } from "@/components/signing/SigningExperience";
import { t } from "@/i18n";
import { AgreementClosedError, AuthzError } from "@/lib/auth/errors";
import { requireMemberPage } from "@/lib/auth/require-member";
import { closedSigningNotice } from "@/lib/data/real/agreement-closure";
import { readSigning, requireMemberSigner, SigningTurnError } from "@/lib/data/real/signing";

export const metadata: Metadata = {
  title: `${t("sign.pageTitle")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
};

export default async function MemberSignAgreementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireMemberPage(`/agreements/${encodeURIComponent(id)}/sign`);
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  let session;
  try {
    session = await readSigning(await requireMemberSigner(id, ctx.auth));
  } catch (error) {
    if (error instanceof SigningTurnError) return <SigningTurnNotice {...error.details} member />;
    if (error instanceof AgreementClosedError) return <SigningClosedNotice closure={await closedSigningNotice(error)} />;
    if (error instanceof AuthzError && error.status === 404) notFound();
    throw error;
  }
  return (
    <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
      <SigningExperience key={`${ctx.auth.workspaceId}:${id}`} access={{ kind: "member", agreementId: id }}
        initialSession={session} />
    </MemberDataBridge>
  );
}
