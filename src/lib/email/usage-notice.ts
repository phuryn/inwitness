import "server-only";

import { z } from "zod";
import { clerkUsageNoticeRecipients, getClerkOrganization } from "@/lib/auth/session";
import { checkDb } from "@/lib/data/real/request";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, ClaimedAgreementUpdate } from "@/lib/supabase/types";
import { renderUsageNoticeEmail } from "./templates";

const milestoneSchema = z.object({
  count: z.union([z.literal(400), z.literal(500)]),
  limit: z.number().int().nonnegative(),
  reset_at: z.iso.datetime({ offset: true }),
  timezone: z.string(),
});

export async function expandAgreementUsageNotice(
  row: AgreementRow, claimed: ClaimedAgreementUpdate, appBaseUrl: string, abuseReportEmail?: string,
) {
  const milestone = milestoneSchema.parse(claimed.message);
  const db = getSupabaseAdmin();
  const { data: workspace, error } = await db.from("workspaces").select("clerk_org_id").eq("id", row.workspace_id).single();
  checkDb(error);
  if (!workspace) throw new Error("Missing usage notice workspace.");
  const organizationId = workspace.clerk_org_id;
  const organization = await getClerkOrganization(organizationId);
  const recipients = [];

  for await (const admins of clerkUsageNoticeRecipients(organizationId)) {
    const batch = await Promise.all(admins.map(async ({ userId, address }) => {
      const email = z.email().safeParse(address).data;
      if (!email) return null;
      const member = await db.rpc("ensure_workspace_member", { p_workspace_id: row.workspace_id, p_clerk_user_id: userId });
      checkDb(member.error);
      if (!member.data) throw new Error("Missing usage notice recipient.");
      const mail = renderUsageNoticeEmail({
        appBaseUrl, abuseReportEmail, organization: organization.name, recipient: email,
        at: row.sent_at ?? row.created_at, count: milestone.count, limit: milestone.limit,
        resetAt: milestone.reset_at, timezone: milestone.timezone,
      });
      return { member_id: member.data.id, message: { subject: mail.subject, html: mail.html, text: mail.text, recipient_email: email } };
    }));
    recipients.push(...batch.filter((recipient) => recipient !== null));
  }
  const expanded = await db.rpc("expand_usage_notice", {
    p_workspace_id: row.workspace_id, p_agreement_id: row.id,
    p_receipt_id: claimed.id, p_claim_token: claimed.claim_token, p_recipients: recipients,
  });
  checkDb(expanded.error);
}
