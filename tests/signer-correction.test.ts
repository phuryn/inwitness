// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { correctSignerAction } from "@/app/actions/agreements";

const { rpc, deliver, state } = vi.hoisted(() => ({
  rpc: vi.fn(), deliver: vi.fn(), state: { paused: false, initialsOnly: false },
}));
const auth = { workspaceId: "workspace", memberId: "sender" };
const profile = {
  member: { id: "sender", name: "Alex Sender", email: "sender@example.test", firstName: "Alex" },
  organization: { name: "Fixture", timezone: "UTC", logoKind: "monogram" },
};
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/guards", () => ({
  requireAgreementAccess: async () => ({ agreement: { id: "agreement" } }),
}));
vi.mock("@/lib/auth/session", () => ({
  getInvitationSenderProfile: async () => profile,
  findWorkspaceMembersByEmail: async () => new Map(),
}));
vi.mock("@/lib/data/real/request", async (original) => ({
  ...await original<typeof import("@/lib/data/real/request")>(),
  requireCurrentWorkspace: async () => auth,
  requireMutationOrigin: () => undefined,
}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "http://localhost:3000" }) }));
vi.mock("@/lib/email/signing-outbox", () => ({
  deliverAgreementInvitations: deliver, developmentMailboxEnabled: () => true, signingEmailAvailable: () => true,
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    rpc,
    from(table: string) {
      const tables: Record<string, unknown> = {
        agreements: { id: "agreement", workspace_id: auth.workspaceId, sender_id: auth.memberId,
          status: "waiting", title: "Test agreement", created_at: "2026-12-01T10:00:00Z" },
        documents: { id: "pdf", file_name: "test.pdf", page_count: 1, byte_size: 10 },
        agreement_signers: [{ id: "signer", name: "Ada", email: "ada@example.test", color_slot: 1, identity_version: 0 }],
        workspace_agreement_limits: state.paused ? { pause_reason: "Under review" } : null,
        agreement_fields: (state.initialsOnly ? ["initials"] : ["full_name", "email"]).map((type) => ({
          id: type, type, signer_id: "signer", required: true, page: 1, x: 10, y: 10, width: state.initialsOnly ? 24 : 110, height: 24,
        })),
      };
      const result = () => Promise.resolve({ data: tables[table] ?? [], error: null });
      const query = {
        select: () => query, eq: () => query, single: result, maybeSingle: result, order: result,
      };
      return query;
    },
  }),
}));

beforeEach(() => {
  state.paused = false;
  state.initialsOnly = false;
  rpc.mockReset().mockResolvedValue({ error: null });
  deliver.mockReset().mockResolvedValue(undefined);
});

it("refuses a correction when sending is paused, without an invitation", async () => {
  state.paused = true;
  expect(await correctSignerAction("workspace", "agreement", "signer", {
    name: "Ada Lee", email: "ada.lee@example.test", identityVersion: 0,
  })).toMatchObject({ ok: false, error: expect.stringMatching(/sending.*paused/i) });
  expect(rpc).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

it.each(["signer_correction_limit", "daily_correction_limit"])("explains how to recover from %s", async (message) => {
  rpc.mockResolvedValueOnce({ error: { code: "PT429", message } });
  expect(await correctSignerAction("workspace", "agreement", "signer", {
    name: "Ada Lee", email: "ada.lee@example.test", identityVersion: 0,
  })).toMatchObject({ ok: false, error: expect.stringMatching(/void.*send/i) });
  expect(deliver).not.toHaveBeenCalled();
});

it.each([
  { field: "Email", name: "Ada", email: `${"w".repeat(60)}@example.test` },
  { field: "Full name", name: "Wide ".repeat(20).trim(), email: "ada@example.test" },
])("refuses a correction that overflows the frozen $field field before mutation", async ({ field, name, email }) => {
  expect(await correctSignerAction("workspace", "agreement", "signer", { name, email, identityVersion: 0 })).toEqual({
    ok: false, code: field === "Email" ? "correct_email_fit" : "correct_name_fit",
    error: `The new ${field === "Email" ? "email" : "name"} doesn’t fit the ${field} field. To make room, close this, open More and choose Void. Signing stops, and you can start a new draft with a larger field.`,
  });
  expect(rpc).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

it("points a frozen Initials field refusal to Void and identifies the name input", async () => {
  state.initialsOnly = true;
  expect(await correctSignerAction("workspace", "agreement", "signer", {
    // Both initials expand to SS when uppercased, exceeding the narrow frozen field.
    name: "ßara ßim", email: "ada@example.test", identityVersion: 0,
  })).toEqual({ ok: false, code: "correct_name_fit",
    error: "The new name’s initials don’t fit the Initials field. To make room, close this, open More and choose Void. Signing stops, and you can start a new draft with a larger field." });
  expect(rpc).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

it("still resends when the corrected identity fits", async () => {
  expect(await correctSignerAction("workspace", "agreement", "signer", {
    name: "Ada Lee", email: "ada.lee@example.test", identityVersion: 0,
  })).toEqual({ ok: true, data: null });
  expect(rpc).toHaveBeenCalledWith("correct_agreement_signer", expect.objectContaining({ p_name: "Ada Lee" }));
  expect(deliver).toHaveBeenCalledOnce();
});
