import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CompletionDownloadLinks } from "@/components/agreements/CompletionDownloadLinks";
import { PublicShell } from "@/components/shell/PublicShell";
import { SigningClosedNotice } from "@/components/signing/SigningClosedNotice";
import { Card } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import { AgreementClosedError, AuthzError } from "@/lib/auth/errors";
import { resolveDownloadGrant } from "@/lib/data/real/download-grant";

export const metadata: Metadata = {
  title: t("proof.downloads"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function DownloadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let grant;
  try {
    grant = await resolveDownloadGrant(token);
  } catch (error) {
    if (error instanceof AgreementClosedError) return <SigningClosedNotice closure={error.closure} />;
    if (error instanceof AuthzError) notFound();
    throw error;
  }
  const { row } = grant;
  return (
    <PublicShell>
      <div className="hb-done">
        <h1 className="hb-h1">{t("proof.downloads")}</h1>
        <p>{row.title}</p>
        <Card>
          <div className="hb-stack-xs">
            <CompletionDownloadLinks base={`/download/${encodeURIComponent(token)}`}
              hasCertificate={row.certificate_required === true} signedFirst block />
          </div>
          <p className="hb-help">{t(row.certificate_required ? "proof.certificateHelp" : "proof.legacy")}</p>
        </Card>
      </div>
    </PublicShell>
  );
}
