import { expect, it, vi } from "vitest";
import { getStoredMemberProfile, type MemberProfile } from "@/lib/auth/session";
import { finishSigning } from "@/lib/data/real/signing";
import type { AgreementRow } from "@/lib/supabase/types";

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: () => db }));
vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/session")>(),
  getStoredMemberProfile: vi.fn(),
}));

function finishFixture(name = "Nora Novak", initials = "NN", style: string | null = "script", drawn?: unknown) {
  db.rpc.mockReset();
  const member = { id: "original-sender", name, email: "nora@example.test", initials };
  const admin = { id: "admin", name: "Bea Tester", email: "bea@example.test", initials: "BT" };
  const row = {
    id: "agreement", workspace_id: "workspace", document_id: "document", sender_id: admin.id, status: "waiting",
  } as AgreementRow;
  const signer = {
    id: "self", workspace_id: row.workspace_id, member_id: member.id, name: null, display_email: null, email: null,
  };
  const results: Record<string, unknown> = {
    agreements: row,
    agreement_signers: [signer],
    agreement_events: [{ kind: "consented", at: "2026-12-05T12:00:00Z", signer_id: signer.id }],
    agreement_signing_drafts: { revision: 1, adopted_style: style, field_values: {}, drawn_adoption: drawn },
    agreement_copy_recipients: [],
    agreement_fields: ["signature", "initials", "full_name", "email"].map((type) => ({
      id: type, type, signer_id: signer.id, page: 1, x: 30, y: 30, width: 250, height: 45, required: true,
    })),
    documents: { id: row.document_id, byte_size: 512 },
  };
  db.from.mockImplementation((table: string) => {
    const data = results[table];
    const single = async () => ({ data: Array.isArray(data) ? data[0] : data, error: null });
    const query = Object.assign(Promise.resolve({ data, error: null }), { single, maybeSingle: single });
    return Object.assign(query, { select: () => query, eq: () => query, in: () => query, order: () => query });
  });
  db.rpc.mockResolvedValue({ data: [{ needs_completion: false }], error: null });
  vi.mocked(getStoredMemberProfile).mockImplementation(async (_, id) => ({
    member: id === admin.id ? admin : member, organization: { timezone: "Europe/Warsaw" },
  }) as MemberProfile);

  const finish = () => finishSigning({
    workspaceId: row.workspace_id, agreementId: row.id, signerId: signer.id, memberId: member.id, agreement: row,
  }, 1, new Headers());
  return { member, finish };
}

it("commits the member signer's identity after an admin takes over", async () => {
  const { member, finish } = finishFixture();
  await finish();
  expect(db.rpc).toHaveBeenCalledWith("finish_signing_with_identity", expect.objectContaining({
    p_actor_member_id: member.id,
    p_signed_member_name: member.name,
    p_signed_member_email: member.email,
    p_values: { signature: member.name, initials: member.initials, full_name: member.name, email: member.email },
  }));
});

it("asks a renamed signer to choose another style before committing", async () => {
  const { finish } = finishFixture("Анна Петрова", "АП", "allura");
  await expect(finish()).rejects.toThrow("Choose another style");
  expect(db.rpc).not.toHaveBeenCalled();
});

it("passes the drawn signer's name from Finish into the atomic commit", async () => {
  const mark = { strokes: [[[16, 20], [220, 100]]], pointerType: "mouse", sha256: "1".repeat(64) };
  const { finish } = finishFixture("Name at Finish", "NF", null, { signature: mark, initials: mark });
  await finish();
  expect(db.rpc).toHaveBeenCalledWith("finish_signing_with_identity", expect.objectContaining({
    p_drawn_signer_name: "Name at Finish",
    p_signed_member_name: "Name at Finish",
    p_signed_member_email: "nora@example.test",
  }));
});
