import "server-only";

import { z } from "zod";
import { t } from "@/i18n";
import { getClerkOrganization } from "@/lib/auth/session";
import { getServerEnv, type ServerEnv } from "@/lib/env";
import { resolveAbuseReportEmail } from "@/lib/email/abuse-address";
import { reportAgreementId } from "@/lib/email/abuse-links";
import { outboundMessageSchema } from "@/lib/email/signing-message";
import { appendReportDeletionDetails } from "@/lib/email/templates";
import type { AbuseReason } from "@/lib/domain/abuse";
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
  const text = t("abuse.mailBody", { agreementId: id, reason: t(`abuse.${reason}`) });
  const { data, error } = await getSupabaseAdmin().rpc("record_abuse_report", {
    p_agreement_id: id, p_reason: reason,
    p_message: { subject: t("abuse.mailSubject"), text, html: `<p>${text}</p>`, recipient_email: abuseAddress(env) },
  });
  checkDb(error);
  return data === true;
}

const deletedReportMessageSchema = outboundMessageSchema.extend({
  deleted_agreement: z.object({ deleted_at: z.iso.datetime({ offset: true }).nullable() }),
});

export async function prepareDeletedAgreementReport(workspaceId: string, message: unknown) {
  const report = deletedReportMessageSchema.safeParse(message);
  if (!report.success) return null;
  const { data: workspace, error } = await getSupabaseAdmin().from("workspaces").select("clerk_org_id")
    .eq("id", workspaceId).single();
  checkDb(error);
  if (!workspace) throw new Error("Missing abuse report workspace.");
  const { name } = await getClerkOrganization(workspace.clerk_org_id);
  const { deleted_agreement: deletion, ...alert } = report.data;
  return appendReportDeletionDetails(alert, name, deletion.deleted_at);
}
