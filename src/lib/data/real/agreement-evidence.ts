import "server-only";

import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { getClerkMemberIdentity, getStoredMemberProfile, type MemberProfile } from "@/lib/auth/session";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow } from "@/lib/supabase/types";
import { completionFileName } from "../completion-files";
import { documentView, signedPdfName } from "./documents";
import { projectAgreementEvidence, signedMemberForEvent } from "./evidence-projection";
import { checkDb } from "./request";
import { publicSignerColumns, signerIdentityMemberId } from "./signing-projection";

/** Call with a member-authorized row or the row scoped to a system completion. */
export async function readAgreementEvidence(row: AgreementRow, knownSender?: Promise<MemberProfile>, asOf?: string) {
  const db = getSupabaseAdmin();
  const { workspace_id: workspace, id } = row;
  const [document, signers, copies, history, sender] = await Promise.all([
    db.from("documents").select().eq("workspace_id", workspace).eq("id", row.document_id).single(),
    db.from("agreement_signers").select(publicSignerColumns).eq("workspace_id", workspace).eq("agreement_id", id).order("position"),
    db.from("agreement_copy_recipients").select().eq("workspace_id", workspace).eq("agreement_id", id).order("position"),
    db.rpc("read_agreement_events", { p_workspace_id: workspace, p_agreement_id: id }),
    knownSender ?? getStoredMemberProfile(workspace, row.sender_id),
  ]);
  for (const result of [document, signers, copies, history]) checkDb(result.error);
  if (!document.data || !history.data) throw createNotFoundAuthzError();
  const events = asOf ? history.data.events.filter((event) =>
    Date.parse(event.at) <= Date.parse(asOf) && event.kind !== "copy_requested") : history.data.events;
  const people = signers.data ?? [];
  const signerRows = new Map(people.map((signer) => [signer.id, signer]));
  const memberIds = new Set(people.map(signerIdentityMemberId));
  for (const event of events) {
    const signer = event.signer_id ? signerRows.get(event.signer_id) : undefined;
    if (!signedMemberForEvent(event, signer)) memberIds.add(event.actor_member_id);
    if (event.previous_sender_member_id) memberIds.add(event.previous_sender_member_id);
    memberIds.add(event.email_member_id);
  }
  const members = await Promise.all(Object.entries(history.data.member_keys)
    .filter(([id]) => id !== sender.member.id && memberIds.has(id))
    .map(async ([id, clerkId]) => {
      try {
        return [id, { id, ...await getClerkMemberIdentity(clerkId) }] as const;
      } catch (error) {
        if (error && typeof error === "object" && "status" in error && error.status === 404) return null;
        throw error;
      }
    }));
  const original = { ...documentView(document.data), sha256: document.data.sha256 };
  return projectAgreementEvidence({
    row, sender: sender.member, organization: {
      id: sender.organization.id, name: sender.organization.name, logoUrl: sender.organization.logoUrl,
      companyAddress: sender.organization.companyAddress, companyNumber: sender.organization.companyNumber,
    },
    files: {
      original,
      signed: row.signed_pdf_sha256 && row.signed_pdf_byte_size ? {
        fileName: row.certificate_required
          ? completionFileName(row.title, row.reference, "signed") : signedPdfName(original.fileName),
        sha256: row.signed_pdf_sha256, byteSize: row.signed_pdf_byte_size,
      } : null,
    },
    signers: people, copies: (copies.data ?? []).filter((copy) => !asOf || !copy.requested_by_member_id), events,
    members: new Map(members.filter((member) => member !== null)),
  });
}
