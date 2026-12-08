import "server-only";

import type { CompletionEvidenceSigner, EvidenceSigner } from "@/lib/data/agreement-evidence";
import { DRAWN_FIELD_VALUE, type DrawnAdoption } from "@/lib/domain/drawn-signature";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, FieldRow } from "@/lib/supabase/types";
import { checkDb } from "./request";
import { fieldView } from "./signing-projection";

async function readCommittedDrawings(row: AgreementRow, signerIds: string[]) {
  if (!signerIds.length) return new Map<string, DrawnAdoption>();
  const { data, error } = await getSupabaseAdmin().from("agreement_signers").select("id, drawn_adoption")
    .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id)
    .in("id", signerIds).not("signed_at", "is", null);
  checkDb(error);
  return new Map((data ?? []).flatMap(({ id, drawn_adoption }) =>
    drawn_adoption ? [[id, drawn_adoption] as const] : []));
}

/** Project fields after the caller authorizes this agreement. Only a committed placement reveals strokes. */
export async function committedFieldViews(row: AgreementRow, fields: FieldRow[]) {
  const drawnFields = fields.filter((field) => field.filled_at && field.value === DRAWN_FIELD_VALUE &&
    (field.type === "signature" || field.type === "initials"));
  const drawings = await readCommittedDrawings(row, [...new Set(drawnFields.map(({ signer_id }) => signer_id))]);
  return fields.map((field) => {
    const view = fieldView(field);
    if (!field.filled_at || field.value !== DRAWN_FIELD_VALUE ||
        (field.type !== "signature" && field.type !== "initials")) return view;
    const mark = drawings.get(field.signer_id)?.[field.type];
    return mark ? { ...view, value: DRAWN_FIELD_VALUE, committedStrokes: mark.strokes } : view;
  });
}

/** The publisher needs the full committed marks for the PDF and certificate. */
export async function withCommittedDrawings(row: AgreementRow, signers: EvidenceSigner[]): Promise<CompletionEvidenceSigner[]> {
  const drawn = signers.filter((signer) => signer.signatureAdoption?.kind === "drawn");
  if (!drawn.length) return signers;
  const marks = await readCommittedDrawings(row, drawn.map(({ id }) => id));
  return signers.map((signer) => {
    if (signer.signatureAdoption?.kind !== "drawn") return signer;
    const drawnAdoption = marks.get(signer.id);
    if (!drawnAdoption) throw new Error("Missing committed signature drawing.");
    return { ...signer, drawnAdoption };
  });
}
