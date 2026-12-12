import "server-only";

import { z } from "zod";
import { t } from "@/i18n";
import { getServerEnv, type ServerEnv } from "@/lib/env";
import { resolveAbuseReportEmail } from "@/lib/email/abuse-address";
import { reportAgreementId } from "@/lib/email/abuse-links";
import { abuseReasons, type AbuseReason } from "@/lib/domain/abuse";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { checkDb } from "./request";

export function abuseLinkSecret(env: ServerEnv) {
  return env.SIGNING_LINK_SECRET ?? env.SUPABASE_SECRET_KEY;
}

export async function resolveReportLink(token: string) {
  const id = reportAgreementId(token, abuseLinkSecret(getServerEnv()));
  if (!id) return null;
  const { data, error } = await getSupabaseAdmin().from("abuse_report_subjects").select("agreement_id")
    .eq("agreement_id", id).maybeSingle();
  checkDb(error);
  return data?.agreement_id ?? null;
}

export function abuseAddress(
  env: Partial<Pick<ServerEnv, "APP_BASE_URL" | "ABUSE_REPORT_EMAIL">> = getServerEnv(),
) {
  return resolveAbuseReportEmail(env.APP_BASE_URL, env.ABUSE_REPORT_EMAIL);
}

export async function reportSigningEmail(token: string, reason: AbuseReason) {
  const env = getServerEnv();
  const id = reportAgreementId(token, abuseLinkSecret(env));
  if (!id) return false;
  const { data, error } = await getSupabaseAdmin().rpc("record_abuse_report", {
    p_agreement_id: id, p_reason: reason,
    p_message: { ...renderReportAlert(id, reason), recipient_email: abuseAddress(env) },
  });
  checkDb(error);
  return data === true;
}

function renderReportAlert(id: string, reason: AbuseReason) {
  const text = t("abuse.mailBody", { agreementId: id, reason: t(`abuse.${reason}`) });
  return { subject: t("abuse.mailSubject"), text, html: `<p>${text}</p>` };
}

const reportAlertSchema = z.object({ agreement_id: z.uuid(), reason: z.enum(abuseReasons) });

export function prepareReportAlert(message: unknown) {
  const report = reportAlertSchema.safeParse(message);
  return report.success ? renderReportAlert(report.data.agreement_id, report.data.reason) : null;
}
