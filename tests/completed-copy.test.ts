// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { sendCompletedCopyAction } from "@/app/actions/agreements";

const { rpc, access, schedule } = vi.hoisted(() => ({ rpc: vi.fn(), access: vi.fn(), schedule: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    "sec-fetch-site": "same-origin", "x-real-ip": "203.0.113.42", "user-agent": "Copy fixture",
  }),
}));
vi.mock("@/lib/data/real/request", async (original) => ({
  ...await original<typeof import("@/lib/data/real/request")>(),
  requireCurrentWorkspace: async () => ({ workspaceId: "workspace", memberId: "member" }),
}));
vi.mock("@/lib/auth/session", async (original) => ({
  ...await original<typeof import("@/lib/auth/session")>(),
  getMemberProfile: vi.fn(),
}));
vi.mock("@/lib/data/real/agreements", () => ({
  visibleAgreementRow: access, assertSendingNotPaused: async () => undefined,
}));
vi.mock("@/lib/email/signing-outbox", () => ({ scheduleAgreementUpdates: schedule }));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: () => ({ rpc }) }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("returns the plain cap message and starts delivery only for an accepted request", async () => {
  vi.stubEnv("CLIENT_IP_SOURCE", "railway-edge");
  const row = { id: "agreement", workspace_id: "workspace", status: "completed", certificate_required: true };
  access.mockResolvedValue(row);
  rpc.mockResolvedValueOnce({ data: false, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "PT429", message: "completed_copy_already_requested" } })
    .mockResolvedValueOnce({ data: true, error: null });
  const form = new FormData();
  form.set("name", "");
  form.set("email", "Name@Example.test");
  expect(await sendCompletedCopyAction("workspace", "agreement", form)).toEqual({
    ok: false, error: "Your organization has reached its daily limit for sending completed copies. The limit resets at 00:00 UTC.",
  });
  expect(await sendCompletedCopyAction("workspace", "agreement", form)).toEqual({
    ok: false, error: "A completed copy was already requested for this address in the last 24 hours.",
  });
  expect(schedule).not.toHaveBeenCalled();
  expect(await sendCompletedCopyAction("workspace", "agreement", form)).toMatchObject({ ok: true });
  expect(rpc).toHaveBeenLastCalledWith("queue_completed_agreement_copy", {
    p_workspace_id: "workspace", p_agreement_id: "agreement", p_member_id: "member",
    p_name: null, p_email: "Name@Example.test", p_ip: "203.0.113.42", p_user_agent: "Copy fixture",
  });
  expect(schedule).toHaveBeenCalledExactlyOnceWith(row);
});

it("refuses an address that would add a second email recipient", async () => {
  const form = new FormData();
  form.set("email", "first@example.test,second@example.test");
  expect(await sendCompletedCopyAction("workspace", "agreement", form)).toMatchObject({ ok: false });
  expect(access).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});
