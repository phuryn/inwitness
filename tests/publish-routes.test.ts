// @vitest-environment node
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { POST as drain } from "@/app/api/internal/drain-email/route";
import { POST as upload } from "@/app/api/documents/route";
import { GET as ready } from "@/app/ready/route";
import { drainDueSigningEmail } from "@/lib/email/signing-outbox";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { config } from "@/proxy";
import { makeSealTestIdentity } from "./fixtures/seal-test-ca.mjs";

vi.mock("@/lib/email/signing-outbox", () => ({ drainDueSigningEmail: vi.fn() }));
vi.mock("@/lib/data/real/request", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/request")>(),
  requireCurrentWorkspace: vi.fn(async () => ({ workspaceId: "workspace", memberId: "sender" })),
}));

const deployed = "https://dev.example.test";
const secret = "a".repeat(32);
const authorization = `Bearer ${secret}`;
const now = new Date("2026-12-03T12:30:00Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
const request = vi.fn<typeof fetch>();
let seal: Awaited<ReturnType<typeof makeSealTestIdentity>>;

beforeAll(async () => { seal = await makeSealTestIdentity({ now: now.getTime() }); });

async function health() {
  // Each scenario represents a fresh process with its own configured probes.
  vi.resetModules();
  // Next's console patch needs the server runtime; the failure log itself is pinned in security-public-cache.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return (await import("@/app/health/route")).GET();
}

function drainRequest(header?: string) {
  return new Request("http://web.railway.internal:8080/api/internal/drain-email", {
    method: "POST",
    headers: header ? { authorization: header } : {},
  });
}

beforeEach(() => {
  const env = {
    ...seal.env,
    APP_BASE_URL: deployed,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
    CLERK_SECRET_KEY: "sk_test_example",
    SUPABASE_URL: "https://health.example.test",
    SUPABASE_SECRET_KEY: "example-placeholder",
    NEXT_PUBLIC_CLERK_SIGN_IN_URL: "/sign-in",
    NEXT_PUBLIC_CLERK_SIGN_UP_URL: "/sign-up",
    CRON_SECRET: secret,
    DEV_PREVIEW_ORIGIN: undefined,
    POSTMARK_SERVER_TOKEN: "test-placeholder",
    POSTMARK_FROM_EMAIL: "sender@example.test",
    GOTENBERG_URL: undefined,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", request);
  vi.spyOn(Date, "now").mockReturnValue(now.getTime());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  request.mockReset();
});

it.each([
  { label: "missing header", configured: secret, header: undefined },
  { label: "wrong value of equal length", configured: secret, header: `Bearer ${"b".repeat(32)}` },
  { label: "wrong value of different length", configured: secret, header: "Bearer short" },
  { label: "wrong scheme", configured: secret, header: `Basic ${secret}` },
  { label: "unset secret", configured: undefined, header: authorization },
])("refuses to drain for $label", async ({ configured, header }) => {
  vi.stubEnv("CRON_SECRET", configured);
  const response = await drain(drainRequest(header));
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
  expect(drainDueSigningEmail).not.toHaveBeenCalled();
});

it("accepts a valid bearer over Railway private HTTP and returns only an uncached count", async () => {
  vi.mocked(drainDueSigningEmail).mockResolvedValueOnce(3);
  const response = await drain(drainRequest(authorization));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toStrictEqual({ count: 3 });
  expect(drainDueSigningEmail).toHaveBeenCalledTimes(1);
});

it("keeps the machine routes out of Clerk and preserves neighboring proxy routes", () => {
  for (const [url, expected] of [
    ["/health", false], ["/health/", false], ["/health?probe=1", false],
    ["/ready", false], ["/ready/", false], ["/ready?probe=1", false], ["/ready-extra", true],
    ["/api/internal/drain-email", false], ["/api/internal/drain-email/", false],
    ["/api/internal/drain-email?probe=1", false], ["/health-extra", true],
    ["/api/internal/drain-email-extra", true], ["/agreements", true], ["/api/documents", true],
  ] as const) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url }), url).toBe(expected);
  }
});

type Probe = {
  pending?: number; expired?: number; heldCompletion?: number; paused?: boolean;
  databaseFails?: boolean; emailFails?: boolean; heldCompletionFails?: boolean;
};

it("answers readiness without checking an unavailable database or overdue queue", async () => {
  mockDatabase({ databaseFails: true, pending: 901 });
  const response = ready();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toStrictEqual({ ok: true });
  expect(request).not.toHaveBeenCalled();
});

function mockDatabase({ pending, expired, heldCompletion, paused, databaseFails, emailFails, heldCompletionFails }: Probe = {}, dependencies?: {
  storage?: "unavailable" | "public" | "hung";
  conversion?: "unavailable" | "hung";
  database?: "hung" | "missing";
}) {
  request.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const query = url.searchParams;
    expect(init?.cache).toBe("no-store");
    const hung = () => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("private upstream diagnostic")), { once: true });
    });
    if (url.origin === "https://converter.example.test") {
      expect(url.pathname).toBe("/private/health");
      expect(init?.method).toBe("HEAD");
      expect(init?.redirect).toBe("error");
      return dependencies?.conversion === "hung" ? hung()
        : new Response(null, { status: dependencies?.conversion === "unavailable" ? 503 : 200 });
    }
    expect(url.origin).toBe("https://health.example.test");
    if (url.pathname === "/storage/v1/bucket/agreement-documents") {
      if (dependencies?.storage === "hung") return hung();
      if (dependencies?.storage === "unavailable") {
        return Response.json({ message: "private upstream diagnostic", key: "fake sensitive data" }, { status: 403 });
      }
      return Response.json({ public: dependencies?.storage === "public", id: "private bucket identifier" });
    }
    expect(query.get("limit")).toBe("1");
    if (url.pathname === "/rest/v1/workspaces") {
      expect(init?.method).toBe("HEAD");
      if (dependencies?.database === "hung") return hung();
      // An absent endpoint answers a HEAD with an empty 404.
      if (dependencies?.database === "missing") return new Response(null, { status: 404 });
      return new Response(null, { status: databaseFails ? 403 : 200 });
    }
    if (url.pathname === "/rest/v1/email_outbox") {
      expect(query.get("kind")).toBe("eq.completion");
      expect(query.get("status")).toBe("eq.pending");
      expect(query.get("next_at")).toBe(`lte.${now.toISOString()}`);
      expect(query.get("order")).toBe("next_at.asc");
      expect(query.get("agreements.certificate_required")).toBe("eq.true");
      expect(query.get("agreements.certificate_sha256")).toBe("is.null");
      expect(query.get("paused.workspace_members.workspaces.workspace_agreement_limits.pause_reason")).toBe("not.is.null");
      expect(query.get("or")).toBe("(copy_recipient_id.is.null,paused.is.null)");
      if (heldCompletionFails) return Response.json({ message: "private diagnostic" }, { status: 403 });
      return Response.json(heldCompletion === undefined ? [] : [{ next_at: ago(heldCompletion) }]);
    }
    expect(url.pathname).toBe("/rest/v1/deliverable_email_outbox");
    if (query.get("status") === "eq.pending") {
      expect(query.get("select")).toBe("next_at");
      expect(query.get("next_at")).toBe(`lte.${now.toISOString()}`);
      expect(query.get("order")).toBe("next_at.asc");
      if (emailFails) return Response.json({ message: "private diagnostic" }, { status: 403 });
      return Response.json(paused || pending === undefined ? [] : [{ next_at: ago(pending) }]);
    }
    expect(query.get("status")).toBe("eq.sending");
    expect(query.get("select")).toBe("claimed_at");
    expect(query.get("claimed_at")).toBe(`lte.${ago(300)}`);
    expect(query.get("order")).toBe("claimed_at.asc");
    return Response.json(paused || expired === undefined ? [] : [{ claimed_at: ago(expired + 300) }]);
  });
}

function configureConverter() {
  vi.stubEnv("GOTENBERG_URL", "https://converter.example.test/private/");
  vi.stubEnv("GOTENBERG_USERNAME", "fixture-user");
  vi.stubEnv("GOTENBERG_PASSWORD", "fixture-password");
}

it("reports overdue completion mail while its certificate is unpublished", async () => {
  configureConverter();
  mockDatabase({ heldCompletion: 901 });
  const response = await health();
  expect(await response.json()).toMatchObject({ email: { ok: false, oldestDueAgeSeconds: 901 } });
  expect(response.status).toBe(503);
});

it.each<{ probe: Probe; status: number; age: number | null; databaseOk: boolean; emailOk: boolean }>([
  { probe: {}, status: 200, age: null, databaseOk: true, emailOk: true },
  { probe: { pending: 899, heldCompletion: 900 }, status: 200, age: 900, databaseOk: true, emailOk: true },
  { probe: { pending: 900, expired: 800 }, status: 200, age: 900, databaseOk: true, emailOk: true },
  { probe: { pending: 901, expired: 800 }, status: 503, age: 901, databaseOk: true, emailOk: false },
  { probe: { pending: 60, expired: 1_000 }, status: 503, age: 1_000, databaseOk: true, emailOk: false },
  { probe: { pending: 1_800, expired: 1_800, paused: true }, status: 200, age: null, databaseOk: true, emailOk: true },
  { probe: { databaseFails: true }, status: 503, age: null, databaseOk: false, emailOk: true },
  { probe: { emailFails: true }, status: 503, age: null, databaseOk: true, emailOk: false },
  { probe: { pending: 60, heldCompletionFails: true }, status: 503, age: null, databaseOk: true, emailOk: false },
])("reports health with $probe", async ({ probe, status, age, databaseOk, emailOk }) => {
  mockDatabase(probe);
  configureConverter();
  const response = await health();
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toStrictEqual({
    ok: databaseOk && emailOk,
    database: { ok: databaseOk },
    email: { ok: emailOk, oldestDueAgeSeconds: age },
    seal: { ok: true },
    storage: { ok: true },
    conversion: { ok: true },
  });
  expect(request).toHaveBeenCalledTimes(6);
  expect(getSupabaseAdmin()).toBeDefined();
});

it("reports 503 when the seal certificate reaches its 30-day renewal window", async () => {
  const expiring = await makeSealTestIdentity({ days: 14, now: now.getTime() });
  for (const [name, value] of Object.entries(expiring.env)) vi.stubEnv(name, value);
  mockDatabase();
  const response = await health();
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false, database: { ok: true }, email: { ok: true }, seal: { ok: false } });
});

it.each([
  { storage: "unavailable" }, { storage: "public" }, { storage: "hung" },
  { conversion: "unavailable" }, { conversion: "hung" }, { database: "hung" }, { database: "missing" },
] as const)("reports a bounded, redacted failure for %j", async (dependencies) => {
  configureConverter();
  mockDatabase({}, dependencies);
  const start = performance.now();
  const response = await health();
  expect(performance.now() - start).toBeLessThan(4_000);
  expect(response.status).toBe(503);
  expect(await response.json()).toStrictEqual({
    ok: false,
    database: { ok: !("database" in dependencies) },
    email: { ok: true, oldestDueAgeSeconds: null },
    seal: { ok: true },
    storage: { ok: !("storage" in dependencies) },
    conversion: { ok: !("conversion" in dependencies) },
  });
});

it("marks unconfigured Word conversion unavailable", async () => {
  mockDatabase();
  const response = await health();
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false, conversion: { ok: false }, storage: { ok: true } });
});

it.each(["doc", "docx"])("refuses a deployed %s upload without Gotenberg", async (extension) => {
  const response = await upload(new Request(deployed + "/api/documents", {
    method: "POST",
    headers: { origin: deployed, "x-inwitness-filename": `agreement.${extension}` },
    body: Uint8Array.of(1, 2),
  }));
  expect(response.status).toBe(400);
  expect(await response.json()).toStrictEqual({ error: "Word conversion is unavailable. Upload a PDF instead." });
  expect(request).not.toHaveBeenCalled();
});

it("refuses an upload over 18 MB at the document API", async () => {
  const response = await upload(new Request(deployed + "/api/documents", {
    method: "POST",
    headers: { origin: deployed, "x-inwitness-filename": "agreement.pdf", "content-length": "18000001" },
    body: Uint8Array.of(1, 2),
  }));
  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({ error: "Choose a file up to 18 MB." });
});
