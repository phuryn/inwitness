import "server-only";

import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { checkDb } from "./request";

export async function readDevelopmentMailbox(auth: VerifiedMemberAuth) {
  const db = getSupabaseAdmin();
  const workspace = auth.workspaceId;
  const own = await db.from("agreements").select("id")
    .eq("workspace_id", workspace).eq("sender_id", auth.memberId);
  checkDb(own.error);
  const ids = (own.data ?? []).map((row) => row.id);
  const mail = () => db.from("email_outbox")
    .select("id, agreement_id, kind, signer_id, member_id, copy_recipient_id, sent_at, mailbox_message")
    .eq("workspace_id", workspace).eq("status", "sent").not("mailbox_message", "is", null)
    .order("sent_at", { ascending: false }).limit(50);
  const empty = { data: [], error: null };
  const [messages, notices] = await Promise.all([
    ids.length ? mail().in("agreement_id", ids).not("kind", "in", "(usage_notice,abuse_report)") : empty,
    auth.orgRole === "org:admin" ? mail().eq("kind", "usage_notice").eq("member_id", auth.memberId) : empty,
  ]);
  checkDb(messages.error);
  checkDb(notices.error);
  const delivered = [...(messages.data ?? []), ...(notices.data ?? [])]
    .sort((a, b) => (b.sent_at ?? "").localeCompare(a.sent_at ?? "")).slice(0, 50);
  const agreementIds = [...new Set(delivered.map((row) => row.agreement_id).filter((id) => id !== null))];
  const [signers, copies] = agreementIds.length ? await Promise.all([
    db.from("agreement_signers").select("agreement_id, id, email, member_id")
      .eq("workspace_id", workspace).in("agreement_id", agreementIds),
    db.from("agreement_copy_recipients").select("agreement_id, id, email")
      .eq("workspace_id", workspace).in("agreement_id", agreementIds),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  checkDb(signers.error);
  checkDb(copies.error);
  return { delivered, signers: signers.data ?? [], copies: copies.data ?? [] };
}
