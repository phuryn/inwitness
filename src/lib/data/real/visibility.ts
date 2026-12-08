import "server-only";

import { getMemberProfile, type MemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { signingClosure } from "@/lib/domain/agreement-closure";
import { normalizeEmail, signingTurn } from "@/lib/domain/rules";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, SignerRow } from "@/lib/supabase/types";
import { checkDb } from "./request";

export function waitingSignerPredecessors<T extends Pick<SignerRow, "id" | "signed_at" | "position">>(
  ordered: boolean, signers: T[], signerId: string,
) {
  return signingTurn(ordered, [...signers].sort((a, b) => a.position - b.position).map((signer) => ({
    ...signer, status: signer.signed_at ? "signed" as const : "waiting" as const,
  })), signerId);
}

type Scope = { agreementId: string } | { documentId: string };
type WaitingRow = Pick<AgreementRow, "id" | "sender_id" | "status" | "expires_at" | "sign_in_order" | "completion_event_id">;
type Assignment<Row extends WaitingRow> = { row: Row; signed: boolean };
const turnColumns = "agreement_signers(id, position, signed_at, member_id)";
const agreementDetails = `id, agreement_id, signed_at, agreements!inner(*,${turnColumns})` as const;
const countColumns = `id, agreement_id, signed_at, agreements!inner(id, sender_id, status, expires_at, sign_in_order, completion_event_id,${turnColumns})` as const;

/** Point reads filter the embedded agreement. Lists page the member's waiting assignments. */
export function waitingAgreementAssignments(auth: VerifiedMemberAuth, scope?: Scope, profile?: MemberProfile):
  Promise<Assignment<AgreementRow>[]>;
export function waitingAgreementAssignments(
  auth: VerifiedMemberAuth, scope: undefined, profile: MemberProfile, includeOwnPending: true, now: string,
): Promise<Assignment<WaitingRow>[]>;
export async function waitingAgreementAssignments(
  auth: VerifiedMemberAuth, scope?: Scope, profile?: MemberProfile, includeOwnPending = false, now = new Date().toISOString(),
) {
  const { member } = profile ?? await getMemberProfile(auth);
  const db = getSupabaseAdmin();
  const pending = includeOwnPending ? `,and(sender_id.eq.${auth.memberId},completion_event_id.not.is.null)` : "";
  const signers = () => {
    const query = db.from("agreement_signers")
      .select(includeOwnPending ? countColumns : agreementDetails)
      .eq("workspace_id", auth.workspaceId).eq("agreements.status", "waiting")
      .or(`expires_at.is.null,expires_at.gt.${now}${pending}`, { referencedTable: "agreements" });
    if (scope && "agreementId" in scope) return query.eq("agreement_id", scope.agreementId);
    if (scope && "documentId" in scope) return query.eq("agreements.document_id", scope.documentId);
    return query;
  };
  async function read(query: ReturnType<typeof signers>, legacy = false) {
    const eligible: Assignment<WaitingRow>[] = [];
    const size = 250;
    for (let offset = 0; ; offset += size) {
      const { data, error } = await query.order("agreement_id").order("id").range(offset, offset + size - 1);
      checkDb(error);
      for (const { id, signed_at, agreements: { agreement_signers, ...row } } of data ?? []) {
        const sender = includeOwnPending && row.sender_id === auth.memberId;
        if (legacy && !member.emailVerified && !sender) continue;
        if ((!legacy || !agreement_signers.some((signer) => signer.member_id === auth.memberId)) &&
            row.status === "waiting" &&
            !signingClosure(row.status, undefined, undefined, row.expires_at, sender && Boolean(row.completion_event_id)) &&
            waitingSignerPredecessors(row.sign_in_order === true, agreement_signers, id).length === 0) {
          eligible.push({ row, signed: Boolean(signed_at) });
        }
      }
      if (!data || data.length < size || (scope && eligible.length)) return eligible;
    }
  }
  const [assigned, legacy] = await Promise.all([
    read(signers().eq("member_id", auth.memberId)),
    (member.emailVerified || includeOwnPending) && member.email
      ? read(signers().is("member_id", null).eq("email", normalizeEmail(member.email)), true) : [],
  ]);
  return [...assigned, ...legacy];
}

export async function invitedAgreementRows(auth: VerifiedMemberAuth, scope?: Scope, profile?: MemberProfile) {
  return (await waitingAgreementAssignments(auth, scope, profile)).map(({ row }) => row);
}
