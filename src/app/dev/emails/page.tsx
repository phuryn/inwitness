import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmailPreviewWorkbench } from "@/components/email/EmailPreviewWorkbench";
import { t } from "@/i18n";
import { resolveAbuseReportEmail } from "@/lib/email/abuse-address";

export const metadata: Metadata = {
  title: `${t("emails.pageTitle")} — ${t("app.name")}`,
};

export default function DevEmailsPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }
  const abuseReportEmail = resolveAbuseReportEmail(process.env.APP_BASE_URL, process.env.ABUSE_REPORT_EMAIL);
  return <EmailPreviewWorkbench abuseReportEmail={abuseReportEmail} />;
}
