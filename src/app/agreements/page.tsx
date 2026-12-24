import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AgreementsWorkspace } from "@/components/agreements/AgreementsWorkspace";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { normalizeSignupSource, signupReturnPath } from "@/lib/auth/signup-source";
import { listFolders } from "@/lib/data/real/library";
import { readSetupProgress, readWorkspaceUsage } from "@/lib/data/real/workspace-settings";

export const metadata: Metadata = {
  title: `${t("shell.nav.agreementsGroup")} — ${t("app.name")}`,
};

function AgreementsShellFallback() {
  return (
    <div className="hb-app">
      <header className="hb-topbar">
        <span className="hb-product">{t("app.name")}</span>
      </header>
      <div className="hb-body">
        <div className="hb-rail" aria-hidden="true" />
        <main className="hb-main">
          <div className="hb-main-inner">
            <h1 className="hb-h1">{t("shell.nav.agreementsGroup")}</h1>
            <MemberLoading />
          </div>
        </main>
      </div>
    </div>
  );
}

async function AuthenticatedAgreementsPage({ everyone = false, firstRun = false, signupSource }: {
  everyone?: boolean; firstRun?: boolean; signupSource?: string;
}) {
  const returnPath = everyone ? "/agreements?view=everyone" : signupReturnPath(signupSource ?? "direct");
  const ctx = await requireMemberPage(returnPath, "agreements:read", { signupSource });
  if (ctx.state === "pending-organization") {
    return <PendingOrganizationNotice limitReached={ctx.limitReached} returnPath={signupReturnPath(signupSource ?? "direct")} />;
  }
  if (everyone && !ctx.capabilities["agreements:read_all"]) notFound();
  const [folders, usage] = await Promise.all([
    listFolders(ctx.auth), firstRun ? readWorkspaceUsage(ctx.auth) : null,
  ]);
  const setup = usage && !usage.has_sent ? { usage, ...await readSetupProgress(ctx.auth) } : null;

  return (
    <MemberDataBridge
      member={ctx.member}
      organization={ctx.organization}
      capabilities={ctx.capabilities}
    >
      <AgreementsWorkspace folders={folders} setup={setup} />
    </MemberDataBridge>
  );
}

type AgreementsPageProps = { searchParams: Promise<{ view?: string | string[]; signup_source?: string | string[] }> };

export default async function AgreementsPage({ searchParams }: AgreementsPageProps) {
  const { view, signup_source } = await searchParams;
  if ((Array.isArray(view) ? view[0] : view) === "everyone") return AuthenticatedAgreementsPage({ everyone: true });
  return (
    <Suspense fallback={<AgreementsShellFallback />}>
      <AuthenticatedAgreementsPage firstRun={!view} signupSource={normalizeSignupSource(signup_source)} />
    </Suspense>
  );
}
