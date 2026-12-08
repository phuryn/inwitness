// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertDevIntegrationTarget,
  assertDevLookTarget,
  assertHealthIntegrationTarget,
  assertPinnedSupabaseHost,
  assertProdSmokeTarget,
} from "../scripts/target-pins.mjs";
import { assertDevIntegrationTarget as runnerAssertDevIntegrationTarget } from "../scripts/test-integration.mjs";
import {
  connectDevDb,
  createAdminSupabaseForTest,
  probePostgrestWithPublishableKey,
} from "./integration/db-client";
import { assertE2eSetupEnv } from "./e2e/setup";

const devRef = "devprojectref1234";
const devHost = `${devRef}.supabase.co`;
const devSupabaseUrl = `https://${devHost}`;
const validIntegrationEnv = {
  DEV_SUPABASE_REF: devRef,
  DEV_SUPABASE_HOST: devHost,
  SUPABASE_URL: devSupabaseUrl,
  SUPABASE_SECRET_KEY: "sb_secret_fixture_value_12345",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture_value",
  DEV_DB_URL: `postgresql://postgres.${devRef}:fixture-pass@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`,
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture",
  CLERK_SECRET_KEY: "sk_test_fixture",
};

const validE2eEnv = {
  DEV_SUPABASE_HOST: devHost,
  SUPABASE_URL: devSupabaseUrl,
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture",
  CLERK_SECRET_KEY: "sk_test_fixture",
  TEST_VERIFICATION_CODE: "424242",
  APP_BASE_URL: "http://localhost:3000",
  EMAIL_TRANSPORT: undefined,
  POSTMARK_SERVER_TOKEN: undefined,
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("fail-closed target pins for integration, smoke, browser and health runners", () => {
  it("requires DEV_SUPABASE_REF, exact SUPABASE_URL host and matching DSN host or pooler username in both integration entry points", () => {
    for (const check of [assertDevIntegrationTarget, runnerAssertDevIntegrationTarget]) {
      expect(check(validIntegrationEnv)).toMatchObject({ ref: devRef, supabaseOrigin: devSupabaseUrl });
      expect(check({
        ...validIntegrationEnv,
        DEV_DB_URL: `postgresql://postgres:fixture-pass@db.${devRef}.supabase.co:5432/postgres`,
      })).toMatchObject({ ref: devRef, supabaseOrigin: devSupabaseUrl });

      // Missing or invalid pin fails closed.
      expect(() => check({ ...validIntegrationEnv, DEV_SUPABASE_REF: undefined })).toThrow(/DEV_SUPABASE_REF/);
      expect(() => check({ ...validIntegrationEnv, DEV_SUPABASE_REF: "   " })).toThrow(/DEV_SUPABASE_REF/);
      expect(() => check({ ...validIntegrationEnv, DEV_SUPABASE_REF: `${devRef}.supabase.co` })).toThrow(/DEV_SUPABASE_REF/);

      // SUPABASE_URL must equal https://<ref>.supabase.co.
      expect(() => check({ ...validIntegrationEnv, SUPABASE_URL: undefined })).toThrow(/SUPABASE_URL/);
      expect(() => check({ ...validIntegrationEnv, SUPABASE_URL: `http://${devHost}` })).toThrow(/SUPABASE_URL/);
      expect(() => check({ ...validIntegrationEnv, SUPABASE_URL: "https://otherref.supabase.co" })).toThrow(/SUPABASE_URL/);

      // Contradictory DEV_SUPABASE_HOST fails closed.
      expect(() => check({ ...validIntegrationEnv, DEV_SUPABASE_HOST: "otherref.supabase.co" })).toThrow(/DEV_SUPABASE_HOST/);

      // DSN must name ref in host or pooler username postgres.<ref>, never only in password or query.
      expect(() => check({ ...validIntegrationEnv, DEV_DB_URL: undefined })).toThrow(/DEV_DB_URL/);
      expect(() => check({
        ...validIntegrationEnv,
        DEV_DB_URL: `postgresql://postgres.prodref:${devRef}@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?options=${devRef}`,
      })).toThrow(/DEV_DB_URL/);
      expect(() => check({
        ...validIntegrationEnv,
        DEV_DB_URL: `postgresql://postgres.${devRef}extra:pass@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`,
      })).toThrow(/DEV_DB_URL/);
      expect(() => check({
        ...validIntegrationEnv,
        DEV_DB_URL: `postgresql://postgres:pass@db.prodref.supabase.co:5432/postgres/${devRef}`,
      })).toThrow(/DEV_DB_URL/);
      expect(() => check({
        ...validIntegrationEnv,
        DEV_DB_URL: `postgresql://postgres.prodref:pass@db.${devRef}.supabase.co:5432/postgres`,
      })).toThrow(/DEV_DB_URL/);

      // Live Clerk keys always fail closed.
      expect(() => check({ ...validIntegrationEnv, CLERK_SECRET_KEY: "sk_live_example" })).toThrow(/Live Clerk/);
      expect(() => check({ ...validIntegrationEnv, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example" })).toThrow(/Live Clerk/);
    }
  });

  it("refuses db-client helpers before any network or database call when DEV_SUPABASE_REF is unset or mismatched", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const [key, value] of Object.entries({ ...validIntegrationEnv, DEV_SUPABASE_REF: undefined })) {
      vi.stubEnv(key, value);
    }
    await expect(connectDevDb()).rejects.toThrow(/DEV_SUPABASE_REF/);
    expect(() => createAdminSupabaseForTest()).toThrow(/DEV_SUPABASE_REF/);
    await expect(probePostgrestWithPublishableKey("/agreements")).rejects.toThrow(/DEV_SUPABASE_REF/);

    vi.stubEnv("DEV_SUPABASE_REF", "differentref");
    await expect(connectDevDb()).rejects.toThrow(/SUPABASE_URL/);
    expect(() => createAdminSupabaseForTest()).toThrow(/SUPABASE_URL/);
    await expect(probePostgrestWithPublishableKey("/agreements")).rejects.toThrow(/SUPABASE_URL/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("requires PROD_SUPABASE_HOST matching HTTPS SUPABASE_URL in flow-prod-smoke.mjs before provisioning", () => {
    const validProd = {
      CLERK_SECRET_KEY: "sk_live_fixture",
      PROD_SUPABASE_HOST: "prodref.supabase.co",
      SUPABASE_URL: "https://prodref.supabase.co",
    };
    expect(assertProdSmokeTarget(validProd)).toBe("https://prodref.supabase.co");
    expect(() => assertProdSmokeTarget({ ...validProd, PROD_SUPABASE_HOST: undefined })).toThrow(/PROD_SUPABASE_HOST/);
    expect(() => assertProdSmokeTarget({ ...validProd, PROD_SUPABASE_HOST: "https://prodref.supabase.co" })).toThrow(/PROD_SUPABASE_HOST/);
    expect(() => assertProdSmokeTarget({ ...validProd, SUPABASE_URL: "https://wrong.supabase.co" })).toThrow(/PROD_SUPABASE_HOST/);
    expect(() => assertProdSmokeTarget({ ...validProd, SUPABASE_URL: "http://prodref.supabase.co" })).toThrow(/https/);
    expect(() => assertProdSmokeTarget({ ...validProd, CLERK_SECRET_KEY: "sk_test_fixture" })).toThrow(/production Clerk/);

    const source = readFileSync(new URL("../scripts/flow-prod-smoke.mjs", import.meta.url), "utf8");
    expect(source).toContain("assertProdSmokeTarget(process.env)");
    expect(source.indexOf("assertProdSmokeTarget(process.env)")).toBeLessThan(source.indexOf("chromium.launch"));
    expect(source.indexOf("assertProdSmokeTarget(process.env)")).toBeLessThan(source.indexOf("fs.mkdirSync"));
  });

  it("requires DEV_SUPABASE_HOST in Playwright setup, first-send, flow-b3-look and health integration tests", () => {
    expect(() => assertE2eSetupEnv(validE2eEnv)).not.toThrow();
    expect(() => assertE2eSetupEnv({ ...validE2eEnv, DEV_SUPABASE_HOST: undefined })).toThrow(/DEV_SUPABASE_HOST/);
    expect(() => assertE2eSetupEnv({ ...validE2eEnv, SUPABASE_URL: "https://other.supabase.co" })).toThrow(/DEV_SUPABASE_HOST/);

    expect(assertDevLookTarget(validE2eEnv, "http://localhost:3000", undefined)).toBe(devSupabaseUrl);
    expect(() => assertDevLookTarget({ ...validE2eEnv, DEV_SUPABASE_HOST: undefined }, "http://localhost:3000", undefined))
      .toThrow(/DEV_SUPABASE_HOST/);
    expect(() => assertDevLookTarget({ ...validE2eEnv, SUPABASE_URL: "https://other.supabase.co" }, "http://localhost:3000", undefined))
      .toThrow(/DEV_SUPABASE_HOST/);
    expect(() => assertDevLookTarget({ ...validE2eEnv, CLERK_SECRET_KEY: "sk_live_fixture" }, "http://localhost:3000", undefined))
      .toThrow(/development Clerk/);

    expect(assertHealthIntegrationTarget(validE2eEnv)).toEqual({ ref: devRef, supabaseOrigin: devSupabaseUrl });
    expect(() => assertHealthIntegrationTarget({ ...validE2eEnv, DEV_SUPABASE_HOST: undefined })).toThrow(/DEV_SUPABASE_HOST/);
    expect(() => assertHealthIntegrationTarget({ ...validE2eEnv, SUPABASE_URL: "https://other.supabase.co" })).toThrow(/DEV_SUPABASE_HOST/);
    expect(() => assertHealthIntegrationTarget({ ...validE2eEnv, CLERK_SECRET_KEY: "sk_live_fixture" })).toThrow(/non-live Clerk/);
    expect(() => assertPinnedSupabaseHost({ DEV_SUPABASE_HOST: "example.com/path", SUPABASE_URL: "https://example.com" }, "DEV_SUPABASE_HOST", "test"))
      .toThrow(/bare hostname/);

    const lookSource = readFileSync(new URL("../scripts/flow-b3-look.mjs", import.meta.url), "utf8");
    expect(lookSource).toContain("assertDevLookTarget(process.env, base, traceLabel)");
    expect(lookSource.indexOf("assertDevLookTarget(process.env, base, traceLabel)")).toBeLessThan(lookSource.indexOf("fs.mkdirSync"));
    expect(lookSource.indexOf("assertDevLookTarget(process.env, base, traceLabel)")).toBeLessThan(lookSource.indexOf("await clerkSetup("));

    const e2eSource = readFileSync(new URL("./e2e/first-send.spec.ts", import.meta.url), "utf8");
    expect(e2eSource).toContain('assertPinnedSupabaseHost(process.env, "DEV_SUPABASE_HOST", "browser tests")');
    expect(e2eSource).not.toContain("process.env.SUPABASE_URL");
    expect(e2eSource).toContain("E2E_DEV_ORIGIN");
  });

  it("refuses path-prefixed, query-bearing or fragment-bearing SUPABASE_URL values while allowing root /", () => {
    const trailingSlashEnv = { ...validIntegrationEnv, SUPABASE_URL: `${devSupabaseUrl}/` };
    expect(assertDevIntegrationTarget(trailingSlashEnv)).toMatchObject({ ref: devRef, supabaseOrigin: devSupabaseUrl });
    expect(assertPinnedSupabaseHost({ DEV_SUPABASE_HOST: devHost, SUPABASE_URL: `${devSupabaseUrl}/` }, "DEV_SUPABASE_HOST", "test"))
      .toBe(devSupabaseUrl);

    for (const badUrl of [
      `${devSupabaseUrl}/gateway`,
      `${devSupabaseUrl}/gateway/`,
      `${devSupabaseUrl}/rest/v1`,
      `${devSupabaseUrl}/?foo=bar`,
      `${devSupabaseUrl}/#section`,
    ]) {
      expect(() => assertDevIntegrationTarget({ ...validIntegrationEnv, SUPABASE_URL: badUrl })).toThrow(/SUPABASE_URL/);
      expect(() => assertPinnedSupabaseHost({ DEV_SUPABASE_HOST: devHost, SUPABASE_URL: badUrl }, "DEV_SUPABASE_HOST", "test"))
        .toThrow(/path, query or fragment/);
      expect(() => assertDevLookTarget({ ...validE2eEnv, SUPABASE_URL: badUrl }, "http://localhost:3000", undefined))
        .toThrow(/path, query or fragment/);
      expect(() => assertHealthIntegrationTarget({ ...validE2eEnv, SUPABASE_URL: badUrl }))
        .toThrow(/path, query or fragment/);
      expect(() => assertProdSmokeTarget({
        CLERK_SECRET_KEY: "sk_live_fixture",
        PROD_SUPABASE_HOST: devHost,
        SUPABASE_URL: badUrl,
      })).toThrow(/path, query or fragment/);
    }
  });
});
