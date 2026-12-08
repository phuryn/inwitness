import type { Metadata } from "next";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { resolveReportLink } from "@/lib/data/real/abuse";
import { ReportEmailForm } from "./ReportEmailForm";

export const metadata: Metadata = {
  title: `${t("abuse.title")} — ${t("app.name")}`,
  description: t("abuse.description"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function ReportEmailPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const active = await resolveReportLink(token);
  return <PublicShell>
    <section className="hb-prose">
      <h1 className="hb-h1">{t("abuse.title")}</h1>
      {active ? <ReportEmailForm token={token} /> : <p>{t("abuse.unavailable")}</p>}
    </section>
  </PublicShell>;
}
