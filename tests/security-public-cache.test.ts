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
    is: () => upstream, not: () => upstream, or: () => upstream,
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

