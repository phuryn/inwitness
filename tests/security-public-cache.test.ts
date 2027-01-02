// @vitest-environment node
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), limits: vi.fn(), fetch: vi.fn(), bucket: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: mocks.admin }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ GOTENBERG_URL: "http://converter.example.test", seal: { certificate: {} } }) }));
vi.mock("@/lib/pdf/seal-material", () => ({ certificateCovers: () => true }));
vi.mock("@/lib/public-metadata", () => ({ publicPageMetadata: () => ({}), productionSite: "https://inwitness.app" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/app/Landing", () => ({ Landing: () => null }));

it("shares the health probes, serves separate no-store responses, and refreshes after five seconds", async () => {
  let now = 100_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const upstream = {
    select: () => upstream, eq: () => upstream, lte: () => upstream, order: () => upstream, limit: () => upstream,
    is: () => upstream, not: () => upstream, or: () => upstream, status: 200,
    maybeSingle: async () => ({ data: null, error: null }),
  };
  mocks.admin.mockClear().mockReturnValue({ from: () => upstream, storage: { getBucket: mocks.bucket } });
  mocks.bucket.mockResolvedValue({ data: { public: false }, error: null });
  mocks.fetch.mockImplementation(async () => new Response(null));
  vi.stubGlobal("fetch", mocks.fetch);
  try {
    const { GET } = await import("@/app/health/route");
    const [first, concurrent] = await Promise.all([GET(), GET()]);
    const justAfter = await GET();
    expect(mocks.admin).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    for (const response of [first, concurrent, justAfter]) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ ok: true, conversion: { ok: true } });
    }
    now += 5_001;
    await GET();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  } finally { clock.mockRestore(); vi.unstubAllGlobals(); }
});

it("re-probes the first failure after a pass, reuses a repeated one, and logs only names and timings", async () => {
  let now = 100_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const upstream = {
    select: () => upstream, eq: () => upstream, lte: () => upstream, order: () => upstream, limit: () => upstream,
    is: () => upstream, not: () => upstream, or: () => upstream, status: 200,
    maybeSingle: async () => ({ data: null, error: null }),
  };
  const bucket = (passes: boolean) => ({ data: { public: !passes, id: "private bucket identifier" }, error: null });
  mocks.admin.mockReset().mockReturnValue({ from: () => upstream, storage: { getBucket: mocks.bucket } });
  mocks.bucket.mockReset()
    .mockResolvedValueOnce(bucket(false)).mockResolvedValueOnce(bucket(true))
    .mockResolvedValueOnce(bucket(false)).mockResolvedValueOnce(bucket(false))
    .mockResolvedValue(bucket(true));
  mocks.fetch.mockReset().mockImplementation(async () => new Response(null));
  vi.stubGlobal("fetch", mocks.fetch);
  const status = async (GET: () => Promise<Response>) => (await GET()).status;
  try {
    vi.resetModules();
    const { GET } = await import("@/app/health/route");
    expect(await status(GET)).toBe(503);
    const timing = expect.any(Number);
    expect(warn).toHaveBeenCalledTimes(1);
    const [line, ...rest] = warn.mock.calls[0] as [string, ...unknown[]];
    expect(rest).toStrictEqual([]);
    expect(line).toMatch(/^Health probe failed \{[^\n]*\}$/);
    expect(JSON.parse(line.slice("Health probe failed ".length))).toStrictEqual({
      failed: ["storage"],
      elapsedMs: { database: timing, email: timing, storage: timing, conversion: timing },
      timedOut: false,
    });
    // A monitor's confirming re-check a second later probes again instead of repeating the failure.
    expect(await status(GET)).toBe(200);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    now += 5_001;
    expect(await status(GET)).toBe(503);
    expect(await status(GET)).toBe(503);
    expect(mocks.fetch).toHaveBeenCalledTimes(4);
    // A failure that repeats is reused for the window, so public callers can't make it probe faster.
    expect(await status(GET)).toBe(503);
    expect(mocks.fetch).toHaveBeenCalledTimes(4);
    now += 5_001;
    expect(await status(GET)).toBe(200);
    expect(mocks.fetch).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledTimes(3);
  } finally { clock.mockRestore(); warn.mockRestore(); vi.unstubAllGlobals(); }
});

it("serves the last good landing limits during a failed refresh and omits unavailable defaults on first load", async () => {
  let now = 100_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const query = { select: () => query, eq: () => query, single: mocks.limits };
  mocks.admin.mockReturnValue({ from: () => query });
  mocks.limits.mockReset()
    .mockResolvedValueOnce({ data: { daily_limit: 42, monthly_limit: 480 }, error: null })
    .mockResolvedValue({ data: null, error: new Error("Fixture database unavailable") });
  try {
    const { default: LandingPage } = await import("@/app/page");
    const props = { params: Promise.resolve({}), searchParams: Promise.resolve({}) };
    expect((await LandingPage(props)).props).toMatchObject({ daily: 42, monthly: 480 });
    expect((await LandingPage(props)).props).toMatchObject({ daily: 42, monthly: 480 });
    expect(mocks.limits).toHaveBeenCalledTimes(1);
    now += 301_000;
    await expect(LandingPage(props)).resolves.toMatchObject({ props: { daily: 42, monthly: 480 } });
    expect(mocks.limits).toHaveBeenCalledTimes(2);
    vi.resetModules();
    const { default: ColdLandingPage } = await import("@/app/page");
    await expect(ColdLandingPage(props)).resolves.toMatchObject({ props: { daily: undefined, monthly: undefined } });
  } finally { clock.mockRestore(); }
});

