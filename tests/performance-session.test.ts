// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { getInvitationSenderProfile, getMemberProfile, verifySession } from "@/lib/auth/session";
import { requireMemberSigner } from "@/lib/data/real/signing";
import { deliverAgreementUpdates } from "@/lib/email/signing-outbox";
import type { AgreementRow } from "@/lib/supabase/types";
import { postmarkFixtureSecrets } from "./fixtures/postmark-env";

type CacheDispatcher = { getCacheForType<T>(factory: () => T): T };
const { reactServer, auth, from, rpc, getUser, getUserList, getOrganization, eq, lookup } = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const require = createRequire(import.meta.url);
  const reactServer = require(join(dirname(require.resolve("react")), "cjs/react.react-server.development.js")) as {
    cache: typeof import("react").cache;
    __SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { A: CacheDispatcher | null };
  };
  const eq = vi.fn().mockReturnThis();
  const lookup = vi.fn();
  const from = vi.fn<(table: string) => unknown>(() => ({ select: vi.fn().mockReturnThis(), eq, maybeSingle: lookup }));
  return { reactServer, eq, lookup, from, auth: vi.fn(), rpc: vi.fn(), getUser: vi.fn(),
    getUserList: vi.fn(), getOrganization: vi.fn() };
});

vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), cache: reactServer.cache }));
vi.mock("@clerk/nextjs/server", () => ({
  auth, clerkClient: async () => ({ users: { getUser, getUserList }, organizations: { getOrganization } }),
}));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: () => ({ from, rpc }) }));

const workspace = { id: "workspace", clerk_org_id: "org_1", timezone: "UTC", timezone_initialized_at: null };
const member = { id: "member", saved_signature_style: "script", add_self_as_signer_by_default: false };

function arrange(userId = "user_1", orgId = "org_1") {
  auth.mockResolvedValue({ userId, orgId, orgRole: "org:member" });
  lookup.mockResolvedValue({ data: { ...workspace, workspace_members: [member] }, error: null });
}

async function renderRequest<T>(run: () => Promise<T>) {
  const cache = new Map<() => unknown, unknown>();
  const internals = reactServer.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  internals.A = {
    getCacheForType<T>(factory: () => T) {
      if (!cache.has(factory)) cache.set(factory, factory());
      return cache.get(factory) as T;
    },
  };
  try {
    return await run();
  } finally {
    internals.A = null;
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("resolves Clerk claims and membership once per React request using both identity filters", async () => {
  arrange();
  await renderRequest(async () => {
    const first = verifySession();
    expect(verifySession()).toBe(first);
    expect(await first).toMatchObject({ workspaceId: "workspace", memberId: "member" });
    expect(auth).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledExactlyOnceWith("workspaces");
    expect(eq.mock.calls).toEqual([["clerk_org_id", "org_1"], ["workspace_members.clerk_user_id", "user_1"]]);
    expect(rpc).not.toHaveBeenCalled();
  });
  await renderRequest(async () => {
    await verifySession();
    expect(auth).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

it("ensures only the rows missing from the session lookup", async () => {
  arrange();
  lookup.mockResolvedValueOnce({ data: { ...workspace, workspace_members: [] } });
  rpc.mockResolvedValueOnce({ data: member });
  await expect(verifySession()).resolves.toMatchObject({ memberId: "member" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("ensure_workspace_member", {
    p_workspace_id: "workspace", p_clerk_user_id: "user_1",
  });
  rpc.mockClear();
  lookup.mockResolvedValueOnce({ data: null });
  getOrganization.mockResolvedValueOnce({ createdBy: "user_creator" });
  rpc.mockResolvedValueOnce({ data: workspace }).mockResolvedValueOnce({ data: member });
  await expect(verifySession()).resolves.toMatchObject({ memberId: "member" });
  expect(rpc.mock.calls.map(([name]) => name)).toEqual(["ensure_workspace", "ensure_workspace_member"]);
  expect(rpc).toHaveBeenNthCalledWith(1, "ensure_workspace", { p_clerk_org_id: "org_1", p_created_by: "user_creator", p_signup_source: "direct" });
});

it("reports the workspace creation cap without provisioning a membership", async () => {
  arrange("user_creator", "org_limit");
  lookup.mockResolvedValueOnce({ data: null });
  getOrganization.mockResolvedValueOnce({ createdBy: "user_creator" });
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PT429", message: "workspace_creation_limit" } });
  await expect(verifySession()).resolves.toEqual({
    kind: "pending-organization", clerkUserId: "user_creator", limitReached: true,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("ensure_workspace", {
    p_clerk_org_id: "org_limit", p_created_by: "user_creator", p_signup_source: "direct",
  });
});

it.each([["signed", "signed"], ["person@example.test", "direct"]])("passes a validated signup source %s only on workspace creation", async (source, expected) => {
  const orgId = `org_source${expected}`;
  arrange("user_creator", orgId);
  lookup.mockResolvedValueOnce({ data: null });
  getOrganization.mockResolvedValueOnce({ createdBy: "user_creator" });
  rpc.mockResolvedValueOnce({ data: workspace }).mockResolvedValueOnce({ data: member });
  await expect(verifySession(source)).resolves.toMatchObject({ memberId: "member" });
  expect(rpc).toHaveBeenNthCalledWith(1, "ensure_workspace", {
    p_clerk_org_id: orgId, p_created_by: "user_creator", p_signup_source: expected,
  });
  rpc.mockClear();
  await expect(verifySession(source)).resolves.toMatchObject({ memberId: "member" });
  expect(rpc).not.toHaveBeenCalled();
});

it("shares Clerk profile lookups until the 60-second expiry and refreshes both names", async () => {
  vi.useFakeTimers();
  arrange("user_ttl", "org_ttl");
  getUser.mockResolvedValue({ firstName: "Original", emailAddresses: [] });
  getOrganization.mockResolvedValue({ name: "Original org" });
  async function profile() {
    return renderRequest(async () => {
      const session = await verifySession();
      if (session.kind !== "active") throw new Error("Missing session fixture.");
      return getMemberProfile(session);
    });
  }
  expect(await profile()).toMatchObject({ member: { name: "Original", savedSignatureStyle: "script" } });
  getUser.mockResolvedValue({ firstName: "Renamed", emailAddresses: [] });
  getOrganization.mockResolvedValue({ name: "Renamed org" });
  vi.advanceTimersByTime(59_999);
  expect(await profile()).toMatchObject({ member: { name: "Original" }, organization: { name: "Original org" } });
  expect(getUser).toHaveBeenCalledExactlyOnceWith("user_ttl");
  expect(getOrganization).toHaveBeenCalledExactlyOnceWith({ organizationId: "org_ttl" });
  vi.advanceTimersByTime(1);
  expect(await profile()).toMatchObject({ member: { name: "Renamed" }, organization: { name: "Renamed org" } });
  expect(getUser).toHaveBeenCalledTimes(2);
  expect(getOrganization).toHaveBeenCalledTimes(2);
  expect(from.mock.calls).toEqual([["workspaces"], ["workspaces"], ["workspaces"]]);
});

const previousEmail = "previous@example.test";
const currentEmail = "current@example.test";

function clerkMember(emailAddress: string) {
  return {
    firstName: "Sender", primaryEmailAddressId: "primary",
    emailAddresses: [{ id: "primary", emailAddress, verification: { status: "verified" } }],
  };
}

it("uses the current Clerk name, logo and verified address in an invitation with warm profile caches", async () => {
  arrange("user_invitation_profile", "org_invitation_profile");
  getUser.mockResolvedValue(clerkMember(previousEmail));
  getOrganization.mockResolvedValue({ name: "Original studio", hasImage: false });
  const session = await verifySession();
  if (session.kind !== "active") throw new Error("Missing session fixture.");
  expect((await getMemberProfile(session)).organization.logoUrl).toBeUndefined();
  getUser.mockResolvedValue(clerkMember(currentEmail));
  getOrganization.mockResolvedValue({
    name: "Current studio", hasImage: true, imageUrl: "https://img.clerk.com/example",
  });
  const profile = await getInvitationSenderProfile(session);
  expect(profile.member.email).toBe(currentEmail);
  expect(profile.organization).toMatchObject({
    name: "Current studio", logoUrl: "https://img.clerk.com/example?width=128&height=128&fit=scale-down",
  });
});

async function changePrimaryEmail(userId: string) {
  arrange(userId);
  getOrganization.mockResolvedValue({ name: "Studio" });
  getUser.mockResolvedValue(clerkMember(previousEmail));
  const session = await verifySession();
  if (session.kind !== "active") throw new Error("Missing session fixture.");
  expect((await getMemberProfile(session)).member.email).toBe(previousEmail);
  getUser.mockResolvedValue(clerkMember(currentEmail));
  return session;
}

it("delivers a queued completion to the current Clerk primary address with a warm profile cache", async () => {
  await changePrimaryEmail("user_delivery");
  const env = {
    ...postmarkFixtureSecrets,
    APP_BASE_URL: "https://app.example.test",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
    CLERK_SECRET_KEY: "sk_test_example",
    SUPABASE_URL: "https://db.example.test",
    SUPABASE_SECRET_KEY: "example-placeholder",
    EMAIL_TRANSPORT: "postmark",
    POSTMARK_SERVER_TOKEN: "fake-postmark",
    POSTMARK_FROM_EMAIL: "sender@example.test",
    DEV_PREVIEW_ORIGIN: undefined,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ MessageID: "test-message" }));
  vi.stubGlobal("fetch", request);
  const rows: Record<string, unknown> = {
    workspaces: workspace,
    workspace_members: { ...member, clerk_user_id: "user_delivery", workspaces: workspace },
    documents: { file_name: "agreement.pdf", page_count: 1 },
    agreement_signers: [],
    agreement_copy_recipients: [],
  };
  from.mockImplementation((table?: string) => {
    const result = () => ({ data: rows[table ?? ""], error: null });
    return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: result, maybeSingle: result, order: result };
  });
  getUserList.mockResolvedValue({ data: [{ ...clerkMember(currentEmail), id: "user_delivery" }], totalCount: 1 });
  try {
    const receipt = {
      id: "receipt", claim_token: "lease", claimed_at: new Date().toISOString(), kind: "completion", member_id: member.id,
      message: {
          subject: "Completed", text: "Download the PDFs", html: "<p>Download the PDFs</p>",
          signed_url: "https://app.example.test/download/token?file=signed",
          certificate_url: "https://app.example.test/download/token?file=certificate",
        },
    };
    rpc.mockResolvedValueOnce({ data: [receipt] }).mockResolvedValueOnce({ data: "allowed" })
      .mockResolvedValueOnce({}).mockResolvedValueOnce({ data: [] });
    const agreement = {
      id: "agreement", workspace_id: workspace.id, document_id: "document", sender_id: member.id, status: "completed",
      certificate_required: true, certificate_sha256: "a".repeat(64), certificate_byte_size: 100_000,
    } as AgreementRow;
    await deliverAgreementUpdates(agreement);
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).To).toBe(currentEmail);
    expect(getUser).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("admit_external_email", expect.objectContaining({ p_address_hash: null }));
  } finally {
    from.mockImplementation(() => ({ select: vi.fn().mockReturnThis(), eq, maybeSingle: lookup }));
  }
});

it("uses the previous Clerk primary address for invited signing only until the 60-second cache expires", async () => {
  vi.useFakeTimers();
  const session = await changePrimaryEmail("user_signing");
  const id = "46b663f0-d648-4ac7-a963-93ec38820d09";
  from.mockImplementation((table?: string) => {
    const filters = new Map<string, string>();
    return {
      select: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      eq: vi.fn(function (this: unknown, key: string, value: string) {
        filters.set(key, value);
        return this;
      }),
      maybeSingle: vi.fn(() => ({
        data: table === "agreements" ? { id, workspace_id: workspace.id, status: "waiting" }
          : filters.get("email") === previousEmail ? { id: "invited" } : null,
        error: null,
      })),
    };
  });
  try {
    vi.advanceTimersByTime(59_999);
    await expect(renderRequest(() => requireMemberSigner(id, session))).resolves.toMatchObject({ signerId: "invited" });
    expect(getUser).toHaveBeenCalledExactlyOnceWith("user_signing");
    vi.advanceTimersByTime(1);
    await expect(renderRequest(() => requireMemberSigner(id, session))).rejects.toMatchObject({ status: 404 });
    expect(getUser).toHaveBeenCalledTimes(2);
  } finally {
    from.mockImplementation(() => ({ select: vi.fn().mockReturnThis(), eq, maybeSingle: lookup }));
  }
});
