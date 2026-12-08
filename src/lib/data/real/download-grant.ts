import "server-only";

import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { hashSignerToken, isPlausibleSignerToken } from "@/lib/auth/signer-token";
import { scheduleAgreementUpdates } from "@/lib/email/signing-outbox";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { completeAgreement, readAgreementRow } from "./completion";
import { checkDb } from "./request";
import { agreementClosedError } from "./agreement-closure";

function activeGrant(row: Awaited<ReturnType<typeof readAgreementRow>>, expiresAt: string | null) {
  const closed = agreementClosedError(row);
  if (closed && row.status !== "completed") throw closed;
  const expiry = Date.parse(expiresAt ?? "");
  if (row.status !== "completed" || !(expiry > Date.now())) throw createNotFoundAuthzError();
  return { row, expiresAt: expiry };
}

export async function resolveDownloadGrant(token: string) {
  if (!isPlausibleSignerToken(token)) throw createNotFoundAuthzError();
  const hash = hashSignerToken(token);
  const db = getSupabaseAdmin();
  const { data: row, error } = await db.from("agreements").select().eq("finish_download_token_hash", hash).maybeSingle();
  checkDb(error);
  const now = new Date();
  if (row) {
    if (row.status === "waiting" && row.completion_started_at &&
        now.getTime() - Date.parse(row.completion_started_at) < 15 * 60_000) {
      const completed = await completeAgreement(row);
      scheduleAgreementUpdates(completed);
      return activeGrant(completed, completed.finish_download_expires_at);
    }
    return activeGrant(row, row.finish_download_expires_at);
  }
  const copy = await db.from("email_outbox").select("workspace_id, agreement_id, download_expires_at")
    .eq("download_token_hash", hash).eq("kind", "completion")
    .maybeSingle();
  checkDb(copy.error);
  if (!copy.data?.agreement_id) throw createNotFoundAuthzError();
  const agreement = await readAgreementRow(copy.data.workspace_id, copy.data.agreement_id);
  return activeGrant(agreement, copy.data.download_expires_at);
}
