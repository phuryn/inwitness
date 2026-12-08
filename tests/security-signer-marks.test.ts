// @vitest-environment node
import { expect, it, vi } from "vitest";
import { readSigning } from "@/lib/data/real/signing";
import { DRAWN_FIELD_VALUE } from "@/lib/domain/drawn-signature";
import type { AgreementRow } from "@/lib/supabase/types";

const drawingsRead = vi.hoisted(() => vi.fn());
const stored = { member: { id: "sender", name: "Sender", email: "sender@example.test" }, organization: { id: "org" } };
vi.mock("@/lib/auth/session", () => ({ getStoredMemberProfile: async () => stored }));

const signers = ["before", "viewer", "later-typed", "later-drawn"].map((id, i) => ({
  id, position: i + 1, name: id, email: `${id}@example.test`, member_id: null, identity_version: 0,
  color_slot: 1, signed_at: `2026-12-07T08:30:01.12300${i + 1}+00:00`,
}));
const strokes = [[[10, 10], [140, 180]]];
const copyRecipientName = "Named Copy Recipient";
const fields = signers.map(({ id, signed_at }) => ({
  id, signer_id: id, position: 1, type: "signature", filled_at: signed_at,
  value: id === "later-drawn" ? DRAWN_FIELD_VALUE : id, page: 1, x: 10, y: 30, width: 120, height: 40,
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      let drawing = false;
      const data = () => {
        if (table === "agreement_signers") return drawing
          ? [{ id: "later-drawn", drawn_adoption: { signature: { strokes } } }] : signers;
        if (table === "agreement_fields") return fields;
        if (table === "agreement_copy_recipients") return [{ name: copyRecipientName }];
        return [];
      };
      const query = {
        select: (columns?: string) => { drawing = columns === "id, drawn_adoption"; return query; },
        eq: () => query, order: () => query, not: () => query,
        in: (_column: string, ids: string[]) => { if (drawing) drawingsRead(ids); return query; },
        single: async () => ({ data: { id: "document", file_name: "test.pdf", page_count: 1, byte_size: 10 }, error: null }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (value: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: data(), error: null }).then(resolve),
      };
      return query;
    },
  }),
}));

it("keeps typed and drawn commits later than this signer's Finish out of their response", async () => {
  const agreement = { id: "agreement", workspace_id: "org", sender_id: "sender",
    status: "waiting", document_id: "document" } as AgreementRow;
  const session = await readSigning({ agreementId: "agreement", workspaceId: "org", signerId: "viewer", agreement });
  expect(session.signer.status).toBe("signed");
  expect(session.myFields.map(({ value }) => value)).toEqual(["viewer"]);
  expect(session.otherCommittedFields.map(({ id }) => id)).toEqual(["before"]);
  expect(drawingsRead).not.toHaveBeenCalled();
});

it("omits copy recipients from the real outside signing session", async () => {
  const agreement = { id: "agreement", workspace_id: "org", sender_id: "sender",
    status: "waiting", document_id: "document" } as AgreementRow;
  const session = await readSigning({ agreementId: "agreement", workspaceId: "org", signerId: "viewer", agreement });

  expect(session.signer.isOrgMember).toBe(false);
  expect(JSON.stringify(session)).not.toContain(copyRecipientName);
  expect(session.agreement).not.toHaveProperty("copyRecipientNames");
});

