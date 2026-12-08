// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config } from "@/proxy";
import { GET as exportOrganization } from "@/app/api/organization/export/route";
import { saveMemberSignatureStyleAction } from "@/app/actions/member";
import { sendCompletedCopyAction } from "@/app/actions/agreements";

const mocks = vi.hoisted(() => ({
  headers: new Headers(), export: vi.fn(), rpc: vi.fn(), pause: false,
  workspace: "00000000-0000-4000-8000-000000000001",
}));
const auth = { kind: "active", workspaceId: mocks.workspace, memberId: "member", clerkUserId: "user", orgRole: "org:admin" };
const profile = { member: { id: auth.memberId }, organization: {} };

vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: vi.fn(), clerkClient: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => mocks.headers }));
vi.mock("@/lib/auth/session", () => ({
  verifySession: async () => auth,
  getMemberProfile: async () => profile,
}));
vi.mock("@/lib/data/real/workspace-export", () => ({ workspaceExport: mocks.export }));
vi.mock("@/lib/auth/guards", async (original) => ({
  ...await original<typeof import("@/lib/auth/guards")>(),
  requireAgreementAccess: async () => ({ agreement: { id: "agreement" } }),
}));
vi.mock("@/lib/email/signing-outbox", () => ({ scheduleAgreementUpdates: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    rpc: mocks.rpc,
    from(table: string) {
      const query = { select: () => query, eq: () => query,
        maybeSingle: async () => ({ error: null, data: table === "workspace_agreement_limits"
          ? mocks.pause ? { pause_reason: "Under review" } : null
          : { id: "agreement", workspace_id: auth.workspaceId, sender_id: auth.memberId, status: "completed" } }),
      };
      return query;
    },
  }),
}));

beforeEach(() => {
  mocks.headers = new Headers({ "sec-fetch-site": "same-origin" });
  mocks.pause = false;
  mocks.export.mockReset().mockResolvedValue(new Response("archive"));
  mocks.rpc.mockReset().mockResolvedValue({ error: null, data: { saved_signature_style: "allura" } });
});

it.each(["/sign-in/more.png", "/sign-up/more.pdf", "/report/id.png-longer", "/sign-in/more.png/continue"])(
  "runs the proxy on the dynamic route %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(true);
  },
);
it.each(["/social-image.png", "/samples/example.pdf", "/_next/static/app.js"])("skips the real static asset %s", (url) => {
  expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(false);
});

it.each(["cross-site", "same-site", "none", null])("refuses organization export for fetch site %s", async (site) => {
  const headers = site ? { "sec-fetch-site": site } : undefined;
  const response = await exportOrganization(new Request(`https://example.test/api/organization/export?workspace=${mocks.workspace}`, { headers }));
  expect(response.status).toBe(403);
  expect(mocks.export).not.toHaveBeenCalled();
});
it("keeps the in-app organization export available", async () => {
  const response = await exportOrganization(new Request(`https://example.test/api/organization/export?workspace=${mocks.workspace}`, { headers: mocks.headers }));
  expect(await response.text()).toBe("archive");
  expect(mocks.export).toHaveBeenCalledWith(auth);
});

it("requires same-origin metadata and a matching workspace to save a signature style", async () => {
  const action = saveMemberSignatureStyleAction as (...args: string[]) => ReturnType<typeof saveMemberSignatureStyleAction>;
  mocks.headers = new Headers({ "sec-fetch-site": "cross-site" });
  expect.soft(await action("allura")).toMatchObject({ ok: false });
  expect.soft(await action(mocks.workspace, "allura")).toMatchObject({ ok: false });
  expect.soft(mocks.rpc).not.toHaveBeenCalled();
  mocks.headers = new Headers({ "sec-fetch-site": "same-origin" });
  expect.soft(await action("00000000-0000-4000-8000-000000000002", "allura")).toMatchObject({ ok: false });
  expect.soft(mocks.rpc).not.toHaveBeenCalled();
  expect(await action(mocks.workspace, "allura")).toMatchObject({ ok: true, data: { savedSignatureStyle: "allura" } });
});

it("refuses to queue a completed copy while sending is paused", async () => {
  const form = new FormData();
  form.set("email", "recipient@example.test");
  mocks.pause = true;
  expect(await sendCompletedCopyAction(mocks.workspace, "agreement", form)).toMatchObject({ ok: false, error: expect.stringMatching(/sending.*paused/i) });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
