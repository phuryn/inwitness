// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET as pathResource } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { GET as rootResource } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as issuerDocument } from "@/app/.well-known/oauth-authorization-server/route";
import { GET, POST, OPTIONS, DELETE } from "@/app/mcp/route";
import PreviewPage from "@/app/agreements/previews/[id]/page";
import { GET as previewPdf } from "@/app/agreements/previews/[id]/pdf/route";
import { Landing } from "@/app/Landing";
import GuidePage from "@/app/guides/[slug]/page";
import PrivacyPage from "@/app/privacy/page";
import { mcpCapabilityRestrictions, mcpFaqCapabilities, en } from "@/i18n/en";
import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { withPreparationSlot } from "@/lib/data/real/upload-capacity";
import { AgreementInputError, checkDb, SendRequestExistsError } from "@/lib/data/real/request";
import { signerView } from "@/lib/data/real/signing-projection";
import { templateDefinitionSchema } from "@/lib/domain/templates";
import { opaqueKey } from "@/lib/mcp/access";
import { readTemplatePreview, renderDocument, renderTemplatePreview } from "@/lib/mcp/document-render";
import { documentPreviewUrl } from "@/lib/mcp/render-preview";
import { instructions, listTools, tools } from "@/lib/mcp/tools";
import type { AgreementRow, McpDocumentRenderRow, SignerRow } from "@/lib/supabase/types";

const origin = "https://example.test";
const issuer = "https://clerk.example.test";
const url = origin + "/mcp";
const metadata = origin + "/.well-known/oauth-protected-resource/mcp";
const agreementId = "9acbd30d-45e8-47d1-97b8-4a2d92316ca0";
const templateId = "ad220226-eddd-471a-9baa-cf29572e7f70";
const requestId = "d5499303-37d1-47d3-b9ec-facd9f296a00";
const renderId = "1e073b66-077f-4829-b96e-aee15cb0b05a";
const at = "2026-12-08T10:00:00Z";
const hidden = "sb_secret_fixture_value_not_for_clients";
const senderProfile = { member: { name: "Alex Morgan", email: "alex@example.test" } };
const row: AgreementRow = {
  id: agreementId, reference: "ABCD1234", workspace_id: "workspace", sender_id: "member", document_id: "internal-document",
  title: "Test agreement", subject: "Invitation subject", message: hidden, status: "waiting", revision: 1,
  is_sample: false, sign_in_order: true, source_template_id: templateId, sender_values: { price: "100" },
  created_at: at, sent_at: at, completed_at: null, closed_at: null, expires_at: "2027-01-07T10:00:00Z",
  completion_event_id: null, completion_started_at: null, signed_pdf_sha256: null, signed_pdf_byte_size: null,
  finish_download_token_hash: hidden, finish_download_expires_at: null,
};
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "example-key", kty: "RSA", alg: "RS256", use: "sig" };
let testTime = Date.parse(at);

const mocks = vi.hoisted(() => ({
  jwks: vi.fn(), member: vi.fn(), budget: vi.fn(), log: vi.fn(), workspace: vi.fn(),
  organization: vi.fn(), workspaceMember: vi.fn(), ensureWorkspace: vi.fn(), ensureWorkspaceMember: vi.fn(),
  profile: vi.fn(), recent: vi.fn(), agreement: vi.fn(), templates: vi.fn(), start: vi.fn(), send: vi.fn(),
  receipt: vi.fn(), pause: vi.fn(), agreementRow: vi.fn(), after: [] as (() => Promise<void>)[],
  render: vi.fn(), register: vi.fn(), upload: vi.fn(), remove: vi.fn(), startRendered: vi.fn(),
  signedUrl: vi.fn(), uploadBudget: vi.fn(), storageBudget: vi.fn(), sendWindow: vi.fn(),
  browserSession: vi.fn(), renderUse: vi.fn(), invitationProfile: vi.fn(), templateSource: vi.fn(),
  templateRow: vi.fn(), templateVersion: vi.fn(), saveVersion: vi.fn(),
  templatePage: vi.fn(), templateReceipt: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (work: () => Promise<void>) => mocks.after.push(work),
}));
vi.mock("@/lib/auth/session", () => ({
  getOAuthClerkClient: () => ({
    jwks: { getJwks: mocks.jwks },
    organizations: { getOrganizationMembershipList: mocks.member, getOrganization: mocks.organization },
  }),
  getMemberProfile: mocks.profile,
  getInvitationSenderProfile: mocks.invitationProfile,
  verifySession: mocks.browserSession,
}));
vi.mock("@/components/auth/MemberDataBridge", () => ({
  MemberDataBridge: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/shell/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/data/real/agreements", () => ({
  listRecentPersonalAgreements: mocks.recent, readAgreementProgress: mocks.agreement,
  startTemplateDraft: mocks.start, startRenderedDraft: mocks.startRendered,
  sendMemberDraft: mocks.send, assertSendingNotPaused: mocks.pause,
}));
vi.mock("@/lib/data/real/templates", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/templates")>(),
  listTemplateInputs: mocks.templates,
  requireTemplate: async (...args: Parameters<typeof import("@/lib/data/real/templates").requireTemplate>) => {
    if (mocks.templateSource.getMockImplementation()) return mocks.templateSource(...args);
    return (await importOriginal<typeof import("@/lib/data/real/templates")>()).requireTemplate(...args);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    rpc(name: string, args: object) {
      if (name === "ensure_workspace") return mocks.ensureWorkspace(args);
      if (name === "ensure_workspace_member") return mocks.ensureWorkspaceMember(args);
      if (name === "register_mcp_document_render") return mocks.register(args);
      if (name === "admit_document_upload") return mocks.uploadBudget(args);
      if (name === "assert_document_storage_allowed") return mocks.storageBudget(args);
      if (name === "save_markdown_template_version") return mocks.saveVersion(args);
      return mocks.budget(name, args);
    },
    storage: { from: () => ({ upload: mocks.upload, remove: mocks.remove, createSignedUrl: mocks.signedUrl }) },
    from(table: string) {
      if (table === "mcp_call_log") return { insert: mocks.log };
      const criteria: Record<string, string> = {};
      let range: [number, number] | undefined;
      const query = {
        eq(column: string, value: string) { criteria[column] = value; return query; },
        gt(column: string, value: string) { criteria[column + "_after"] = value; return query; },
        like(column: string, value: string) { criteria[column + "_like"] = value; return query; },
        order() { return query; },
        limit() { return query; },
        range(from: number, to: number) { range = [from, to]; return query; },
        then(resolve: (value: unknown) => void) {
          if (table === "templates") return Promise.resolve(mocks.templatePage(criteria, range)).then(resolve);
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
        maybeSingle() {
          if (table === "workspaces") return mocks.workspace(criteria);
          if (table === "mcp_send_requests") return criteria.intent_hash_like ? mocks.renderUse(criteria)
            : range ? mocks.sendWindow(criteria, range) : mocks.receipt(criteria);
          if (table === "mcp_document_renders") return mocks.render(criteria);
          if (table === "agreements") return mocks.agreementRow(criteria);
          if (table === "templates") return mocks.templateRow(criteria);
          if (table === "markdown_template_versions") return mocks.templateVersion(criteria);
          if (table === "markdown_template_save_requests") return mocks.templateReceipt(criteria);
          return mocks.workspaceMember(criteria);
        },
      };
      return { select: () => query };
    },
  }),
}));

function token(overrides: Record<string, unknown> = {}, headerOverrides: Record<string, unknown> = {}) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ kid: jwk.kid, typ: "at+jwt", alg: "RS256", ...headerOverrides });
  const payload = encode({
    iss: issuer, aud: [url], sub: "user_example", org_id: "org_example", client_id: "https://example.com/client.json",
    scope: "openid profile email user:org:read", exp: Math.floor(Date.now() / 1000) + 3600, ...overrides,
  });
  const message = header + "." + payload;
  return message + "." + sign("RSA-SHA256", Buffer.from(message), privateKey).toString("base64url");
}

const wire = { accept: "application/json, text/event-stream", "content-type": "application/json" };
function request(method = "POST", payload?: unknown, bearer: string | null = token(), headers: Record<string, string> = {}) {
  return new Request(url, {
    method,
    body: payload === undefined ? undefined : JSON.stringify(payload),
    headers: { ...wire, ...(bearer === null ? {} : { authorization: "Bearer " + bearer }), ...headers },
  });
}
function rpc(method: string, params?: unknown) {
  return { jsonrpc: "2.0", id: 1, method, params };
}
async function call(name: string, args?: object) {
  const response = await POST(request("POST", rpc("tools/call", { name, arguments: args, _meta: { arbitrary: "private" } })));
  const body = await response.json();
  return { response, ...body };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  testTime += 61_000;
  vi.setSystemTime(testTime);
  for (const [key, value] of Object.entries({
    APP_BASE_URL: origin, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_" + Buffer.from("clerk.example.test" + "$").toString("base64"),
    CLERK_SECRET_KEY: "sk_test_example", SUPABASE_URL: "https://data.example.test", SUPABASE_SECRET_KEY: "example-placeholder",
  })) vi.stubEnv(key, value);
  mocks.jwks.mockResolvedValue({ keys: [jwk] });
  mocks.workspace.mockResolvedValue({ data: { id: "workspace", timezone: "UTC" }, error: null });
  mocks.workspaceMember.mockResolvedValue({ data: { id: "member" }, error: null });
  mocks.member.mockResolvedValue({ data: [{ role: "org:member", publicUserData: { userId: "user_example" } }] });
  mocks.organization.mockResolvedValue({ createdBy: "user_creator" });
  mocks.budget.mockResolvedValue({ data: 0, error: null });
  mocks.receipt.mockResolvedValue({ data: null, error: null });
  mocks.sendWindow.mockResolvedValue({ data: null, error: null });
  mocks.invitationProfile.mockResolvedValue(senderProfile);
  mocks.renderUse.mockResolvedValue({ data: null, error: null });
  mocks.uploadBudget.mockResolvedValue({ error: null });
  mocks.storageBudget.mockResolvedValue({ error: null });
  mocks.render.mockResolvedValue({ data: null, error: null });
  mocks.log.mockResolvedValue({ error: null });
  mocks.templateRow.mockImplementation(async ({ id }) => ({
    data: id === templateId ? { id, format: "pdf", workspace_id: "workspace", author_id: "member" } : null, error: null,
  }));
  mocks.templateVersion.mockResolvedValue({ data: null, error: null });
  mocks.templateReceipt.mockResolvedValue({ data: null, error: null });
  mocks.templatePage.mockResolvedValue({ data: [], error: null });
  mocks.after.length = 0;
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("coalesces a cold JWKS outage and retries after a short cooldown", async () => {
  const pending = Promise.withResolvers<{ keys: typeof jwk[] }>();
  mocks.jwks.mockReturnValueOnce(pending.promise);
  const ping = () => POST(request("POST", rpc("ping")));
  const requests = [ping(), ping()];
  expect(mocks.jwks).toHaveBeenCalledTimes(1);
  pending.reject(new Error("network"));
  for (const response of await Promise.all(requests)) {
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "authorization_unavailable" } });
    expect(response.headers.get("www-authenticate")).toBeNull();
  }
  expect((await ping()).status).toBe(503);
  expect(mocks.jwks).toHaveBeenCalledTimes(1);
  expect(mocks.member).not.toHaveBeenCalled();

  vi.setSystemTime(testTime + 5_000);
  expect((await ping()).status).toBe(200);
  expect(mocks.jwks).toHaveBeenCalledTimes(2);
});

it("logs missing, malformed and invalid credentials and disallowed methods only to the console", async () => {
  for (const [method, handle] of [["POST", POST], ["GET", GET], ["OPTIONS", OPTIONS]] as const) {
    const response = await handle(request(method, undefined, null));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Bearer resource_metadata="' + metadata + '"');
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
  expect((await DELETE(request("DELETE", undefined, null))).status).toBe(401);
  expect(mocks.jwks).not.toHaveBeenCalled();
  expect((await DELETE(request("DELETE"))).status).toBe(405);
  for (const bearer of ["malformed", token({ exp: 1 })]) {
    expect((await POST(request("POST", rpc("ping"), bearer, { "mcp-method": "caller-provided" }))).status).toBe(401);
  }
  expect(mocks.after).toHaveLength(0);
  expect(mocks.log).not.toHaveBeenCalled();
  const expected = [
    ["POST", 401, "authentication_required", null, null],
    ["GET", 401, "authentication_required", null, null],
    ["OPTIONS", 401, "authentication_required", null, null],
    ["DELETE", 401, "authentication_required", null, null],
    ["DELETE", 405, "method_not_allowed", null, null],
    ["POST", 401, "invalid_token", "other", "format"],
    ["POST", 401, "invalid_token", "other", "expired"],
  ] as const;
  expect(vi.mocked(console.info).mock.calls.map(([line, ...extra]) => [JSON.parse(line), ...extra])).toEqual(
    expected.map(([http_method, status, outcome, method_header, reason]) => [{
      http_method, status, outcome, method_header, rpc_method: null, protocol_version: null,
      tool: null, client: status === 405 ? "OAuth client" : null, duration_ms: expect.any(Number), ...(reason ? { reason } : {}),
    }]),
  );
});

it("links both resource documents to the exact endpoint and fails closed on a mismatched issuer relay", async () => {
  const documents = await Promise.all([pathResource(), rootResource()].map((response) => response.json()));
  expect(documents[0]).toEqual(documents[1]);
  expect(documents[0]).toMatchObject({ resource: url, authorization_servers: [issuer] });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ issuer }))
    .mockResolvedValueOnce(Response.json({ issuer: origin }));
  vi.stubGlobal("fetch", fetch);
  expect((await issuerDocument()).headers.get("access-control-allow-origin")).toBe("*");
  expect(fetch.mock.calls[0][0]).toBe(issuer + "/.well-known/oauth-authorization-server");
  const failed = await issuerDocument();
  expect(failed.status).toBe(502);
  expect(failed.headers.get("cache-control")).toBe("no-store");
});

it("pins JWT type, issuer, audience and expiration and throttles arbitrary key IDs", async () => {
  const message = rpc("ping");
  expect((await POST(request("POST", message))).status).toBe(200);
  expect((await POST(request("POST", message, token({}, { typ: "application/at+jwt" })))).status).toBe(200);
  expect((await POST(request("POST", message, token({ aud: undefined })))).status).toBe(200);
  for (const invalid of [token({ aud: origin }), token({ aud: [] }), token({ iss: origin }), token({ exp: 1 }),
    token({}, { typ: "JWT" }), token({}, { kid: "unknown" }), token({}, { kid: "different" })]) {
    const response = await POST(request("POST", message, invalid));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  }
  expect(mocks.jwks).toHaveBeenCalledTimes(1);
  expect(mocks.member).toHaveBeenCalledTimes(3);
});

it("uses the last good JWKS during a failed refresh and retries without waiting a minute", async () => {
  const ping = (bearer = token()) => POST(request("POST", rpc("ping"), bearer));
  expect((await ping()).status).toBe(200);
  mocks.jwks.mockRejectedValueOnce(new Error("network"));
  testTime += 60_000;
  vi.setSystemTime(testTime);
  expect((await ping()).status).toBe(200);
  expect((await ping(token({}, { kid: "unknown" }))).status).toBe(401);
  expect(mocks.jwks).toHaveBeenCalledTimes(2);

  vi.setSystemTime(testTime + 5_000);
  expect((await ping()).status).toBe(200);
  expect(mocks.jwks).toHaveBeenCalledTimes(3);
});

it("shares a pending JWKS refresh even after the refresh interval has elapsed", async () => {
  const pending = Promise.withResolvers<{ keys: typeof jwk[] }>();
  mocks.jwks.mockReturnValueOnce(pending.promise);
  const ping = () => POST(request("POST", rpc("ping")));
  const first = ping();
  testTime += 60_000;
  vi.setSystemTime(testTime);
  const second = ping();
  pending.resolve({ keys: [jwk] });
  expect((await Promise.all([first, second])).map(({ status }) => status)).toEqual([200, 200]);
  expect(mocks.jwks).toHaveBeenCalledTimes(1);
});

it("rechecks live membership and sending permission on every call, ignoring JWT role", async () => {
  const sameToken = token({ org_role: "org:admin" });
  const initialize = rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "test", version: "1" }, _meta: { locale: "en" } });
  const first = await POST(request("POST", initialize, sameToken));
  expect(await first.json()).toMatchObject({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "inwitness" } } });
  mocks.member.mockResolvedValueOnce({ data: [{ role: "org:viewer", publicUserData: { userId: "user_example" } }] })
    .mockResolvedValueOnce({ data: [] })
    .mockRejectedValueOnce(new Error("network"));
  for (const status of [403, 403, 503]) {
    expect((await POST(request("POST", rpc("ping"), sameToken))).status).toBe(status);
  }
  expect(mocks.member).toHaveBeenCalledTimes(4);
  expect(mocks.member).toHaveBeenLastCalledWith({ organizationId: "org_example", userId: ["user_example"], limit: 1 });
});

it("discards ChatGPT request metadata and remains strict about tool arguments", async () => {
  const metadata = {
    "openai/locale": "en-XA", "webplus/i18n": "locale-hint", "openai/userAgent": "agent-hint",
    "openai/userLocation": {
      city: "LocationHint", region: "RegionHint", country: "CountryHint",
      timezone: "TimeZoneHint", longitude: 123.456, latitude: 12.345,
    },
    "openai/subject": "subject-hint", "openai/session": "conversation-hint", "openai/organization": "org-hint",
    "openai/request_id": "request-hint", callId: "call-hint", itemId: "item-hint", progressToken: "progress-hint",
    sessionId: "session-hint", traceparent: "trace-parent-hint", tracestate: "trace-state-hint", windowId: "window-hint",
  };
  const headers = {
    "x-openai-subject": metadata["openai/subject"], "x-openai-session": metadata["openai/session"],
    traceparent: metadata.traceparent, tracestate: metadata.tracestate,
  };
  mocks.recent.mockResolvedValue([{ row, status: "waiting" }]);
  const init = await POST(request("POST", rpc("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" },
    _meta: { "openai/locale": metadata["openai/locale"] },
  })));
  expect(init.status).toBe(200);
  const initialized = await init.json();
  expect(initialized).toMatchObject({ result: { protocolVersion: "2025-11-25" } });
  const toolCall = (args: object) => POST(request("POST", rpc("tools/call", {
    name: "list_recent_agreements", arguments: args, _meta: metadata,
  }), token(), headers));
  const response = await toolCall({ limit: 1 });
  expect(response.status).toBe(200);
  const reply = await response.json();
  expect(reply).toMatchObject({ result: { structuredContent: { agreements: [{ agreement_id: agreementId }] } } });
  expect(await (await toolCall({ limit: 1, _meta: metadata })).json()).toMatchObject({ error: { code: -32602 } });
  expect(mocks.recent).toHaveBeenCalledOnce();
  await Promise.all(mocks.after.map((work) => work()));
  expect(mocks.log.mock.calls.map(([log]) => log.outcome)).toEqual(["ok", "ok", "invalid_arguments"]);
  const observed = JSON.stringify([initialized, reply, mocks.log.mock.calls, vi.mocked(console.info).mock.calls]);
  expect(observed).not.toMatch(/openai\/|_meta|[Hh]int|en-XA|123\.456|12\.345/);
});

it("provisions a missing workspace for a member with sending permission", async () => {
  mocks.workspace.mockResolvedValue({ data: null, error: null });
  mocks.ensureWorkspace.mockResolvedValue({ data: { id: "new-workspace", timezone: "UTC" }, error: null });
  mocks.workspaceMember.mockResolvedValue({ data: null, error: null });
  mocks.ensureWorkspaceMember.mockResolvedValue({ data: { id: "new-member" }, error: null });
  mocks.recent.mockResolvedValue([]);

  const { response, result } = await call("list_recent_agreements");
  expect(response.status).toBe(200);
  expect(result.structuredContent).toEqual({ agreements: [] });
  expect(mocks.organization).toHaveBeenCalledExactlyOnceWith({ organizationId: "org_example" });
  expect(mocks.ensureWorkspace).toHaveBeenCalledExactlyOnceWith({
    p_clerk_org_id: "org_example", p_created_by: "user_creator", p_signup_source: "agent",
  });
  expect(mocks.budget.mock.calls.map(([name, args]) => [name, args.p_scope])).toEqual([
    ["spend_mcp_budget", "admission"], ["spend_mcp_budget", "actor"], ["spend_mcp_budget", "workspace"],
  ]);
  expect(mocks.ensureWorkspaceMember).toHaveBeenCalledExactlyOnceWith({
    p_workspace_id: "new-workspace", p_clerk_user_id: "user_example",
  });
  expect(mocks.recent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    workspaceId: "new-workspace", workspaceTimezone: "UTC", memberId: "new-member",
  }), undefined, 20, undefined);
  await Promise.all(mocks.after.map((work) => work()));
  expect(JSON.stringify([mocks.log.mock.calls, vi.mocked(console.info).mock.calls]))
    .not.toMatch(/org_example|user_example|user_creator|new-workspace|new-member/);
});

it.each([
  { caller: "a non-member", memberships: [] },
  { caller: "a member without sending permission", memberships: [{ role: "org:viewer", publicUserData: { userId: "user_example" } }] },
])("refuses $caller before provisioning a workspace", async ({ memberships }) => {
  mocks.workspace.mockResolvedValue({ data: null, error: null });
  mocks.member.mockResolvedValue({ data: memberships });
  const response = await POST(request("POST", rpc("ping")));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: {
    code: "forbidden", message: "You need permission to send agreements in this organization.",
  } });
  expect(mocks.organization).not.toHaveBeenCalled();
  expect(mocks.ensureWorkspace).not.toHaveBeenCalled();
});

it.each([
  ["PT410", "workspace_closing", "This organization's workspace is closed."],
  ["PT429", "workspace_creation_limit", "The account that created this organization has reached its limit of new Inwitness organizations."],
])("refuses workspace provisioning with %s", async (rpcCode, code, message) => {
  mocks.workspace.mockResolvedValue({ data: null, error: null });
  mocks.ensureWorkspace.mockResolvedValue({ data: null, error: { code: rpcCode } });
  const response = await POST(request("POST", rpc("ping")));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: { code, message } });
  expect(mocks.ensureWorkspaceMember).not.toHaveBeenCalled();
});

it("returns a retryable outage when the workspace creation RPC fails", async () => {
  mocks.workspace.mockResolvedValue({ data: null, error: null });
  mocks.ensureWorkspace.mockResolvedValue({ data: null, error: { code: "XX000" } });
  const response = await POST(request("POST", rpc("ping")));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: "authorization_unavailable" } });
  expect(mocks.ensureWorkspace).toHaveBeenCalledOnce();
  expect(mocks.ensureWorkspaceMember).not.toHaveBeenCalled();
});

it.each(["fails", "has no creator"])("returns a retryable outage when the Clerk organization lookup %s", async (outcome) => {
  mocks.workspace.mockResolvedValue({ data: null, error: null });
  if (outcome === "fails") mocks.organization.mockRejectedValue(new Error("network"));
  else mocks.organization.mockResolvedValue({});
  const response = await POST(request("POST", rpc("ping")));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: "authorization_unavailable" } });
  expect(mocks.ensureWorkspace).not.toHaveBeenCalled();
});

it("limits admission before membership lookups", async () => {
  mocks.budget.mockResolvedValueOnce({ data: 12, error: null });
  const limited = await POST(request("POST", rpc("ping")));
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("12");
  expect(mocks.member).not.toHaveBeenCalled();
  expect(mocks.budget.mock.calls.map(([name, args]) => [name, args.p_scope])).toEqual([
    ["spend_mcp_budget", "admission"],
  ]);
});

it.each(["admission", "actor", "workspace"])("logs the %s rate refusal without inserting a call log", async (scope) => {
  mocks.budget.mockImplementation(async (_name, args) => ({ data: args.p_scope === scope ? 12 : 0, error: null }));
  expect((await POST(request("POST", rpc("ping")))).status).toBe(429);
  await Promise.all(mocks.after.map((work) => work()));
  expect(mocks.log).not.toHaveBeenCalled();
  expect(vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(line)))
    .toContainEqual(expect.objectContaining({ status: 429, outcome: "rate_limited" }));
});

it("verifies the bearer and rejects invalid transport requests before admission", async () => {
  for (const [handle, req, status] of [
    [GET, request("GET"), 405],
    [POST, request("POST", rpc("ping"), token(), { origin: "https://foreign.example.test" }), 403],
    [POST, request("POST", rpc("ping"), token(), { "sec-fetch-site": "cross-site" }), 403],
    [POST, request("POST", rpc("ping"), token(), { "content-type": "text/plain" }), 415],
    [POST, request("POST", rpc("ping"), token(), { accept: "application/json" }), 406],
  ] as const) expect((await handle(req)).status).toBe(status);
  expect(mocks.jwks).toHaveBeenCalledOnce();
  expect(mocks.budget).not.toHaveBeenCalled();
  expect(mocks.after).toHaveLength(0);
});

it("uses fixed labels for unverified token headers", async () => {
  const examples = [
    [token({}, { typ: "caller-label", alg: "caller-algorithm" }), "header:other,alg:other"],
    [token({}, { typ: "JWT" }), "header:jwt,alg:rs256"],
    [token({}, { kid: "" }), "header:at+jwt,alg:rs256"],
    ["eA.e30.eA", "header:unreadable,alg:unreadable"],
  ];
  for (const [bearer] of examples) expect((await POST(request("POST", rpc("ping"), bearer))).status).toBe(401);
  expect(vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(line).reason))
    .toEqual(examples.map(([, reason]) => reason));
});

it("negotiates the transport, bounds streamed bodies, and keeps JSON-RPC errors distinct", async () => {
  const ping = rpc("ping");
  for (const [headers, expected] of [
    [{ "mcp-protocol-version": "2026-07-28" }, 400],
    [{ accept: "application/json, text/event-stream;q=0" }, 406],
    [{ "content-type": "text/plain" }, 415],
    [{ origin: "https://example.com" }, 403],
  ] as const) expect((await POST(request("POST", ping, token(), headers))).status).toBe(expected);
  const large = request("POST", "a".repeat(3000 * 1024 - 1));
  expect(large.headers.has("content-length")).toBe(false);
  expect((await POST(large)).status).toBe(413);
  const invalid = await POST(new Request(url, { method: "POST", headers: { ...wire, authorization: "Bearer " + token() }, body: "{" }));
  expect(await invalid.json()).toMatchObject({ error: { code: -32700 } });
  for (const [payload, code] of [[[], -32600], [rpc("resources/list"), -32601],
    [rpc("tools/call", { name: "void_agreement" }), -32602]] as const) {
    const response = await POST(request("POST", payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ error: { code } });
  }
  const noId = await POST(request("POST", { jsonrpc: "2.0", method: "tools/call", params: { name: "send_from_template" } }));
  expect(noId.status).toBe(202);
  expect(mocks.send).not.toHaveBeenCalled();
});

const inputs = {
  request_id: requestId, template_id: templateId, people: { buyer: { name: "Example Person", email: "signer@example.test" } },
  values: { price: "100" },
};
const source = `---
title: Example agreement
signing_order: true
roles:
  - { id: buyer, label: Buyer }
  - { id: records, label: Records, kind: copy }
variables:
  unused: { label: Unused variable, required: false }
---
Agreement terms.

[[page-break]]

:::keep-together
The parties agree to these terms.

| Buyer |
|---|
| [[signature role=buyer id=buyer-signature]] |
| [[signature role=buyer id=buyer-acknowledgment]] |
:::
`;
const renderedInputs = {
  request_id: requestId, render_id: renderId,
  people: { ...inputs.people, records: { name: "Records Person", email: "records@example.test" } },
};
const renderedRow: McpDocumentRenderRow = {
  id: renderId, workspace_id: "workspace", creator_id: "colleague", created_at: at, expires_at: "2027-01-08T10:30:00Z",
  title: "Example agreement", paper: "a4", sign_in_order: true,
  source_sha256: "source", pdf_sha256: "pdf", intent_hash: "intent", byte_size: 100, page_count: 2,
  roles: [{ id: "buyer", label: "Buyer", kind: "signer" }, { id: "records", label: "Records", kind: "copy" }],
  fields: [
    { id: "buyer-signature", type: "signature", signerId: "buyer", label: "Signature", required: true,
      rect: { page: 2, x: 50, y: 180, width: 198, height: 45 } },
    { id: "buyer-acknowledgment", type: "signature", signerId: "buyer", label: "Signature", required: true,
      rect: { page: 2, x: 50, y: 120, width: 198, height: 45 } },
  ],
  warnings: [],
};

async function seedRenderer(withAnchor = true) {
  vi.stubEnv("GOTENBERG_URL", "http://127.0.0.1:3300");
  vi.stubEnv("GOTENBERG_USERNAME", "fixture");
  vi.stubEnv("GOTENBERG_PASSWORD", "fixture");
  const pdf = await PDFDocument.create();
  pdf.addPage([594, 842]).drawText("Page one");
  const page = pdf.addPage([594, 800]);
  page.drawText("Closing clause");
  if (withAnchor) {
    page.node.set(PDFName.of("Annots"), pdf.context.obj(renderedRow.fields.map(({ id, rect: { x, y, width, height } }) =>
      pdf.context.obj({
        Type: "Annot", Subtype: "Link", Rect: [x, y, x + width, y + height],
        A: { S: "URI", URI: PDFString.of(`https://field.invalid/${id}`) },
      }),
    )));
  }
  const bytes = await pdf.save();
  const chromium = vi.fn<(init?: RequestInit) => Promise<Response>>(async () => new Response(new Uint8Array(bytes)));
  let stored: Uint8Array<ArrayBuffer>;
  const rows: McpDocumentRenderRow[] = [];
  mocks.upload.mockImplementation(async (_path, content) => {
    stored = content;
    return { error: null };
  });
  mocks.register.mockImplementation(async ({ p_render, p_lifetime_seconds }) => {
    const data = {
      ...p_render, created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + p_lifetime_seconds * 1000).toISOString(),
    };
    rows.push(data);
    mocks.render.mockImplementation(async (criteria) => {
      const { workspace_id, creator_id, id, intent_hash, expires_at_after } = criteria;
      return { data: rows.find((row) => row.workspace_id === workspace_id &&
        (!creator_id || row.creator_id === creator_id) && row.expires_at > expires_at_after &&
        (id === row.id || intent_hash === row.intent_hash)) ?? null, error: null };
    });
    return { data, error: null };
  });
  mocks.signedUrl.mockResolvedValue({ data: { signedUrl: "https://data.example.test/private-pdf" }, error: null });
  vi.stubGlobal("fetch", (target: URL | string, init?: RequestInit) => {
    const targetUrl = new URL(target);
    if (targetUrl.origin === "http://127.0.0.1:3300" &&
        targetUrl.pathname === "/forms/chromium/convert/html") return chromium(init);
    if (targetUrl.href === "https://data.example.test/private-pdf") return Promise.resolve(new Response(stored));
    throw new Error("Unexpected fetch in MCP render test.");
  });
  return chromium;
}

function seedRenderedSend() {
  mocks.render.mockImplementation(async ({ id, workspace_id, expires_at_after }) => ({
    data: id === renderId && workspace_id === renderedRow.workspace_id &&
      new Date(renderedRow.expires_at) > new Date(expires_at_after) ? renderedRow : null,
    error: null,
  }));
  mocks.startRendered.mockResolvedValue({ id: agreementId, revision: row.revision });
  mocks.send.mockResolvedValue({ id: agreementId, sentAt: at });
}

function seedToolResults() {
  const signer: SignerRow = {
    agreement_id: agreementId, workspace_id: "workspace", id: "buyer", position: 0, member_id: "internal-member",
    name: "Example Person", email: "signer@example.test", display_email: "signer@example.test", color_slot: 1,
    token_hash: hidden, link_seed: hidden, signed_at: null, adopted_style: null, drawn_adoption: null,
    identity_version: 2, invited_at: at, last_reminder_at: at,
  };
  const first = signerView(signer, undefined, [{ signer_id: signer.id, at, kind: "opened", identity_version: 2 }]);
  const second = signerView({ ...signer, id: "copy-hidden-signer", position: 1, signed_at: at }, undefined);
  const rect = { page: 1, x: 10, y: 10, width: 120, height: 24 };
  const { roles, values } = templateDefinitionSchema.parse({
    roles: [
      { id: "buyer", label: "Buyer", kind: "signer", defaultPerson: { name: "Template Default", email: "default@example.test" } },
      { id: "copy-role", label: "Records", kind: "copy" },
    ],
    fields: [{ id: "internal-signature-field", type: "signature", signerId: "buyer", required: true, rect }],
    values: [{ id: "price", label: "Price", rect }],
    signInOrder: true,
  });
  mocks.recent.mockResolvedValue([{ row, status: "waiting" }]);
  mocks.agreement.mockResolvedValue({ row, status: "waiting", people: [first, second], next: [first] });
  mocks.templates.mockResolvedValue({ templates: [{ id: templateId, name: "Example template", format: "pdf", roles, values }], nextOffset: 10 });
  mocks.saveVersion.mockImplementation(async ({ p_definition }) => ({ data: { ...savedVersion, definition: p_definition, warnings: [{
    code: "BRACKET_PLACEHOLDER", severity: "warning", message: "Review the placeholder", line: 10, text: "[Effective Date]",
  }] }, error: null }));
  mocks.start.mockResolvedValue({ ...row, status: "draft", sent_at: null });
  mocks.send.mockResolvedValue({ id: agreementId, sentAt: at });
}

const toolArgs = {
  list_recent_agreements: {}, get_agreement: { agreement_id: agreementId }, list_templates: {}, send_from_template: inputs,
  save_template: { request_id: requestId, source: source.replace("label: Unused variable", "label: Unused variable, default: Example text") },
  get_template_source: { template_id: templateId },
};
const allToolArgs = {
  ...toolArgs, render_document: { source }, send_document: renderedInputs,
} satisfies Record<keyof typeof tools, object>;

it("publishes eight complete tool contracts and checks them against the real route handlers and released FAQ", async () => {
  seedToolResults();
  await seedRenderer();
  const response = await POST(request("POST", rpc("tools/list")));
  const listed = (await response.json()).result.tools as ReturnType<typeof listTools>;
  expect(listed).toEqual(listTools());
  expect(listed).toHaveLength(8);
  expect(listed.find(({ name }) => name === "send_from_template")?.inputSchema).toMatchObject({ properties: {
    values: { description: expect.stringContaining("Markdown variable IDs from list_templates") },
  } });
  expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThan(20_000);
  expect(listed.filter(({ name }) => name in toolArgs).map(({ name }) => name).sort()).toEqual(Object.keys(mcpFaqCapabilities).sort());
  const html = renderToStaticMarkup(<Landing upload={{ megabytes: 18, pages: 500 }} />);
  expect(html).toContain(en["landing.faq.mcp.question"]);
  expect(html).toContain(en["landing.faq.mcp.url"]);
  expect(html).toContain('href="/guides/connect-chatgpt-or-claude"');
  const guide = renderToStaticMarkup(await GuidePage({
    params: Promise.resolve({ slug: "connect-chatgpt-or-claude" }), searchParams: Promise.resolve({}),
  }));
  for (const phrase of Object.values(mcpFaqCapabilities)) expect(guide).toContain(phrase);
  expect(guide).toContain(en["landing.faq.mcp.url"]);
  expect(guide).toContain(mcpCapabilityRestrictions);
  expect(instructions).toContain(mcpCapabilityRestrictions);
  function descriptions(schema: unknown) {
    if (!schema || typeof schema !== "object") return;
    if ("properties" in schema) {
      for (const property of Object.values(schema.properties as Record<string, object>)) expect(property).toHaveProperty("description");
    }
    for (const value of Object.values(schema)) descriptions(value);
  }
  for (const entry of listed) {
    descriptions(entry.inputSchema);
    expect(entry.outputSchema).toMatchObject({ type: "object" });
    expect(entry.outputSchema).not.toHaveProperty("additionalProperties");
    const name = entry.name as keyof typeof tools;
    const writes = name === "send_from_template" || name === "send_document";
    expect(entry.annotations).toEqual({ title: entry.title, readOnlyHint: !writes && name !== "save_template" && name !== "render_document", destructiveHint: writes,
      openWorldHint: writes, idempotentHint: name !== "render_document" });
    if (name === "save_template") mocks.profile.mockResolvedValue(senderProfile);
    if (name === "get_template_source") seedMarkdownTemplate();
    if (name === "send_from_template") mocks.templateRow.mockResolvedValue({ data: { ...markdownRow, format: "pdf" }, error: null });
    if (name === "send_document") seedRenderedSend();
    const { result } = await call(name, allToolArgs[name]);
    expect(z.fromJSONSchema(entry.outputSchema).safeParse(result.structuredContent).success).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    expect(result.content[0].text).not.toContain("signer@example.test");
  }
  expect(mocks.recent).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "workspace" }), undefined, 20, undefined);
  expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ memberId: "member" }), senderProfile,
    agreementId, row.revision, expect.any(Headers), { deadlineDays: 30, reminderDays: 3 }, requestId);
  expect((await call("send_from_template", { ...inputs, people: { buyer: { ...inputs.people.buyer, admin: true } } })).error.code).toBe(-32602);
});

const markdownSource = source.replace("unused: { label: Unused variable, required: false }",
  "terms: { label: Terms, multiline: true }").replace("Agreement terms.", "Agreement terms. {{terms}}");
const markdownRoles = [
  { id: "buyer", label: "Buyer", kind: "signer" }, { id: "records", label: "Records", kind: "copy" },
];
const markdownVariables = [{ id: "terms", label: "Terms", required: true, multiline: true }];
const markdownRow = {
  id: templateId, format: "markdown", revision: 2, workspace_id: "workspace", author_id: "member",
  definition: { roles: markdownRoles, variables: markdownVariables },
};
const savedVersion = {
  template_id: templateId, version: 1, name: "Example agreement", created_at: at,
  definition: markdownRow.definition, warnings: [], source: "\\x" + Buffer.from(markdownSource).toString("hex"),
};

function seedMarkdownTemplate() {
  mocks.templateRow.mockImplementation(async ({ id, workspace_id }) => ({
    data: id === templateId && workspace_id === "workspace" ? markdownRow : null, error: null,
  }));
  mocks.templateVersion.mockImplementation(async ({ workspace_id, template_id, version }) => ({
    data: workspace_id === "workspace" && template_id === templateId && [1, 2].includes(Number(version))
      ? { ...savedVersion, version: Number(version) } : null, error: null,
  }));
}

function toolRefusal(result: { isError?: boolean; content: { text: string }[] }) {
  expect(result).toHaveProperty("isError", true);
  expect(result).not.toHaveProperty("structuredContent");
  return JSON.parse(result.content[0].text).error;
}

it("s27 saves a new Markdown template and appends a version without rendering", async () => {
  mocks.profile.mockResolvedValue(senderProfile);
  mocks.saveVersion.mockResolvedValueOnce({ data: savedVersion, error: null });
  const first = await call("save_template", { request_id: requestId, source: markdownSource });
  expect(first.result?.structuredContent).toEqual({
    template_id: templateId, version: 1, name: "Example agreement", roles: markdownRoles, variables: markdownVariables, warnings: [],
  });
  seedMarkdownTemplate();
  const revised = markdownSource.replace("Example agreement", "Revised agreement").replace("Agreement terms.", "Effective [Effective Date].");
  const warnings = [{ code: "BRACKET_PLACEHOLDER", severity: "warning", message: "Review the placeholder", line: 10, text: "[Effective Date]" }];
  mocks.saveVersion.mockResolvedValueOnce({ data: { ...savedVersion, name: "Revised agreement", version: 3, warnings }, error: null });
  const second = await call("save_template", { request_id: renderId, template_id: templateId, source: revised });
  expect(second.result.structuredContent).toMatchObject({ template_id: templateId, version: 3, name: "Revised agreement", warnings });
  expect(mocks.saveVersion.mock.calls[0][0]).toMatchObject({ p_template_id: null, p_request_id: requestId, p_source: savedVersion.source });
  expect(mocks.saveVersion.mock.calls[1][0]).toMatchObject({ p_template_id: templateId, p_request_id: renderId, p_warnings: [expect.objectContaining({ code: "BRACKET_PLACEHOLDER" })] });
  expect(mocks.register).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.budget).not.toHaveBeenCalledWith("spend_mcp_render_budget", expect.anything());
});

it("s27 replays the original template version and refuses conflicting request IDs", async () => {
  mocks.profile.mockResolvedValue(senderProfile);
  mocks.saveVersion.mockImplementation(async (args) => {
    mocks.templateReceipt.mockResolvedValue({ data: { template_id: templateId, version: 1, intent_hash: args.p_intent_hash }, error: null });
    mocks.templateVersion.mockResolvedValue({ data: savedVersion, error: null });
    return { data: savedVersion, error: null };
  });
  const args = { request_id: requestId, source: markdownSource };
  const first = (await call("save_template", args)).result;
  expect(first?.structuredContent?.version).toBe(1);
  expect((await call("save_template", args)).result).toEqual(first);
  expect(toolRefusal((await call("save_template", { ...args, source: "Different, invalid source" })).result).code).toBe("request_conflict");
  mocks.templateVersion.mockResolvedValueOnce({ data: null, error: null });
  expect(toolRefusal((await call("save_template", args)).result).code).toBe("template_not_found");
  expect(mocks.templateReceipt).toHaveBeenLastCalledWith({ workspace_id: "workspace", member_id: "member", request_id: requestId });
  expect(mocks.saveVersion).toHaveBeenCalledOnce();
});

it.each([
  ["PT429", "daily_upload_limit", en["b2.dailyUploadLimit"]],
  ["PT409", "template_limit", en["templates.markdownLimit"]],
])("returns %s %s from a refused save", async (sqlCode, code, message) => {
  mocks.profile.mockResolvedValue(senderProfile);
  mocks.saveVersion.mockResolvedValue({ data: null, error: { code: sqlCode, message: code } });
  const { result } = await call("save_template", { request_id: requestId, source: markdownSource });
  expect(toolRefusal(result)).toMatchObject({ code, message });
});

it("s27 refuses parser errors before saving and reports the render issue shape", async () => {
  const { result } = await call("save_template", { request_id: requestId, source: "No frontmatter" });
  expect(result).toBeDefined();
  expect(toolRefusal(result)).toMatchObject({
    code: "template_source_issues", issues: [{ code: "FRONTMATTER_MISSING", severity: "error", line: 1, message: expect.any(String) }],
  });
  expect(mocks.saveVersion).not.toHaveBeenCalled();
});

it("s27 refuses non-author, foreign and PDF updates and handles the version cap", async () => {
  mocks.profile.mockResolvedValue(senderProfile);
  const args = { request_id: requestId, source: markdownSource, template_id: templateId };
  expect((await call("save_template", args)).result).toBeDefined();
  expect(toolRefusal((await call("save_template", args)).result).code).toBe("template_not_markdown");
  seedMarkdownTemplate();
  mocks.templateRow.mockResolvedValueOnce({ data: { ...markdownRow, author_id: "colleague" }, error: null });
  const nonAuthor = toolRefusal((await call("save_template", args)).result);
  expect(nonAuthor.code).toBe("template_not_found");
  expect(toolRefusal((await call("save_template", { ...args, template_id: renderId })).result).code).toBe(nonAuthor.code);
  expect(mocks.saveVersion).not.toHaveBeenCalled();
  mocks.saveVersion.mockResolvedValue({ data: null, error: { code: "PT409", message: "template_version_limit" } });
  expect(toolRefusal((await call("save_template", args)).result)).toMatchObject({
    code: "template_version_limit", message: expect.stringContaining("50"),
  });
});

it("s27 reads the latest or a selected source and refuses PDF or foreign IDs", async () => {
  expect((await call("get_template_source", { template_id: templateId })).result).toBeDefined();
  expect(toolRefusal((await call("get_template_source", { template_id: templateId })).result).code).toBe("template_not_markdown");
  seedMarkdownTemplate();
  for (const version of [undefined, 1]) {
    expect((await call("get_template_source", { template_id: templateId, version })).result.structuredContent).toEqual({
      template_id: templateId, version: version ?? 2, latest_version: 2, name: savedVersion.name, source: markdownSource, updated_at: at,
    });
  }
  expect(toolRefusal((await call("get_template_source", { template_id: renderId })).result).code).toBe("template_not_found");
});

it("s27 lists PDF and Markdown templates and maps variables to sender fields", async () => {
  const { listTemplateInputs, listTemplates } = await vi.importActual<typeof import("@/lib/data/real/templates")>("@/lib/data/real/templates");
  const rect = { page: 1, x: 10, y: 10, width: 120, height: 24 };
  const pdf = { ...markdownRow, id: renderId, name: "PDF", language: "English", format: "pdf", definition: {
    roles: markdownRoles, fields: [{ id: "signature", type: "signature", signerId: "buyer", required: true, rect }],
    values: [{ id: "price", label: "Price", rect }], signInOrder: false,
  } };
  mocks.templatePage.mockResolvedValue({ data: [pdf, { ...markdownRow, name: "Markdown" }], error: null });
  mocks.templates.mockImplementation(listTemplateInputs);
  expect((await call("list_templates")).result.structuredContent.templates).toMatchObject([
    { format: "pdf", sender_fields: [{ field_id: "price", label: "Price" }] },
    { format: "markdown", sender_fields: [{ field_id: "terms", label: "Terms" }] },
  ]);
  const auth = mocks.templates.mock.calls[0][0];
  expect(await listTemplates(auth)).toMatchObject([{ id: renderId, name: "PDF" }, { id: templateId, name: "Markdown" }]);
  expect(mocks.templatePage).toHaveBeenLastCalledWith({ workspace_id: "workspace" }, [0, 499]);
});

it("s27 uses checked rendered fields for a template send and resumes its existing draft", async () => {
  seedMarkdownTemplate();
  const chromium = await seedRenderer();
  const args = { ...inputs, people: renderedInputs.people, values: { terms: "Multiline terms.\n".repeat(20) } };
  mocks.startRendered.mockResolvedValue({ id: agreementId, revision: row.revision });
  mocks.send.mockImplementationOnce(async () => {
    const request = mocks.startRendered.mock.calls[0][5];
    mocks.receipt.mockResolvedValue({ data: {
      agreement_id: agreementId, draft_revision: row.revision, intent_hash: request.intentHash, sent_at: null,
    }, error: null });
    throw new AgreementInputError("Please retry.");
  }).mockResolvedValue({ id: agreementId, sentAt: at });
  expect((await call("send_from_template", args)).result.isError).toBe(true);
  expect(chromium).toHaveBeenCalledOnce();
  expect(mocks.startRendered).toHaveBeenCalledWith(expect.objectContaining({ memberId: "member" }), senderProfile,
    expect.objectContaining({ fields: expect.arrayContaining([expect.objectContaining({ id: "buyer-signature" })]) }),
    args.people, expect.any(Headers), expect.any(Object), expect.objectContaining({ id: templateId, revision: 2 }));
  expect(mocks.upload).toHaveBeenCalledOnce();
  expect(mocks.templateVersion).toHaveBeenCalledExactlyOnceWith({ workspace_id: "workspace", template_id: templateId, version: 2 });
  expect(mocks.start).not.toHaveBeenCalled();
  expect((await call("send_from_template", args)).result.structuredContent).toMatchObject({ agreement_id: agreementId });
  expect(chromium).toHaveBeenCalledOnce();
  expect(mocks.budget.mock.calls.filter(([name]) => name === "spend_mcp_render_budget")).toHaveLength(1);
  expect(mocks.sendWindow).toHaveBeenCalledOnce();
  expect(mocks.startRendered).toHaveBeenCalledOnce();
});

it("keeps Markdown defaults in the saved definition and applies an omitted variable on send", async () => {
  seedMarkdownTemplate();
  const chromium = await seedRenderer();
  const defaultValue = "One revision included";
  const source = markdownSource.replace("multiline: true", `multiline: true, default: ${defaultValue}`);
  const definition = { roles: markdownRoles, variables: [{ ...markdownVariables[0], default: defaultValue }] };
  const saved = { ...savedVersion, definition, source: "\\x" + Buffer.from(source).toString("hex") };
  mocks.profile.mockResolvedValue(senderProfile);
  mocks.saveVersion.mockResolvedValue({ data: saved, error: null });
  expect((await call("save_template", { request_id: requestId, source })).result.structuredContent).toMatchObject(definition);
  expect(mocks.saveVersion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ p_definition: definition }));

  mocks.templateVersion.mockResolvedValue({ data: saved, error: null });
  expect((await call("get_template_source", { template_id: templateId })).result.structuredContent.source).toBe(source);
  mocks.startRendered.mockResolvedValue({ id: agreementId, revision: row.revision });
  mocks.send.mockResolvedValue({ id: agreementId, sentAt: at });
  expect((await call("send_from_template", { ...inputs, people: renderedInputs.people, values: {} })).result.structuredContent)
    .toMatchObject({ agreement_id: agreementId });
  const form = chromium.mock.calls[0][0]?.body as FormData;
  expect(await (form.get("files") as File).text()).toContain(`Agreement terms. <span class="value">${defaultValue}</span>`);
});

it("shares a live template preview across members and binds file reads to its workspace and revision", async () => {
  const chromium = await seedRenderer();
  const author = { kind: "active" as const, workspaceId: "workspace", workspaceTimezone: "UTC", memberId: "member",
    clerkUserId: "user_example", clerkOrgId: "org_example", orgRole: "org:admin" };
  const colleague = { ...author, memberId: "colleague" };
  const template = { id: templateId, revision: 1 };
  const [first, concurrent] = await Promise.all([
    renderTemplatePreview(author, template, { source }), renderTemplatePreview(colleague, template, { source }),
  ]);
  expect(first).toHaveProperty("row");
  if (!("row" in first)) throw new Error("Expected a template preview");
  expect(concurrent).toEqual(first);
  expect(await renderTemplatePreview(colleague, template, { source })).toEqual(first);
  expect(await readTemplatePreview(colleague, template, first.row.id)).toEqual(first.row);
  expect(await readTemplatePreview(colleague, { ...template, revision: 2 }, first.row.id)).toBeNull();
  expect(await readTemplatePreview(colleague, { ...template, id: renderId }, first.row.id)).toBeNull();
  expect(await readTemplatePreview({ ...colleague, workspaceId: "foreign" }, template, first.row.id)).toBeNull();
  expect(chromium).toHaveBeenCalledOnce();
  expect(mocks.storageBudget).toHaveBeenCalledExactlyOnceWith({ p_workspace_id: author.workspaceId });
  expect(mocks.budget).toHaveBeenCalledExactlyOnceWith("spend_mcp_render_budget", expect.anything());
  expect(mocks.uploadBudget).not.toHaveBeenCalled();
});

it.each(["missing", "layout"])("s27 refuses %s values/layout with the report before creating a draft", async (kind) => {
  seedMarkdownTemplate();
  const chromium = await seedRenderer();
  if (kind === "layout") {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    chromium.mockResolvedValueOnce(new Response(new Uint8Array(await pdf.save())));
  }
  const { result } = await call("send_from_template", {
    ...inputs, people: renderedInputs.people, values: kind === "missing" ? {} : { terms: "Example terms" },
  });
  expect(toolRefusal(result)).toMatchObject({ code: "template_render_issues", issues: expect.arrayContaining([
    expect.objectContaining({ code: kind === "missing" ? "MISSING_VALUE" : "FIELD_MISSING", severity: "error" }),
  ]) });
  expect(mocks.startRendered).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("refuses a Markdown template file request without a template preview ID", async () => {
  seedMarkdownTemplate();
  mocks.browserSession.mockResolvedValue({ kind: "active", workspaceId: "workspace", memberId: "member", orgRole: "org:admin" });
  mocks.profile.mockResolvedValue(senderProfile);
  const { GET: file } = await import("@/app/templates/[id]/file/route");
  const context = { params: Promise.resolve({ id: templateId }) };
  expect((await file(new Request(`${origin}/templates/${templateId}/file`), context)).status).toBe(404);
});

it("gives the member a preview link and the agent the sender identity and review instructions", async () => {
  await seedRenderer();
  const member = { name: "Alex Morgan", email: "alex@example.test" };
  mocks.invitationProfile.mockResolvedValue({ member });
  const { result } = await call("render_document", { source: source.replace("Agreement terms.", "Effective [Effective Date].") });
  expect(result.structuredContent).toMatchObject({
    preview_url: expect.stringMatching(new RegExp(`^${origin}/agreements/previews/${result.structuredContent.render_id}\\?preview=[a-f0-9]{64}$`)),
    sender: member,
    warnings: expect.arrayContaining([expect.objectContaining({ code: "BRACKET_PLACEHOLDER", text: "[Effective Date]" })]),
  });
  expect(result.content.some(({ type }: { type: string }) => type === "image")).toBe(true);
  expect(instructions).toContain("preview_url");
  expect(instructions).toContain("Never send bracket placeholders without the user's approval");
  expect(JSON.stringify(listTools())).not.toContain("Show the user the pages");
});

it("opens only the creator's preview and hides its contents after expiry or a committed send", async () => {
  const open = async (preview?: string) => renderToStaticMarkup(await PreviewPage({
    params: Promise.resolve({ id: renderId }), searchParams: Promise.resolve({ preview }),
  }));
  const file = () => previewPdf(request("GET"), { params: Promise.resolve({ id: renderId }) });
  const session = {
    kind: "active", workspaceId: renderedRow.workspace_id, memberId: renderedRow.creator_id, orgRole: "org:admin",
    clerkUserId: "user_creator", clerkOrgId: "org_example", workspaceTimezone: "UTC",
  } as const;
  const proof = new URL(documentPreviewUrl(session, renderId)).searchParams.get("preview")!;
  mocks.profile.mockResolvedValue({ member: {}, organization: { timezone: "UTC" } });
  mocks.render.mockImplementation(async ({ workspace_id, creator_id, id }) => ({
    data: workspace_id === renderedRow.workspace_id && creator_id === renderedRow.creator_id && id === renderId
      ? renderedRow : null, error: null,
  }));
  mocks.browserSession.mockResolvedValue(session);
  expect(await open()).toContain(renderedRow.title);
  expect(mocks.render).toHaveBeenLastCalledWith({ workspace_id: renderedRow.workspace_id, creator_id: renderedRow.creator_id, id: renderId });
  for (const other of [{ ...session, memberId: "another-member" }, { ...session, workspaceId: "another-workspace" }]) {
    mocks.browserSession.mockResolvedValue(other);
    await expect(open(proof)).rejects.toHaveProperty("digest", "NEXT_HTTP_ERROR_FALLBACK;404");
    expect((await file()).status).toBe(404);
  }
  mocks.browserSession.mockResolvedValue({ kind: "unauthenticated" });
  await expect(open(proof)).rejects.toHaveProperty("digest", expect.stringContaining(encodeURIComponent(`?preview=${proof}`)));
  expect((await file()).status).toBe(404);
  mocks.browserSession.mockResolvedValue(session);
  const unavailable = "This preview is no longer available. Ask your agent to render the agreement again.";
  mocks.renderUse.mockResolvedValueOnce({ data: { sent_at: at }, error: null });
  expect(await open()).toContain(unavailable);
  vi.setSystemTime(new Date(renderedRow.expires_at));
  const expired = await open();
  expect(expired).toContain(unavailable);
  expect((await file()).status).toBe(410);
  expect(expired).not.toContain(renderedRow.title);
  mocks.render.mockResolvedValue({ data: null, error: null });
  expect(await open(proof)).toContain(unavailable);
  await expect(open()).rejects.toHaveProperty("digest", "NEXT_HTTP_ERROR_FALLBACK;404");
});

it("shows the label, type, page and requirement for each preview field", async () => {
  mocks.browserSession.mockResolvedValue({
    kind: "active", workspaceId: renderedRow.workspace_id, memberId: renderedRow.creator_id, orgRole: "org:admin",
  });
  mocks.profile.mockResolvedValue({ member: {}, organization: { timezone: "UTC" } });
  mocks.render.mockResolvedValue({ data: {
    ...renderedRow,
    fields: [
      { ...renderedRow.fields[0], label: "Buyer signature" },
      { ...renderedRow.fields[1], type: "text", label: "Reference", required: false },
    ],
  }, error: null });
  const html = renderToStaticMarkup(await PreviewPage({
    params: Promise.resolve({ id: renderId }), searchParams: Promise.resolve({}),
  }));
  expect(html).toContain("Buyer signature · Signature · Page 2 · Required");
  expect(html).toContain("Reference · Text · Page 2 · Optional");
});

function seedPreviewPdf(pdf: Uint8Array<ArrayBuffer>) {
  mocks.browserSession.mockResolvedValue({
    kind: "active", workspaceId: renderedRow.workspace_id, memberId: renderedRow.creator_id, orgRole: "org:admin",
  });
  mocks.render.mockResolvedValue({ data: {
    ...renderedRow, byte_size: pdf.byteLength, pdf_sha256: createHash("sha256").update(pdf).digest("hex"),
  }, error: null });
  mocks.signedUrl.mockResolvedValue({ data: { signedUrl: "https://data.example.test/private-pdf" }, error: null });
  return () => previewPdf(request("GET"), { params: Promise.resolve({ id: renderId }) });
}

it("streams the creator's preview PDF inline with the render's byte size", async () => {
  const pdf = new TextEncoder().encode("%PDF-preview");
  const file = seedPreviewPdf(pdf);
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const storage = new Response(stream.readable, { headers: { "content-length": String(pdf.byteLength) } });
  const buffering = Promise.withResolvers<null>();
  const arrayBuffer = storage.arrayBuffer.bind(storage);
  vi.spyOn(storage, "arrayBuffer").mockImplementation(() => {
    buffering.resolve(null);
    return arrayBuffer();
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(storage));
  const writer = stream.writable.getWriter();
  const responsePromise = file();
  try {
    const response = await Promise.race([responsePromise, buffering.promise]);
    expect(response, "The route should return headers before consuming the Storage body").not.toBeNull();
    if (!response) return;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''Example%20agreement.pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-length")).toBe(String(pdf.byteLength));
    const bytes = response.arrayBuffer();
    await writer.write(pdf);
    await writer.close();
    expect(new Uint8Array(await bytes)).toEqual(pdf);
  } finally {
    await writer.abort().catch(() => undefined);
  }
});

it.each(["active", "expired", "sent"] as const)("handles Storage read failure when the preview is %s", async (state) => {
  const file = seedPreviewPdf(new TextEncoder().encode("%PDF-preview"));
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (state === "expired") vi.setSystemTime(new Date(renderedRow.expires_at));
    if (state === "sent") mocks.renderUse.mockResolvedValue({ data: { sent_at: at }, error: null });
    return new Response(null, { status: 404 });
  }));
  const response = await file();
  expect(response.status).toBe(state === "active" ? 503 : 410);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("rejects a preview object with a different declared length before streaming", async () => {
  const pdf = new TextEncoder().encode("%PDF-preview");
  const file = seedPreviewPdf(pdf);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(pdf, {
    headers: { "content-length": String(pdf.byteLength + 1) },
  })));
  expect((await file()).status).toBe(503);
});

it("fails the stream before the last byte when the preview fingerprint differs", async () => {
  const pdf = new TextEncoder().encode("%PDF-preview");
  const file = seedPreviewPdf(pdf);
  const changed = new TextEncoder().encode("%PDF-altered");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(changed)));
  const response = await file();
  const reader = response.body!.getReader();
  expect((await reader.read()).value).toHaveLength(pdf.byteLength - 1);
  await expect(reader.read()).rejects.toThrow();
});

it.each(["miss", "hit"])("reports sender_profile_unavailable before spending or rendering on a cache %s", async (cache) => {
  const chromium = await seedRenderer();
  if (cache === "hit") {
    expect((await call("render_document", { source })).result.structuredContent.render_id).toBeTruthy();
    chromium.mockClear();
    mocks.budget.mockClear();
    mocks.render.mockClear();
    mocks.invitationProfile.mockClear();
    mocks.uploadBudget.mockClear();
    mocks.signedUrl.mockClear();
  }
  mocks.invitationProfile.mockRejectedValueOnce(new Error("Clerk unavailable"));
  const { result } = await call("render_document", { source });
  expect.soft(result.isError).toBe(true);
  expect.soft(result.structuredContent).toBeUndefined();
  expect.soft(JSON.parse(result.content[0].text)).toMatchObject({ error: { code: "sender_profile_unavailable" } });
  expect.soft(chromium).not.toHaveBeenCalled();
  expect.soft(mocks.uploadBudget).not.toHaveBeenCalled();
  expect.soft(mocks.signedUrl).not.toHaveBeenCalled();
  expect.soft(mocks.render).not.toHaveBeenCalled();
  expect.soft(mocks.budget).not.toHaveBeenCalledWith("spend_mcp_render_budget", expect.anything());
  expect(mocks.invitationProfile).toHaveBeenCalledTimes(1);
});

it("keeps cache authorization refusals as tool errors", async () => {
  mocks.render.mockRejectedValueOnce(createNotFoundAuthzError());
  const { result } = await call("render_document", { source });
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0].text)).toMatchObject({ error: { code: "not_found" } });
});

it.each([
  ["send_from_template", inputs], ["send_document", renderedInputs],
] as const)("%s identifies the two roles using the same normalized email before preparing a send", async (name, args) => {
  const { result } = await call(name, {
    ...args,
    people: { buyer: inputs.people.buyer, records: { name: "Records Person", email: "SIGNER@EXAMPLE.TEST" } },
  });
  expect(JSON.parse(result.content[0].text)).toEqual({ error: {
    code: "duplicate_email",
    message: 'Roles "buyer" and "records" share an email address. Each person on an agreement needs their own address.',
  } });
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.startRendered).not.toHaveBeenCalled();
});

it.each(["render_document", "send_document", "send_from_template"])("%s never exposes the web invalid-draft error", async (name) => {
  mocks.pause.mockRejectedValue(new AgreementInputError(en["b2.invalidDraft"]));
  const { result } = await call(name, allToolArgs[name as keyof typeof allToolArgs]);
  expect(result.isError).toBe(true);
  expect(result.content[0].text).not.toContain(en["b2.invalidDraft"]);
});

it("names the template roles and values to fix through shared draft preparation", async () => {
  const { startTemplateDraft } = await vi.importActual<typeof import("@/lib/data/real/agreements")>("@/lib/data/real/agreements");
  mocks.start.mockImplementation(startTemplateDraft);
  const rect = { page: 1, x: 10, y: 10, width: 120, height: 24 };
  mocks.templateSource.mockResolvedValue({
    revision: 1, name: "Example template",
    definition: {
      roles: [{ id: "buyer", label: "Buyer", kind: "signer" }],
      fields: [{ id: "signature", signerId: "buyer", type: "signature", required: true, rect }],
      values: [{ id: "price", label: "Price", rect: { ...rect, y: 100 } }],
      signInOrder: false,
    },
  });
  for (const [args, code, id] of [
    [{ ...inputs, people: {} }, "template_roles_mismatch", "buyer"],
    [{ ...inputs, values: {} }, "sender_value_required", "price"],
    [{ ...inputs, values: { ...inputs.values, amount: "100" } }, "unknown_sender_field", "amount"],
    [{ ...inputs, values: { price: "100\n200" } }, "invalid_template_input", "values.price"],
  ] as const) {
    const { result } = await call("send_from_template", args);
    expect(JSON.parse(result.content[0].text).error).toMatchObject({ code, message: expect.stringContaining(id) });
  }
  expect(mocks.send).not.toHaveBeenCalled();
});

it("guides the agent to create a template when the first template page is empty", async () => {
  mocks.templates.mockResolvedValue({ templates: [], nextOffset: null });
  const list = await POST(request("POST", rpc("tools/list")));
  const { result: { tools: listed } } = await list.json() as { result: { tools: ReturnType<typeof listTools> } };
  const schema = listed.find(({ name }) => name === "list_templates")?.outputSchema;
  expect(schema).toBeDefined();

  const { response, result } = await call("list_templates");
  expect(response.status).toBe(200);
  expect(result.structuredContent).toEqual({ templates: [], next_offset: null });
  expect(z.fromJSONSchema(schema!).safeParse(result.structuredContent).success).toBe(true);
  expect(result.content).toHaveLength(2);
  const [json, note] = result.content;
  expect(json).toEqual({ type: "text", text: JSON.stringify(result.structuredContent) });
  expect(note).toMatchObject({ type: "text", text: expect.stringContaining("This workspace has no templates yet.") });
  expect(note.text).toContain("To send from a template, ask the user to");
  expect(note.text).toContain(`${origin}/templates/new`);
  expect(note.text).toContain(`[Create and use a template](${origin}/guides/create-and-use-a-template)`);
  expect(note.text).toContain("List templates again after they save it.");
});

it("returns only the JSON text for a non-empty first template page", async () => {
  seedToolResults();
  const { result } = await call("list_templates", { offset: 0 });
  expect(result.structuredContent).toMatchObject({ templates: [{ template_id: templateId }], next_offset: 10 });
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
});

it("returns only the JSON text for an empty later template page", async () => {
  mocks.templates.mockResolvedValue({ templates: [], nextOffset: null });
  const { result } = await call("list_templates", { offset: 10 });
  expect(mocks.templates).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "workspace" }), 10, 10);
  expect(result.structuredContent).toEqual({ templates: [], next_offset: null });
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
});

it("pins the reviewed discovery snapshot and the documented tool hints", async () => {
  const init = await POST(request("POST", rpc("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "review", version: "1" },
  })));
  const { result: { instructions } } = await init.json();
  const list = await POST(request("POST", rpc("tools/list")));
  const { result: { tools: listed } } = await list.json() as { result: { tools: ReturnType<typeof listTools> } };
  expect({ instructions, tools: listed }).toMatchSnapshot();
  const docs = readFileSync("docs/mcp.md", "utf8");
  const rows = [...docs.matchAll(/^\| (\w+) \| `(true|false)`\. [^|]+\| `(true|false)`\. [^|]+\| `(true|false)`\. [^|]+\| `(true|false)`\. [^|]+\|$/gm)];
  expect(rows.map(([, name, readOnly, destructive, openWorld, idempotent]) => ({
    name, readOnlyHint: readOnly === "true", destructiveHint: destructive === "true",
    openWorldHint: openWorld === "true", idempotentHint: idempotent === "true",
  }))).toEqual(listed.map(({ name, annotations: { readOnlyHint, destructiveHint, openWorldHint, idempotentHint } }) => ({
    name, readOnlyHint, destructiveHint, openWorldHint, idempotentHint,
  })));
  for (const entry of listed) {
    expect(entry.securitySchemes).toEqual([{ type: "oauth2", scopes: ["user:org:read"] }]);
    expect(entry._meta.securitySchemes).toEqual(entry.securitySchemes);
  }
});

function leaves(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => leaves(item, path + "[]"));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => leaves(item, path ? path + "." + key : key));
  }
  return [path];
}

it("matches every client-visible reply leaf to the marked privacy passage and exposes no secrets", async () => {
  seedToolResults();
  await seedRenderer();
  const observed = new Map<string, Set<string>>();
  function record(group: string, value: unknown) {
    if (!observed.has(group)) observed.set(group, new Set());
    for (const leaf of leaves(value)) observed.get(group)!.add(leaf);
  }
  function recordToolResult(name: string, reply: Awaited<ReturnType<typeof call>>) {
    const { response, ...body } = reply;
    expect(response.status, name).toBe(200);
    const { structuredContent, ...result } = body.result;
    expect(JSON.parse(result.content[0].text)).toEqual(structuredContent);
    record(name, structuredContent);
    record("tool_envelope", { ...body, result: { ...result, structuredContent: null } });
    expect(JSON.stringify(body).replaceAll(senderProfile.member.email, "sender-email"))
      .not.toMatch(/sb_secret_|sk_(?:live|test)_|eyJ[A-Za-z0-9_-]+\.|@example\.test|internal-(?:member|document)|copy-hidden-signer|defaultPerson|token_hash|download_url/i);
    return structuredContent;
  }
  const credentialWords = /\b(?:password|passcode|secret|api[ _-]?key|token|otp|mfa|credential)\b/i;
  expect(instructions).not.toMatch(credentialWords);
  const listed = listTools();
  expect(listed.map(({ name }) => name).sort()).toEqual(Object.keys(allToolArgs).sort());
  for (const { name, description, inputSchema } of listed) {
    expect(description).not.toMatch(credentialWords);
    expect(JSON.stringify(inputSchema).replace(/_/g, " ")).not.toMatch(credentialWords);
    if (name === "send_document") seedRenderedSend();
    if (name === "save_template") mocks.profile.mockResolvedValue(senderProfile);
    if (name === "get_template_source") seedMarkdownTemplate();
    if (name === "send_from_template") mocks.templateRow.mockResolvedValue({ data: { ...markdownRow, format: "pdf" }, error: null });
    const args = name === "render_document" ? { source: source.replace("Agreement terms.", "Effective [Effective Date].") }
      : allToolArgs[name as keyof typeof allToolArgs];
    const structuredContent = recordToolResult(name, await call(name, args));
    if (name === "render_document") expect(structuredContent.sender).toEqual(senderProfile.member);
    for (const output of structuredContent.agreements ?? [structuredContent]) {
      if ("url" in output) expect(output.url).toBe(origin + "/agreements/" + agreementId);
    }
    if (name === "get_agreement") {
      expect(structuredContent.signers).toEqual([
        { name: "Example Person", status: "opened", opened_at: at, signed_at: null, can_sign_next: true },
        { name: "Example Person", status: "signed", opened_at: null, signed_at: at, can_sign_next: false },
      ]);
    }
  }
  const failedRender = recordToolResult("render_document", await call("render_document", { source: "Missing frontmatter" }));
  expect(failedRender.issues).toEqual([{ code: "FRONTMATTER_MISSING", severity: "error", message: expect.any(String), line: 1 }]);
  recordToolResult("render_document", await call("render_document", {
    source: source.replace("Agreement terms.", "Effective [Effective Date] under {{unknown}}."),
  }));
  mocks.agreement.mockRejectedValue(createNotFoundAuthzError());
  mocks.pause.mockRejectedValue(new AgreementInputError("Sending limit reached.", "daily_recipient_limit"));
  mocks.recent.mockRejectedValue(new Error(hidden));
  mocks.templates.mockRejectedValue(new Error(hidden));
  mocks.templateRow.mockResolvedValue({ data: null, error: null });
  mocks.budget.mockImplementation(async (name) => ({ data: name === "spend_mcp_render_budget" ? 43 : 0, error: null }));
  for (const [name, args] of Object.entries(allToolArgs)) {
    const failingArgs = name === "save_template"
      ? { ...args, source: source.replace("Agreement terms.", "Effective [Effective Date] under {{unknown}}.") }
      : args;
    const { response, ...reply } = await call(name, failingArgs);
    expect(response.status).toBe(200);
    expect(reply.result.isError).toBe(true);
    expect(reply.result).not.toHaveProperty("structuredContent");
    const error = JSON.parse(reply.result.content[0].text);
    expect(error.error.message).toEqual(expect.any(String));
    expect(JSON.stringify(error)).not.toContain(hidden);
    record("tool_error", error);
    record("tool_envelope", reply);
  }
  const { response: invalidResponse, ...invalidReply } = await call("get_agreement", { agreement_id: hidden });
  expect(invalidResponse.status).toBe(200);
  expect(invalidReply.error.code).toBe(-32602);
  expect(JSON.stringify(invalidReply)).not.toContain(hidden);
  record("rpc_error", invalidReply);
  const unauthenticated = await POST(request("POST", rpc("tools/call"), null));
  expect(unauthenticated.status).toBe(401);
  record("http_error", await unauthenticated.json());
  mocks.budget.mockResolvedValueOnce({ data: 10, error: null });
  const limited = await POST(request("POST", rpc("tools/call")));
  expect(limited.status).toBe(429);
  record("http_error", await limited.json());

  const html = renderToStaticMarkup(<PrivacyPage />);
  const passage = html.match(/<section id="agent-connections"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
  const disclosures = [...passage.matchAll(/<li data-agent-reply="([^"]+)">(.*?)<\/li>/g)].map(([, group, item]) => {
    const fields = item.match(/<span>(.*?)<\/span>/)?.[1] ?? item.replace(/^<code>[^<]+<\/code>\s*/, "");
    return [group, fields.split(", ").sort()];
  });
  expect(Object.fromEntries(disclosures)).toEqual(Object.fromEntries(
    [...observed].map(([group, fields]) => [group, [...fields].sort()]),
  ));
});

it("scopes retries by member and workspace, returns the committed result, and refuses a changed intent", async () => {
  const committed = { agreement_id: agreementId, draft_revision: 0, sent_at: at, intent_hash: "" };
  mocks.start.mockImplementationOnce(async (_auth, _profile, _template, _input, _headers, request) => {
    committed.intent_hash = request.intentHash;
    mocks.receipt.mockResolvedValue({ data: committed, error: null });
    throw new SendRequestExistsError();
  });
  const first = (await call("send_from_template", inputs)).result;
  expect(first.structuredContent).toEqual({ agreement_id: agreementId, url: origin + "/agreements/" + agreementId, sent_at: at });
  expect((await call("send_from_template", inputs)).result).toEqual(first);
  const changed = (await call("send_from_template", { ...inputs, message: "Another send" })).result;
  expect(changed.isError).toBe(true);
  expect(JSON.parse(changed.content[0].text)).toMatchObject({ error: { code: "request_conflict" } });
  expect(mocks.receipt).toHaveBeenLastCalledWith({ workspace_id: "workspace", member_id: "member", request_id: requestId });
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.send).not.toHaveBeenCalled();
});

it("refuses a foreign agreement through the app's normal lookup and visibility guard", async () => {
  const { readAgreementProgress } = await vi.importActual<typeof import("@/lib/data/real/agreements")>("@/lib/data/real/agreements");
  mocks.agreement.mockImplementation(readAgreementProgress);
  mocks.agreementRow.mockResolvedValueOnce({ data: { id: agreementId, workspace_id: "another-workspace" }, error: null })
    .mockResolvedValueOnce({ data: null, error: null });
  const foreign = (await call("get_agreement", { agreement_id: agreementId })).result;
  const missing = (await call("get_agreement", { agreement_id: agreementId })).result;
  expect(foreign).toEqual(missing);
  expect(foreign).not.toHaveProperty("structuredContent");
  expect(JSON.parse(foreign.content[0].text)).toMatchObject({ error: { code: "not_found" } });
  expect(mocks.agreementRow.mock.calls).toEqual([[{ id: agreementId }], [{ id: agreementId }]]);
});

it("returns app refusals in tool results, keeps retry headers, and never logs caller content", async () => {
  mocks.agreement.mockRejectedValue(createNotFoundAuthzError());
  await call("get_agreement", { agreement_id: agreementId });
  mocks.pause.mockRejectedValue(new AgreementInputError("Sending limit reached.", "daily_recipient_limit"));
  const limited = await call("send_from_template", inputs);
  expect(limited.response.status).toBe(200);
  expect(Number(limited.response.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(JSON.parse(limited.result.content[0].text)).toMatchObject({ error: { code: "daily_recipient_limit", retry_after: expect.any(Number) } });
  await Promise.all(mocks.after.map((work) => work()));
  expect(mocks.log.mock.calls.map(([log]) => log.outcome)).toEqual(["not_found", "daily_recipient_limit"]);
  expect(console.info).not.toHaveBeenCalled();
  expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/signer@example|private|user_example|workspace|https:/);
});

it("reuses a cached render without downloading it when preview_pages is empty", async () => {
  await seedRenderer();
  const render = () => call("render_document", { source, preview_pages: [] });
  const first = (await render()).result;
  expect(first.structuredContent.render_id).toBeDefined();
  expect(first.content).toHaveLength(1);
  expect((await render()).result).toEqual(first);
  expect(mocks.signedUrl).not.toHaveBeenCalled();
});

it("returns the checked signing PDF report and PNGs and reuses the same render for selected pages", async () => {
  const chromium = await seedRenderer();
  const { result } = await call("render_document", { source });
  const report = result.structuredContent;
  expect(report).toEqual({
    render_id: expect.any(String), expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    preview_url: expect.stringContaining(`${origin}/agreements/previews/`), sender: senderProfile.member,
    title: renderedRow.title, page_count: 2, roles: renderedRow.roles,
    fields: [
      { id: "buyer-signature", type: "signature", role: "buyer", label: "Signature", required: true, page: 2 },
      { id: "buyer-acknowledgment", type: "signature", role: "buyer", label: "Signature", required: true, page: 2 },
    ],
    warnings: [{ code: "UNUSED_VARIABLE", line: 8, message: expect.any(String), severity: "warning" }],
  });
  expect(result.content[0]).toEqual({ type: "text", text: JSON.stringify(report) });
  expect(result.content.slice(1)).toEqual([
    { type: "image", data: expect.any(String), mimeType: "image/png" },
    { type: "image", data: expect.any(String), mimeType: "image/png" },
  ]);
  for (const { data } of result.content.slice(1)) {
    expect(Buffer.from(data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  }
  const [path, bytes, upload] = mocks.upload.mock.calls[0];
  expect(path).toBe(`workspace/${report.render_id}/incoming.pdf`);
  expect(upload).toEqual({ contentType: "application/pdf", upsert: false });
  expect((await PDFDocument.load(bytes)).getPages().every(({ node }) => !node.Annots())).toBe(true);
  expect(mocks.register).toHaveBeenCalledExactlyOnceWith({
    p_lifetime_seconds: 1800,
    p_render: expect.objectContaining({
      fields: renderedRow.fields, roles: renderedRow.roles, creator_id: "member", workspace_id: "workspace",
      paper: "a4", sign_in_order: true, byte_size: bytes.length,
      source_sha256: createHash("sha256").update(source).digest("hex"),
      pdf_sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
  });
  const selected = (await call("render_document", { source, preview_pages: [2, 1] })).result;
  expect(selected.structuredContent).toEqual(report);
  expect(selected.content.slice(1)).toEqual([result.content[2], result.content[1]]);
  expect(chromium).toHaveBeenCalledTimes(1);
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.uploadBudget.mock.calls.map(([args]) => args.p_upload_id)).toEqual([null, report.render_id]);
  const [checked, admitted] = mocks.uploadBudget.mock.invocationCallOrder;
  expect(checked).toBeLessThan(chromium.mock.invocationCallOrder[0]);
  expect(admitted).toBeGreaterThan(chromium.mock.invocationCallOrder[0]);
});

it("returns source, value and PDF issues as normal tool results without keeping a render", async () => {
  const chromium = await seedRenderer(false);
  const schema = z.fromJSONSchema(listTools().find(({ name }) => name === "render_document")!.outputSchema);
  const cases = [
    [{ source: "x".repeat(102_400) }, "FRONTMATTER_MISSING"],
    [{ source: "é".repeat(51_201) }, "LIMIT_EXCEEDED"],
    [{ source, values: { unused: "Invalid\ttext" } }, "INVALID_VALUE"],
    [{ source }, "FIELD_MISSING"],
  ] as const;
  for (const [args, code] of cases) {
    const { result } = await call("render_document", args);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ issues: expect.arrayContaining([expect.objectContaining({ code, message: expect.any(String) })]) });
    expect(schema.safeParse(result.structuredContent).success).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
  }
  expect(chromium).toHaveBeenCalledTimes(1);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.register).not.toHaveBeenCalled();
});

it("reuses only the creator's unsent render and creates a fresh link after Send", async () => {
  const chromium = await seedRenderer();
  const original = (await call("render_document", { source })).result.structuredContent;
  mocks.workspaceMember.mockResolvedValueOnce({ data: { id: "another-member" }, error: null });
  const colleague = (await call("render_document", { source })).result.structuredContent;
  expect(colleague.render_id).not.toBe(original.render_id);
  expect((await call("render_document", { source })).result.structuredContent).toEqual(original);
  mocks.renderUse.mockImplementation(async ({ intent_hash_like }) => ({
    data: intent_hash_like === `document:${original.render_id}:%` ? { sent_at: new Date().toISOString() } : null,
    error: null,
  }));
  const send = await call("send_document", { ...renderedInputs, render_id: original.render_id });
  expect(JSON.parse(send.result.content[0].text).error).toMatchObject({ code: "render_already_sent" });
  const refreshed = (await call("render_document", { source })).result.structuredContent;
  expect(refreshed.render_id).not.toBe(original.render_id);
  expect((await call("render_document", { source })).result.structuredContent).toEqual(refreshed);
  expect(chromium).toHaveBeenCalledTimes(3);
});

it("checks requested preview pages before storing and rejects invalid tool arguments", async () => {
  await seedRenderer();
  const { result } = await call("render_document", { source, preview_pages: [3] });
  expect(result.structuredContent).toMatchObject({ issues: [{ code: "UNUSED_VARIABLE" }, { code: "PREVIEW_PAGE_OUT_OF_RANGE" }] });
  expect(mocks.upload).not.toHaveBeenCalled();
  for (const [name, args] of [
    ["render_document", { source, preview_pages: [1, 2, 3, 4] }],
    ["render_document", { source, preview_pages: [0] }],
    ["send_document", { ...renderedInputs, deadline_days: 366 }],
    ["send_document", { ...renderedInputs, values: {} }],
  ] as const) {
    expect((await call(name, args)).error.code).toBe(-32602);
  }
});

it("refuses a render over the workspace limit before contacting Gotenberg", async () => {
  const chromium = await seedRenderer();
  mocks.budget.mockImplementation(async (name) => ({ data: name === "spend_mcp_render_budget" ? 43 : 0, error: null }));
  const limited = await call("render_document", { source });
  expect(limited.response.headers.get("retry-after")).toBe("43");
  expect(limited.result).toMatchObject({ isError: true });
  expect(JSON.parse(limited.result.content[0].text)).toEqual({
    error: { code: "mcp_render_limit", message: expect.stringContaining("43 seconds"), retry_after: 43 },
  });
  expect(mocks.budget).toHaveBeenLastCalledWith("spend_mcp_render_budget", {
    p_workspace_id: "workspace", p_bucket_key: opaqueKey("workspace", "workspace"), p_limit: 30,
  });
  expect(chromium).not.toHaveBeenCalled();
});

function renderFor(workspaceId: string) {
  return renderDocument({
    kind: "active", clerkUserId: "user_example", clerkOrgId: workspaceId,
    orgRole: "org:member", workspaceId, workspaceTimezone: "UTC", memberId: "member",
  }, { source });
}

it("refuses a second workspace render immediately, even while the first is checking the database", async () => {
  await seedRenderer();
  const release = Promise.withResolvers<void>();
  mocks.pause.mockImplementation(() => release.promise);
  const first = renderFor("workspace");
  const observe = vi.fn();
  const second = renderFor("workspace").then(observe);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(observe).toHaveBeenCalledWith({ issues: [expect.objectContaining({ code: "RENDER_BUSY" })] });
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    expect(mocks.budget).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await Promise.all([first, second]);
  }
  expect(await renderFor("workspace")).toHaveProperty("render_id");
});

it("leaves the third preparation slot for an upload and briefly waits for a render place", async () => {
  const chromium = await seedRenderer();
  const twoRendering = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const convert = chromium.getMockImplementation()!;
  chromium.mockImplementation(async () => {
    if (chromium.mock.calls.length === 2) twoRendering.resolve();
    await release.promise;
    return convert();
  });
  const checkedThird = Promise.withResolvers<void>();
  mocks.uploadBudget.mockImplementation(async ({ p_workspace_id, p_upload_id }) => {
    if (p_workspace_id === "workspace-c" && p_upload_id === null) checkedThird.resolve();
    return { error: null };
  });
  const active = [renderFor("workspace-a"), renderFor("workspace-b")];
  let third: ReturnType<typeof renderFor> | undefined;
  let upload: Promise<void> | undefined;
  const finishedThird = vi.fn();
  try {
    await twoRendering.promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    third = renderFor("workspace-c").then((result) => {
      finishedThird();
      return result;
    });
    await checkedThird.promise;
    const prepareUpload = vi.fn(async () => {});
    upload = withPreparationSlot(prepareUpload, "upload");
    await vi.advanceTimersByTimeAsync(999);
    expect(prepareUpload).toHaveBeenCalledTimes(1);
    expect(chromium).toHaveBeenCalledTimes(2);
    expect(finishedThird).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await third).toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ code: "RENDER_BUSY" })]) });
    expect(chromium).toHaveBeenCalledTimes(2);
  } finally {
    release.resolve();
    await Promise.all([...active, third, upload]);
  }
  for (const result of await Promise.all(active)) expect(result).toHaveProperty("render_id");
});

it("releases the render preparation slot before storing the PDF", async () => {
  await seedRenderer();
  const storing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  mocks.upload.mockImplementation(async () => {
    storing.resolve();
    await release.promise;
    return { error: null };
  });
  const render = renderFor("workspace");
  const prepareUpload = vi.fn(() => release.promise);
  let uploads: Promise<void>[] = [];
  try {
    await storing.promise;
    uploads = Array.from({ length: 3 }, (_, i) => withPreparationSlot(prepareUpload, `upload-${i}`));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(prepareUpload).toHaveBeenCalledTimes(3);
  } finally {
    release.resolve();
    await Promise.all([render, ...uploads]);
  }
  expect(await render).toHaveProperty("render_id");
});

it("refuses a paused workspace before checking its render budget, cache or Chromium", async () => {
  const chromium = await seedRenderer();
  mocks.pause.mockRejectedValue(new AgreementInputError("Sending paused.", "workspace_sending_paused"));
  const { result } = await call("render_document", { source });
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0].text).error.code).toBe("workspace_sending_paused");
  expect(mocks.budget.mock.calls.some(([name]) => name === "spend_mcp_render_budget")).toBe(false);
  expect(mocks.render).not.toHaveBeenCalled();
  expect(chromium).not.toHaveBeenCalled();
});

it.each(["daily_upload_limit", "document_storage_limit"])(
  "checks the %s before invoking Chromium on a cache miss",
  async (code) => {
    const chromium = await seedRenderer();
    mocks.uploadBudget.mockResolvedValueOnce({ error: { code: "PT429", message: code } });
    const { result } = await call("render_document", { source });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).error).toMatchObject({
      code, message: expect.stringContaining(code === "daily_upload_limit" ? "daily upload limit" : "storage limit"),
    });
    expect(mocks.uploadBudget).toHaveBeenCalledExactlyOnceWith({
      p_workspace_id: "workspace", p_upload_id: null, p_conversion_slot: 0,
    });
    expect(chromium).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  },
);

it("rejects expanded documents before querying the cache or invoking Chromium", async () => {
  const chromium = await seedRenderer();
  const textSource = source.replace("label: Unused variable, required: false", "label: Text, multiline: true")
    + "\n" + "{{unused}} ".repeat(11);
  const { result } = await call("render_document", { source: textSource, values: { unused: "Text\n".repeat(500) } });
  expect(result.structuredContent).toMatchObject({ issues: [{ code: "EXPANDED_LINE_BREAK_LIMIT" }] });
  expect(mocks.render).not.toHaveBeenCalled();
  expect(chromium).not.toHaveBeenCalled();
});

it("bounds render issues in both copies of the report", async () => {
  const values = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`extra${index}`, "text"]));
  const { result } = await call("render_document", { source, values });
  const report = result.structuredContent;
  expect(report.issues).toHaveLength(20);
  expect(report.issues[0]).toMatchObject({ code: "UNUSED_VARIABLE" });
  expect(report.issues[1]).toMatchObject({ code: "UNDECLARED_VARIABLE", message: expect.stringContaining("extra0") });
  expect(report.issues[18]).toMatchObject({ code: "UNDECLARED_VARIABLE", message: expect.stringContaining("extra17") });
  expect(report.issues[19]).toMatchObject({ code: "ISSUES_TRUNCATED", message: expect.stringContaining("12 more") });
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify(report) }]);
});

it("bounds render value keys, entries and raw string lengths at schema validation", async () => {
  const entries = Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`extra${index}`, "text"]));
  for (const values of [entries, { ["a".repeat(33)]: "text" }, { unused: "a".repeat(8001) }, { unused: { text: "value" } }]) {
    expect((await call("render_document", { source, values })).error).toMatchObject({ code: -32602 });
  }
  const schema = listTools().find(({ name }) => name === "render_document")!.inputSchema;
  expect(schema).toMatchObject({
    properties: { values: { maxProperties: 50, propertyNames: { maxLength: 32 }, additionalProperties: { maxLength: 8000 } } },
  });
});

it("bounds template value entries and both send tools' people entries", async () => {
  const people = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`role${index}`, inputs.people.buyer]));
  const values = Object.fromEntries(Array.from({ length: 1001 }, (_, index) => [`field${index}`, "text"]));
  expect((await call("send_from_template", { ...inputs, values })).error).toMatchObject({ code: -32602 });
  expect((await call("send_from_template", { ...inputs, values: { price: "a".repeat(8001) } })).error).toMatchObject({ code: -32602 });
  expect((await call("send_from_template", { ...inputs, values: { ["a".repeat(129)]: "text" } })).error).toMatchObject({ code: -32602 });
  for (const [name, args] of [["send_from_template", inputs], ["send_document", renderedInputs]] as const) {
    expect((await call(name, { ...args, people })).error).toMatchObject({ code: -32602 });
    expect((await call(name, { ...args, people: { ["a".repeat(129)]: inputs.people.buyer } })).error).toMatchObject({ code: -32602 });
    expect(listTools().find((tool) => tool.name === name)!.inputSchema).toMatchObject({
      properties: { people: { maxProperties: 100 } },
    });
  }
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.startRendered).not.toHaveBeenCalled();
});

it("passes the exact workspace render to the shared draft and Send functions and replays its committed receipt after expiry", async () => {
  seedRenderedSend();
  mocks.send.mockImplementationOnce(async () => {
    const request = mocks.startRendered.mock.calls[0][5];
    mocks.receipt.mockResolvedValue({ data: {
      agreement_id: agreementId, draft_revision: row.revision, intent_hash: request.intentHash, sent_at: at,
    }, error: null });
    return { id: agreementId, sentAt: at };
  });
  const input = { ...renderedInputs, deadline_days: 365, message: "Please sign in 3.5 days." };
  const first = (await call("send_document", input)).result;
  expect(first.structuredContent).toEqual({ agreement_id: agreementId, url: origin + "/agreements/" + agreementId, sent_at: at, render_id: renderId });
  expect(mocks.render).toHaveBeenCalledExactlyOnceWith({
    workspace_id: "workspace", id: renderId, expires_at_after: new Date().toISOString(),
  });
  expect(mocks.startRendered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ memberId: "member" }),
    senderProfile, renderedRow, input.people, expect.any(Headers), {
      id: requestId, intentHash: expect.stringMatching(new RegExp(`^document:${renderId}:[a-f0-9]{64}$`)), message: input.message,
    });
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: "workspace" }), senderProfile,
    agreementId, row.revision, expect.any(Headers), { deadlineDays: 365, reminderDays: 3 }, requestId);
  vi.setSystemTime(new Date(renderedRow.expires_at));
  expect((await call("send_document", input)).result).toEqual(first);
  const changed = (await call("send_document", { ...input, deadline_days: 1 })).result;
  expect(JSON.parse(changed.content[0].text).error.code).toBe("request_conflict");
  expect(mocks.render).toHaveBeenCalledTimes(1);
  expect(mocks.send).toHaveBeenCalledTimes(1);
});

it("sends a saved draft using its request ID after the original render expires", async () => {
  seedRenderedSend();
  mocks.send.mockImplementationOnce(async () => {
    const { intentHash } = mocks.startRendered.mock.calls[0][5];
    mocks.receipt.mockResolvedValue({ data: {
      agreement_id: agreementId, draft_revision: row.revision, intent_hash: intentHash, sent_at: null,
    }, error: null });
    throw new AgreementInputError("Please retry.");
  });
  expect((await call("send_document", renderedInputs)).result.isError).toBe(true);
  vi.setSystemTime(new Date(renderedRow.expires_at));
  const retry = await call("send_document", renderedInputs);
  expect(retry.result.structuredContent).toMatchObject({ agreement_id: agreementId });
  expect(mocks.render).toHaveBeenCalledOnce();
  expect(mocks.startRendered).toHaveBeenCalledOnce();
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(mocks.sendWindow).toHaveBeenCalledOnce();
});

it("refuses unknown, foreign and expired renders with the same actionable message", async () => {
  seedRenderedSend();
  const unknown = (await call("send_document", { ...renderedInputs, render_id: templateId })).result;
  mocks.workspace.mockResolvedValueOnce({ data: { id: "foreign-workspace", timezone: "UTC" }, error: null });
  const foreign = (await call("send_document", renderedInputs)).result;
  expect(mocks.render).toHaveBeenLastCalledWith(expect.objectContaining({ workspace_id: "foreign-workspace", id: renderId }));
  vi.setSystemTime(new Date(renderedRow.expires_at));
  const expired = (await call("send_document", renderedInputs)).result;
  expect(foreign).toEqual(unknown);
  expect(expired).toEqual(unknown);
  expect(unknown.isError).toBe(true);
  expect(JSON.parse(unknown.content[0].text)).toMatchObject({
    error: { code: "render_not_found", message: expect.stringContaining("Call render_document again.") },
  });
  expect(mocks.startRendered).not.toHaveBeenCalled();
});

it("refuses missing, extra and substituted role IDs before creating a draft", async () => {
  seedRenderedSend();
  const { buyer, records } = renderedInputs.people;
  const typo = { ...records, email: "typo@example.test" };
  for (const people of [{ buyer }, { buyer, records, typo }, { buyer, typo }]) {
    const { result } = await call("send_document", { ...renderedInputs, people });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).error).toMatchObject({
      code: "render_roles_mismatch", message: expect.stringMatching(/"records"|"typo"/),
    });
  }
  expect(mocks.startRendered).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it.each([
  ["send_from_template", inputs], ["send_document", renderedInputs],
] as const)("%s refuses usual web links and accepts ordinary prose", async (name, args) => {
  seedToolResults();
  seedRenderedSend();
  for (const message of ["See https://example.com.", "Visit HTTP://example.com/x", "Use www.example.com",
    "See [the terms](example.com/terms).", "Open example.co.uk:8080/path",
    "Open 192.0.2.1:8080/terms", "Open example.xn--p1ai/terms"]) {
    const { result } = await call(name, { ...args, message });
    expect(JSON.parse(result.content[0].text)).toEqual({
      error: { code: "message_has_link", message: "Remove web links from message and try again." },
    });
  }
  expect(mocks.send).not.toHaveBeenCalled();
  const { result } = await call(name, { ...args, message: "Please allow, e.g., 3.5 days for Acme Sp. z o.o." });
  expect(result.structuredContent).toMatchObject({ agreement_id: agreementId });
});

it("bounds the length of individual render diagnostics", async () => {
  const frontmatter = source.replace("signing_order:", `${"a".repeat(600)}: true\nsigning_order:`);
  const { result } = await call("render_document", { source: frontmatter });
  const [issue] = result.structuredContent.issues;
  expect(issue).toMatchObject({ code: "UNKNOWN_KEY" });
  expect(issue.message).toHaveLength(512);
  expect(issue.message.endsWith("…")).toBe(true);
});

it.each([
  ["send_from_template", inputs], ["send_document", renderedInputs],
] as const)("%s refuses linked names and recognizes IPv4 and Punycode links in names and messages", async (name, args) => {
  seedToolResults();
  seedRenderedSend();
  for (const link of ["https://example.com", "example.com/terms", "http://192.0.2.1/terms", "192.0.2.1:8080/terms",
    "https://example.xn--p1ai/terms", "example.xn--p1ai/terms"]) {
    const people = { ...args.people, buyer: { ...args.people.buyer, name: `Buyer ${link}` } };
    const refusedName = await call(name, { ...args, people });
    const refusedMessage = await call(name, { ...args, message: `See ${link}` });
    expect(JSON.parse(refusedName.result.content[0].text).error.code).toBe("name_has_link");
    expect(JSON.parse(refusedMessage.result.content[0].text).error.code).toBe("message_has_link");
  }
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.startRendered).not.toHaveBeenCalled();
  const people = { ...args.people, buyer: { ...args.people.buyer, name: "Acme.com" } };
  expect((await call(name, { ...args, people, message: "Acme.com requests a signature." })).result.structuredContent)
    .toMatchObject({ agreement_id: agreementId });
});

it.each([
  ["send_from_template", inputs], ["send_document", renderedInputs],
] as const)("%s applies the workspace send window before creating or copying a draft", async (name, args) => {
  seedToolResults();
  seedRenderedSend();
  mocks.sendWindow.mockResolvedValue({ data: { sent_at: new Date(Date.now() - 553_000).toISOString() }, error: null });
  const limited = await call(name, args);
  expect(limited.response.headers.get("retry-after")).toBe("47");
  expect(JSON.parse(limited.result.content[0].text)).toEqual({
    error: { code: "mcp_send_limit", message: "This workspace reached the MCP send limit. Try again after the retry interval.", retry_after: 47 },
  });
  expect(mocks.sendWindow).toHaveBeenCalledExactlyOnceWith({
    workspace_id: "workspace", sent_at_after: new Date(Date.now() - 600_000).toISOString(),
  }, [4, 4]);
  expect(mocks.render).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.startRendered).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it.each([
  ["send_from_template", inputs], ["send_document", renderedInputs],
] as const)("%s surfaces the shared send burst refusal and its retry time", async (name, args) => {
  seedToolResults();
  seedRenderedSend();
  mocks.send.mockImplementation(async () => checkDb({
    code: "PT429", message: "mcp_send_limit",
    details: JSON.stringify({ reset_at: new Date(Date.now() + 47_000).toISOString() }),
  }));
  const limited = await call(name, args);
  expect(limited.response.headers.get("retry-after")).toBe("47");
  expect(limited.result.isError).toBe(true);
  expect(JSON.parse(limited.result.content[0].text)).toMatchObject({
    error: { code: "mcp_send_limit", retry_after: 47 },
  });
});

it("keeps the public MCP log retention disclosure tied to the scheduled database cleanup", () => {
  const migration = readFileSync("supabase/migrations/20261208000800_mcp.sql", "utf8");
  const days = /delete from public\.mcp_call_log where at < now\(\) - interval '(\d+) days'/.exec(migration)?.[1];
  expect(days).toBeDefined();
  expect(en["privacy.keepMcp"]).toContain("for " + days + " days");
  expect(readFileSync("src/app/api/internal/agreement-schedule/route.ts", "utf8")).toContain('rpc("prune_mcp_records")');
});
