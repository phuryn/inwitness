import "server-only";

import { t } from "@/i18n";
import { AgreementClosedError, AuthzError } from "@/lib/auth/errors";
import { getStoredMemberProfile } from "@/lib/auth/session";
import { closureReason, signingClosure, type SigningClosure } from "@/lib/domain/agreement-closure";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, Database } from "@/lib/supabase/types";
import { readAgreementRow } from "./completion";
import { AgreementInputError, checkDb, eventContext } from "./request";

export function agreementClosedError(row: AgreementRow, timeZone?: string) {
  const closure = signingClosure(row.status, row.title, row.closed_by_name,
    row.expires_at, Boolean(row.completion_event_id));
  return closure ? new AgreementClosedError(closure.status === "expired" ? { ...closure, timeZone } : closure, row) : null;
}

// Only a signing screen needs the byline. Keep a closed link readable if its sender is unavailable.
export async function closedSigningNotice({ closure, sender }: {
  closure: SigningClosure; sender?: Pick<AgreementRow, "workspace_id" | "sender_id">;
}): Promise<SigningClosure> {
  if (!sender || closure.status === "replaced") return closure;
  const profile = await getStoredMemberProfile(sender.workspace_id, sender.sender_id).catch(() => null);
  if (!profile) return closure;
  const { name, logoKind, logoUrl } = profile.organization;
  return { ...closure, senderName: profile.member.name, organization: { name, logoKind, logoUrl } };
}

type ClosureScope = Omit<Database["public"]["Functions"]["close_agreement"]["Args"], "p_reason" | "p_ip" | "p_user_agent">;

export async function commitAgreementClosure(scope: ClosureScope, suppliedReason: unknown, headers: Headers) {
  const reason = closureReason(suppliedReason);
  if (!reason) throw new AgreementInputError(t("closure.invalidReason"));
  const { data, error } = await getSupabaseAdmin().rpc("close_agreement", {
    ...scope, ...eventContext(headers), p_reason: reason,
  });
  if (error?.code === "PT410") {
    if (error.message === "signer_changed") throw new AgreementClosedError({ status: "replaced" });
    const row = await readAgreementRow(scope.p_workspace_id, scope.p_agreement_id);
    throw agreementClosedError(row) ?? new AuthzError("AGREEMENT_CLOSED", 410, t("closure.signingClosed"));
  }
  if (error?.code === "PT423") throw new AuthzError("SIGNING_TURN_PENDING", 423, t("order.notYourTurn"));
  if (error?.code === "PT409") throw new AgreementInputError(t(
    error.message === "already_signed" ? "closure.alreadySigned" : "closure.noLongerWaiting",
  ));
  checkDb(error);
  if (!data) throw new Error(t("auth.actionFailed"));
  return data;
}
