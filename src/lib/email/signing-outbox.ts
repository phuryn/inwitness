import "server-only";

import { createHash } from "node:crypto";
import { after } from "next/server";
import { findWorkspaceMembersByEmail } from "@/lib/auth/session";
import { developmentMailboxEnabled } from "@/lib/development-preview";
import { getServerEnv, postmarkTransportSettings, type ServerEnv } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, ClaimedAgreementUpdate, ClaimedEmail, Database } from "@/lib/supabase/types";
import { checkDb } from "@/lib/data/real/request";
import { normalizeEmail } from "@/lib/domain/rules";
import { drainDueAgreementCompletions, readAgreementRow, readFinalObject } from "@/lib/data/real/completion";
import { drainDueCompletionCertificates, ensureCompletionCertificate, readProofObject } from "@/lib/data/real/completion-proof";
import { postmark } from "./postmark";
import { agreementUpdateMessageSchema, outboundMessageSchema, signingMessageSchema } from "./signing-message";
import { expandAgreementUsageNotice } from "./usage-notice";
import { loadAgreementEmailContext, prepareUpdate, updateRecipient } from "./agreement-update";
import { emailLeaseMs } from "./outbox-timing";
import { abuseAddress, abuseLinkSecret, prepareReportAlert } from "@/lib/data/real/abuse";
import { reportEmailLink, withReportEmailLink } from "./abuse-links";

const freshMs = 2 * 60_000;
export { developmentMailboxEnabled };
type Actor = Database["public"]["Functions"]["claim_signing_email"]["Args"];
type Completion = Pick<Database["public"]["Functions"]["finish_signing_email"]["Args"],
  "p_result" | "p_provider_message_id" | "p_failure">;
type Receipt = Pick<Database["public"]["Functions"]["finish_signing_email"]["Args"], "p_receipt_id" | "p_claim_token">;

async function releaseUnattemptedClaim(
  actor: Actor, claimed: Pick<ClaimedEmail, "id" | "claim_token" | "attempts" | "unanswered">, nextAt?: string,
) {
  if (claimed.unanswered) return;
  const { error } = await getSupabaseAdmin().from("email_outbox").update({
    status: "pending", claim_token: null, claimed_at: null, attempts: claimed.attempts - 1,
    ...(nextAt && { next_at: nextAt }),
  }).match({
    workspace_id: actor.p_workspace_id, agreement_id: actor.p_agreement_id,
    id: claimed.id, status: "sending", claim_token: claimed.claim_token,
  });
  checkDb(error);
}

async function finishClaim(actor: Actor, receipt: Receipt, result: Completion) {
  const db = getSupabaseAdmin();
  const finish = (memberId: string) => db.rpc("finish_signing_email", {
    ...actor, p_member_id: memberId, ...receipt, ...result,
  });
  const { error } = await finish(actor.p_member_id);
  if (error?.code === "PT404") {
    // The receipt token still fences the result if the agreement changes sender
    // while an invitation or another participant's receipt is in flight.
    const agreement = await readAgreementRow(actor.p_workspace_id, actor.p_agreement_id);
    if (agreement.sender_id !== actor.p_member_id) {
      checkDb((await finish(agreement.sender_id)).error);
      return;
    }
  }
  checkDb(error);
}

const outcome = (result: Completion["p_result"], id: string | null = null, reason: string | null = null): Completion =>
  ({ p_result: result, p_provider_message_id: id, p_failure: reason });

function transport(env: ServerEnv) {
  if (developmentMailboxEnabled(env)) return { kind: "mailbox" } as const;
  const settings = postmarkTransportSettings(env);
  return settings ? { kind: "postmark", adapter: postmark({ ...settings, appBaseUrl: env.APP_BASE_URL }) } as const : null;
}

export function signingEmailAvailable(env: ServerEnv) {
  return transport(env) !== null;
}

function agreementMailAdmission(actor: Actor) {
  const db = getSupabaseAdmin();
  let organization: Promise<string | undefined> | undefined;
  return async (claimed: Pick<ClaimedEmail, "id" | "claim_token" | "claimed_at" | "attempts" | "unanswered">, recipient: string) => {
    const email = normalizeEmail(recipient);
    let addressHash: string | null;
    try {
      const clerkOrgId = await (organization ??= (async () => {
        const { data, error } = await db.from("workspaces").select("clerk_org_id").eq("id", actor.p_workspace_id).maybeSingle();
        checkDb(error);
        return data?.clerk_org_id;
      })());
      if (!clerkOrgId) return false;
      const members = await findWorkspaceMembersByEmail({ clerkOrgId }, [email]);
      addressHash = members.has(email) ? null : createHash("sha256").update(email).digest("hex");
    } catch {
      await releaseUnattemptedClaim(actor, claimed, new Date(Date.now() + 30_000).toISOString());
      return false;
    }
    if (Date.now() - Date.parse(claimed.claimed_at) >= freshMs) return false;
    const { data, error } = await db.rpc("admit_external_email", {
      p_workspace_id: actor.p_workspace_id, p_agreement_id: actor.p_agreement_id,
      p_receipt_id: claimed.id, p_claim_token: claimed.claim_token, p_address_hash: addressHash,
    });
    checkDb(error);
    if (data === "held") console.info("external_email_held", claimed.id);
    return data === "allowed";
  };
}

async function deliver(
  claimed: ClaimedEmail, adapter: NonNullable<ReturnType<typeof transport>>, reportUrl: string,
  admit: ReturnType<typeof agreementMailAdmission>,
): Promise<Completion | null> {
  const complete = (result: Completion["p_result"], id: string | null = null, reason: string | null = null): Completion =>
    ({ p_result: result, p_provider_message_id: id, p_failure: reason });
  const fresh = () => Date.now() - Date.parse(claimed.claimed_at) < freshMs;
  if (!fresh()) return null;
  if (adapter.kind === "mailbox") return complete("mailbox");

  const message = signingMessageSchema.safeParse(claimed.message);
  if (!message.success || !claimed.recipient_email) return complete("failed", null, "invalid_message");
  if (claimed.unanswered) {
    const previous = await adapter.adapter.search(claimed.id);
    if (previous.kind === "found") return complete("sent", previous.messageId);
    if (previous.kind === "unavailable" || !fresh()) return null;
    if (message.data.ordered_turn) return complete("failed", null, "delivery_unconfirmed");
  }
  if (!await admit(claimed, claimed.recipient_email)) return null;
  const result = await adapter.adapter.send(claimed.id, claimed.recipient_email, withReportEmailLink({
    ...message.data, signing_from_name: message.data.signing_from_name ?? "",
  }, reportUrl));
  if (result.kind === "sent") return complete("sent", result.messageId);
  if (result.kind === "unanswered") return null;
  if (message.data.ordered_turn && result.kind === "retry" && /^http_5\d{2}$/.test(result.reason)) return null;
  return complete(result.kind, null, result.reason);
}

async function drainAgreement(actor: Actor, adapter: NonNullable<ReturnType<typeof transport>>, env: ServerEnv, limit: number, deadline = Infinity) {
  const db = getSupabaseAdmin();
  const reportUrl = reportEmailLink(env.APP_BASE_URL, actor.p_agreement_id, abuseLinkSecret(env));
  const admit = agreementMailAdmission(actor);
  let processed = 0;
  for (; processed < limit && Date.now() < deadline; processed += 1) {
    const { data, error } = await db.rpc("claim_signing_email", actor);
    checkDb(error);
    const claimed = data?.[0];
    if (!claimed) break;
    const current = await db.from("deliverable_email_outbox").select("id")
      .eq("workspace_id", actor.p_workspace_id).eq("agreement_id", actor.p_agreement_id)
      .eq("id", claimed.id).eq("status", "sending").eq("claim_token", claimed.claim_token).maybeSingle();
    checkDb(current.error);
    if (!current.data) {
      await releaseUnattemptedClaim(actor, claimed);
      continue;
    }
    const result = await deliver(claimed, adapter, reportUrl, admit);
    if (result) {
      await finishClaim(actor, {
        p_receipt_id: claimed.id, p_claim_token: claimed.claim_token,
      }, result);
    }
  }
  return processed;
}

export async function deliverAgreementInvitations(actor: Actor, env: ServerEnv) {
  const adapter = transport(env);
  if (adapter) await drainAgreement(actor, adapter, env, 50);
}

async function deliverNotice(
  claimed: ClaimedAgreementUpdate, adapter: NonNullable<ReturnType<typeof transport>>, address?: string,
): Promise<Completion | null> {
  const fresh = () => Date.now() - Date.parse(claimed.claimed_at) < freshMs;
  if (!fresh()) return null;
  if (adapter.kind === "postmark" && claimed.unanswered && claimed.message) {
    const previous = await adapter.adapter.search(claimed.id);
    if (previous.kind === "found") return outcome("sent", previous.messageId);
    if (previous.kind === "absent") return outcome("failed", null, "delivery_unconfirmed");
    return null;
  }
  const stored = outboundMessageSchema.safeParse(claimed.message).data;
  const message = (claimed.kind === "abuse_report" ? prepareReportAlert(claimed.message) : null) ?? stored;
  const recipient = address ?? stored?.recipient_email;
  if (!message || !recipient) return outcome("failed", null, "invalid_message");
  if (adapter.kind === "mailbox") return outcome("mailbox");
  const result = await adapter.adapter.send(claimed.id, recipient, message);
  if (result.kind === "sent") return outcome("sent", result.messageId);
  if (result.kind === "failed" || (result.kind === "retry" && !/^http_5\d{2}$/.test(result.reason))) {
    return outcome(result.kind, null, result.reason);
  }
  return null;
}

async function drainAbuseReports(
  workspaceId: string, env: ServerEnv, adapter: NonNullable<ReturnType<typeof transport>>, limit: number, deadline: number,
) {
  const db = getSupabaseAdmin();
  const actor = { p_workspace_id: workspaceId, p_agreement_id: null, p_member_id: null };
  let processed = 0;
  for (; processed < limit && Date.now() < deadline; processed += 1) {
    const { data, error } = await db.rpc("claim_agreement_email", {
      ...actor, p_invitations: false, p_completion_proof: true, p_closures: true, p_schedules: true, p_usage: true,
    });
    checkDb(error);
    const claimed = data?.[0];
    if (!claimed) break;
    const receipt = { p_receipt_id: claimed.id, p_claim_token: claimed.claim_token };
    async function finish(result: Completion) {
      checkDb((await db.rpc("finish_signing_email", {
        ...actor, ...receipt, ...result,
      })).error);
    }
    const result = await deliverNotice(claimed, adapter, abuseAddress(env));
    if (result) await finish(result);
  }
  return processed;
}

async function drainAgreementUpdates(row: AgreementRow, env: ServerEnv, limit: number, deadline = Infinity) {
  const adapter = transport(env);
  if (!adapter) return 0;
  const db = getSupabaseAdmin();
  const reportUrl = reportEmailLink(env.APP_BASE_URL, row.id, abuseLinkSecret(env));
  const actor = { p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_member_id: row.sender_id };
  const admit = agreementMailAdmission(actor);
  let context: ReturnType<typeof loadAgreementEmailContext> | undefined;
  let attachments: Promise<[string, string]> | undefined;
  let processed = 0;
  for (; processed < limit && Date.now() < deadline; processed += 1) {
    const { data, error } = await db.rpc("claim_agreement_email", {
      ...actor, p_invitations: false, p_completion_proof: true, p_closures: true, p_schedules: true, p_usage: true,
    });
    checkDb(error);
    const claimed = data?.[0];
    if (!claimed) break;
    const fresh = () => Date.now() - Date.parse(claimed.claimed_at) < freshMs;
    if (!fresh()) continue;
    const receipt = { p_receipt_id: claimed.id, p_claim_token: claimed.claim_token };
    async function finish(result: Completion) {
      await finishClaim(actor, receipt, result);
    }

    if (claimed.kind === "usage_notice" && !claimed.member_id) {
      await expandAgreementUsageNotice(row, claimed, env.APP_BASE_URL, abuseAddress(env))
        .catch(() => finish(outcome("retry", null, "usage_recipients_unavailable")));
      continue;
    }

    if (claimed.kind === "usage_notice") {
      const result = await deliverNotice(claimed, adapter);
      if (result) await finish(result);
      continue;
    }

    if (adapter.kind === "postmark" && claimed.unanswered && claimed.message) {
      const previous = await adapter.adapter.search(claimed.id);
      if (previous.kind === "found") await finish(outcome("sent", previous.messageId));
      if (previous.kind === "absent") await finish(outcome("failed", null, "delivery_unconfirmed"));
      continue;
    }

    let message: ReturnType<typeof agreementUpdateMessageSchema.parse>;
    let recipientEmail: string;
    let content: { name: string; content: string }[] | undefined;
    try {
      if (claimed.kind === "completion" && !row.certificate_sha256) {
        row = await readAgreementRow(row.workspace_id, row.id);
        context = undefined;
        if (!row.certificate_required) {
          await finish(outcome("failed", null, "legacy_completion"));
          continue;
        }
      }
      const details = await (context ??= loadAgreementEmailContext(row));
      const recipient = updateRecipient(claimed, details);
      if (!recipient) {
        await finish(outcome("failed", null, "duplicate_or_missing_recipient"));
        continue;
      }
      recipientEmail = recipient.email;
      if (claimed.message) {
        message = agreementUpdateMessageSchema.parse(claimed.message);
      } else {
        const prepared = await prepareUpdate(row, claimed, details, recipient, env.APP_BASE_URL,
          adapter.kind === "postmark" ? adapter.adapter.subjectPrefix : undefined, env.SIGNING_LINK_SECRET,
          abuseAddress(env));
        prepared.message = withReportEmailLink(prepared.message, reportUrl);
        const { data: saved, error: prepareError } = await db.rpc("prepare_agreement_update_email", {
          p_workspace_id: row.workspace_id, p_agreement_id: row.id, ...receipt,
          p_message: prepared.message, p_download_token_hash: prepared.hash,
        });
        checkDb(prepareError);
        if (!saved) continue;
        message = prepared.message;
      }
      if (claimed.kind === "completion" && (!message.signed_url || !message.certificate_url ||
          Boolean(message.attachment_name) !== Boolean(message.certificate_attachment_name))) {
        throw new Error("Incomplete proof message.");
      }
      if (adapter.kind === "postmark" && message.attachment_name && message.certificate_attachment_name) {
        const [signed, certificate] = await (attachments ??= Promise.all([
          readFinalObject(row).then((bytes) => Buffer.from(bytes).toString("base64")),
          readProofObject(row, "certificate").then((bytes) => Buffer.from(bytes).toString("base64")),
        ]));
        content = [
          { name: message.attachment_name, content: signed },
          { name: message.certificate_attachment_name, content: certificate },
        ];
      }
    } catch {
      await finish(outcome("retry", null, "message_preparation_failed"));
      continue;
    }

    if (!fresh()) continue;
    const pauseSensitive = claimed.kind === "signing_reminder" || claimed.kind === "agreement_voided" ||
      (claimed.kind === "completion" && Boolean(claimed.copy_recipient_id));
    if (pauseSensitive || (row.status === "waiting" && claimed.member_id)) {
      const current = await db.from("deliverable_email_outbox").select("id")
        .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id)
        .eq("id", claimed.id).eq("status", "sending").eq("claim_token", claimed.claim_token).maybeSingle();
      checkDb(current.error);
      if (!current.data) {
        await releaseUnattemptedClaim(actor, claimed);
        continue;
      }
      if (claimed.kind === "signing_reminder" && row.expires_at && Date.parse(row.expires_at) <= Date.now()) continue;
    }
    if (adapter.kind === "mailbox") {
      await finish(outcome("mailbox"));
      continue;
    }
    if (!await admit(claimed, recipientEmail)) continue;
    const result = await adapter.adapter.send(claimed.id, recipientEmail, withReportEmailLink({
      ...message, signing_from_name: claimed.kind === "signing_reminder" ? message.signing_from_name ?? "" : undefined,
    }, reportUrl), content);
    if (result.kind === "sent") await finish(outcome("sent", result.messageId));
    if (result.kind === "retry" && /^http_5\d{2}$/.test(result.reason)) continue;
    if (result.kind === "failed" || result.kind === "retry") await finish(outcome(result.kind, null, result.reason));
  }
  return processed;
}

export async function deliverAgreementUpdates(row: AgreementRow) {
  const current = row.status === "waiting" ? await readAgreementRow(row.workspace_id, row.id) : row;
  const ready = await ensureCompletionCertificate(current);
  return drainAgreementUpdates(ready, getServerEnv(), 150);
}

export function scheduleAgreementUpdates(row: AgreementRow) {
  after(async () => {
    if (row.sign_in_order && row.status === "waiting") {
      await deliverAgreementInvitations({
        p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_member_id: row.sender_id,
      }, getServerEnv()).catch(() => undefined);
    }
    await deliverAgreementUpdates(row).catch(() => undefined);
  });
}

// Leave time for the last operation inside the cron caller's 30-second deadline.
// Work already started keeps its lease and can be recovered on the next pass.
export async function drainDueSigningEmail() {
  const env = getServerEnv();
  const adapter = transport(env);
  const deadline = Date.now() + 15_000;
  if (!adapter) {
    await drainDueAgreementCompletions(deadline);
    if (Date.now() < deadline) await drainDueCompletionCertificates(deadline);
    return 0;
  }
  const db = getSupabaseAdmin();
  const now = new Date();
  const expired = new Date(now.getTime() - emailLeaseMs);
  const { data, error } = await db.from("deliverable_email_outbox").select("workspace_id, agreement_id")
    .or(`and(status.eq.pending,next_at.lte.${now.toISOString()}),and(status.eq.sending,claimed_at.lte.${expired.toISOString()})`)
    .order("next_at").limit(50);
  checkDb(error);

  const seen = new Set<string>();
  let processed = 0;
  for (const candidate of data ?? []) {
    if (Date.now() >= deadline) break;
    const key = candidate.agreement_id ?? `abuse:${candidate.workspace_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (candidate.agreement_id === null) {
      processed += await drainAbuseReports(candidate.workspace_id, env, adapter, 50 - processed, deadline);
      if (processed >= 50) break;
      continue;
    }
    const { data: agreement, error: ownerError } = await db.from("agreements").select()
      .eq("workspace_id", candidate.workspace_id).eq("id", candidate.agreement_id).maybeSingle();
    checkDb(ownerError);
    if (!agreement) continue;
    processed += await drainAgreement({
      p_workspace_id: candidate.workspace_id, p_agreement_id: candidate.agreement_id, p_member_id: agreement.sender_id,
    }, adapter, env, 50 - processed, deadline);
    if (processed < 50 && Date.now() < deadline) {
      const ready = deadline - Date.now() >= 11_000
        ? await ensureCompletionCertificate(agreement).catch(() => agreement) : agreement;
      processed += await drainAgreementUpdates(ready, env, 50 - processed, deadline);
    }
    if (processed >= 50) break;
  }
  if (Date.now() < deadline) await drainDueAgreementCompletions(deadline);
  if (Date.now() < deadline) await drainDueCompletionCertificates(deadline);
  return processed;
}
