import { describe, expect, it, vi } from "vitest";
import { getAbuseReportEmail, validateBuildEnv, validateServerEnv } from "@/lib/env";
import { register } from "@/instrumentation";
import { makeSealTestIdentity } from "./fixtures/seal-test-ca.mjs";

const VALID_SERVER_ENV = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example_publishable_key_12345",
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: "/sign-in",
  NEXT_PUBLIC_CLERK_SIGN_UP_URL: "/sign-up",
  CLERK_SECRET_KEY: "sk_test_example_secret_key_12345",
  SUPABASE_URL: "https://exampleproject.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_example_key_value_1234567890",
  APP_BASE_URL: "http://localhost:3000",
};

describe("Environment schema (src/lib/env.ts)", () => {
  it("accepts a complete, valid server and build configuration", () => {
    const buildRes = validateBuildEnv(VALID_SERVER_ENV);
    expect(buildRes.ok).toBe(true);
    expect(buildRes.errors).toEqual([]);

    const serverRes = validateServerEnv(VALID_SERVER_ENV);
    expect(serverRes.ok).toBe(true);
    expect(serverRes.data?.NEXT_PUBLIC_CLERK_SIGN_IN_URL).toBe("/sign-in");
    expect(serverRes.data?.APP_BASE_URL).toBe("http://localhost:3000");
  });

  it("accepts an optional domain verification value without trimming", () => {
    expect(validateServerEnv(VALID_SERVER_ENV).data?.OPENAI_APPS_CHALLENGE).toBeUndefined();
    const challenge = "  proof\n";
    expect(validateServerEnv({ ...VALID_SERVER_ENV, OPENAI_APPS_CHALLENGE: challenge })
      .data?.OPENAI_APPS_CHALLENGE).toBe(challenge);
  });

  it("refuses a secret-shaped value in ANY NEXT_PUBLIC_* variable at build time without echoing the secret", () => {
    const leakedClerkSecret = "sk_live_SUPER_SECRET_NEVER_ECHO_99999";
    const res1 = validateBuildEnv({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: leakedClerkSecret,
    });
    expect(res1.ok).toBe(false);
    expect(res1.errors.length).toBeGreaterThan(0);
    expect(res1.errors.join("\n")).not.toContain(leakedClerkSecret);

    const leakedSupabaseSecret = "sb_secret_SUPER_SECRET_VALUE_88888";
    const res2 = validateBuildEnv({
      NEXT_PUBLIC_ANY_CUSTOM_VAR: leakedSupabaseSecret,
    });
    expect(res2.ok).toBe(false);
    expect(res2.errors.join("\n")).toContain("NEXT_PUBLIC_ANY_CUSTOM_VAR");
    expect(res2.errors.join("\n")).not.toContain(leakedSupabaseSecret);
  });

  it("treats empty strings as unset and refuses partial Supabase configuration", () => {
    const partial = validateBuildEnv({
      SUPABASE_URL: "https://exampleproject.supabase.co",
      SUPABASE_SECRET_KEY: "   ",
    });
    expect(partial.ok).toBe(false);
    expect(partial.errors.join("\n")).toContain("Partial Supabase configuration");

    const missingAll = validateServerEnv({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
      CLERK_SECRET_KEY: "",
      SUPABASE_URL: "",
      SUPABASE_SECRET_KEY: "",
      APP_BASE_URL: "",
    });
    expect(missingAll.ok).toBe(false);
    expect(missingAll.errors.length).toBeGreaterThanOrEqual(4);
  });

  it("rejects non-https remote URLs while allowing localhost for development", () => {
    const httpRemote = validateServerEnv({
      ...VALID_SERVER_ENV,
      APP_BASE_URL: "http://inwitness.example.com",
    });
    expect(httpRemote.ok).toBe(false);

    const httpsRemote = validateServerEnv({
      ...VALID_SERVER_ENV,
      APP_BASE_URL: "https://inwitness.example.com",
    });
    expect(httpsRemote.ok).toBe(true);
  });

  it("allows an unset cron secret and requires at least 32 characters when set", () => {
    expect(validateServerEnv(VALID_SERVER_ENV).data?.CRON_SECRET).toBeUndefined();
    const secret = "s".repeat(32);
    expect(validateServerEnv({ ...VALID_SERVER_ENV, CRON_SECRET: secret }).data?.CRON_SECRET).toBe(secret);
    const short = { ...VALID_SERVER_ENV, CRON_SECRET: secret.slice(1) };
    for (const result of [validateBuildEnv(short), validateServerEnv(short)]) {
      expect(result.ok).toBe(false);
      expect(result.errors).toEqual(["CRON_SECRET must be at least 32 characters."]);
    }
  });

  it("requires the client IP source and matching seal material at Railway production boot", async () => {
    const env = {
      ...VALID_SERVER_ENV, APP_BASE_URL: "https://inwitness.example.test",
      NEXT_RUNTIME: "nodejs", RAILWAY_ENVIRONMENT_NAME: "production", CLIENT_IP_SOURCE: undefined,
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    try {
      await expect(register()).rejects.toThrow(/CLIENT_IP_SOURCE is required for production/);
      vi.stubEnv("CLIENT_IP_SOURCE", "cloudflare-tunnel");
      vi.stubEnv("SEAL_CERTIFICATE", undefined);
      vi.stubEnv("SEAL_PRIVATE_KEY", undefined);
      await expect(register()).rejects.toThrow(/required in production/);
      const { env: seal } = await makeSealTestIdentity();
      for (const [name, value] of Object.entries(seal)) vi.stubEnv(name, value);
      await expect(register()).resolves.toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects partial, mismatched and expired seal material", async () => {
    const [valid, other, expired] = await Promise.all([
      makeSealTestIdentity(), makeSealTestIdentity({ rsa: false }), makeSealTestIdentity({ days: -0.5 }),
    ]);
    expect(validateServerEnv({ ...VALID_SERVER_ENV, ...valid.env }).ok).toBe(true);
    expect(validateServerEnv({ ...VALID_SERVER_ENV, ...other.env }).ok).toBe(true);
    expect(validateServerEnv({ ...VALID_SERVER_ENV, SEAL_CERTIFICATE: valid.env.SEAL_CERTIFICATE }).errors)
      .toContainEqual(expect.stringContaining("Set SEAL_CERTIFICATE and SEAL_PRIVATE_KEY together"));
    expect(validateServerEnv({ ...VALID_SERVER_ENV, ...valid.env, SEAL_PRIVATE_KEY: other.env.SEAL_PRIVATE_KEY }).errors)
      .toContainEqual(expect.stringContaining("matching base64 PEM"));
    expect(validateServerEnv({ ...VALID_SERVER_ENV, ...expired.env }).errors)
      .toContainEqual(expect.stringContaining("currently valid"));
  });

  it("validates the client IP source in development and requires one with live Clerk", () => {
    expect(validateServerEnv({
      ...VALID_SERVER_ENV, RAILWAY_ENVIRONMENT_NAME: "development", CLIENT_IP_SOURCE: "railway-edge",
    }).data?.CLIENT_IP_SOURCE).toBe("railway-edge");
    expect(validateBuildEnv({ ...VALID_SERVER_ENV, CLIENT_IP_SOURCE: "forwarded" }).errors.join()).toContain("CLIENT_IP_SOURCE");
    expect(validateBuildEnv({ ...VALID_SERVER_ENV, CLERK_SECRET_KEY: "sk_live_example" }).errors.join())
      .toContain("CLIENT_IP_SOURCE is required");
  });

  it("validates the Gotenberg URL and credentials together at build and boot", () => {
    const url = "http://gotenberg.railway.internal:3000";
    const word = { ...VALID_SERVER_ENV, GOTENBERG_URL: url, GOTENBERG_USERNAME: "fixture-user", GOTENBERG_PASSWORD: "fixture-password " };
    expect(validateServerEnv(word).data).toMatchObject({
      GOTENBERG_URL: url, GOTENBERG_USERNAME: "fixture-user", GOTENBERG_PASSWORD: "fixture-password ",
    });
    for (const env of [
      { ...word, GOTENBERG_URL: "" },
      { ...word, GOTENBERG_USERNAME: "" },
      { ...word, GOTENBERG_PASSWORD: "" },
      { ...word, GOTENBERG_URL: "http://fixture:password@gotenberg.railway.internal:3000" },
      { ...word, GOTENBERG_USERNAME: "bad:name" },
    ]) {
      for (const result of [validateBuildEnv(env), validateServerEnv(env)]) {
        expect(result.ok).toBe(false);
        expect(result.errors.join()).toContain("GOTENBERG_");
        expect(result.errors.join()).not.toContain("fixture-password");
      }
    }
  });

  it.each(["https://preview-test.trycloudflare.com", "https://trycloudflare.com", "https://preview-test.trycloudflare.com."])(
    "refuses an unconfigured Cloudflare tunnel as APP_BASE_URL (%s)", (url) => {
      const env = { ...VALID_SERVER_ENV, APP_BASE_URL: url };
      for (const result of [validateBuildEnv(env), validateServerEnv(env)]) {
        expect(result.ok).toBe(false);
        expect(result.errors.join("\n")).toContain("DEV_PREVIEW_ORIGIN");
      }
    },
  );

  it.each(["a".repeat(32) + "\n", "a".repeat(32) + " b", "a".repeat(32) + "/"])(
    "rejects a cron secret outside the URL-safe alphabet", (secret) => {
      const env = { ...VALID_SERVER_ENV, CRON_SECRET: secret };
      expect(validateBuildEnv(env).ok).toBe(false);
      expect(validateServerEnv(env).ok).toBe(false);
    },
  );

  it("validates the runtime environment at startup with the mail switch unset", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("EMAIL_TRANSPORT", undefined);
    vi.stubEnv("APP_BASE_URL", "http://inwitness.example.test");
    try {
      await expect(register()).rejects.toThrow(/APP_BASE_URL/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  const mailEnv = {
    ...VALID_SERVER_ENV,
    APP_BASE_URL: "https://dev.example.test",
    SUPABASE_URL: "https://dev-project.supabase.co",
    DEV_SUPABASE_HOST: "dev-project.supabase.co",
    POSTMARK_SERVER_TOKEN: "test-placeholder",
    POSTMARK_FROM_EMAIL: "sender@example.test",
  };

  it.each([
    ["mailbox with live secret key", { EMAIL_TRANSPORT: "mailbox", CLERK_SECRET_KEY: "sk_live_example" }],
    ["mailbox with live publishable key", { EMAIL_TRANSPORT: "mailbox", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example" }],
    ["mailbox with another database", { EMAIL_TRANSPORT: "mailbox", SUPABASE_URL: VALID_SERVER_ENV.SUPABASE_URL }],
    ["postmark with sender only", { EMAIL_TRANSPORT: "postmark", POSTMARK_SERVER_TOKEN: undefined }],
    ["postmark with token only", { EMAIL_TRANSPORT: "postmark", POSTMARK_FROM_EMAIL: undefined }],
    ["postmark without either setting", { EMAIL_TRANSPORT: "postmark", POSTMARK_SERVER_TOKEN: undefined, POSTMARK_FROM_EMAIL: undefined }],
    ["postmark on HTTP", { EMAIL_TRANSPORT: "postmark", APP_BASE_URL: VALID_SERVER_ENV.APP_BASE_URL }],
    ["postmark on the tunnel", {
      EMAIL_TRANSPORT: "postmark",
      APP_BASE_URL: "https://preview-test.trycloudflare.com", DEV_PREVIEW_ORIGIN: "https://preview-test.trycloudflare.com",
    }],
    ["unknown transport", { EMAIL_TRANSPORT: "smtp" }],
  ])("rejects %s at build and boot", (_, overrides) => {
    const env = { ...mailEnv, ...overrides };
    for (const result of [validateBuildEnv(env), validateServerEnv(env)]) {
      expect(result.ok).toBe(false);
      expect(result.errors.join("\n")).toContain("EMAIL_TRANSPORT");
    }
  });

  const p3Secrets = {
    SIGNING_LINK_SECRET: "a".repeat(32),
    REMINDERS_CRON_SECRET: "b".repeat(32),
    POSTMARK_WEBHOOK_SECRET: "c".repeat(32),
    CRON_SECRET: "d".repeat(32),
  };

  it.each(["https://localhost:3000", "https://192.0.2.1", "https://[::1]"])(
    "requires a configured abuse inbox for Postmark at %s",
    (APP_BASE_URL) => {
      const env = { ...mailEnv, ...p3Secrets, EMAIL_TRANSPORT: "postmark", APP_BASE_URL };
      for (const validate of [validateBuildEnv, validateServerEnv]) {
        expect(validate(env).errors.join("\n")).toContain("requires ABUSE_REPORT_EMAIL");
        expect(validate({ ...env, ABUSE_REPORT_EMAIL: "reports@example.test" }).ok).toBe(true);
      }
    },
  );

  it.each([
    "notifications@inwitness.app",
    "Inwitness <notifications@inwitness.app>",
    "Inwitness Polska <notifications@inwitness.app>",
  ])("accepts POSTMARK_FROM_EMAIL %j at build and boot", (from) => {
    const env = { ...mailEnv, ...p3Secrets, EMAIL_TRANSPORT: "postmark", POSTMARK_FROM_EMAIL: from };
    expect(validateBuildEnv(env).errors).toEqual([]);
    expect(validateServerEnv(env).data?.POSTMARK_FROM_EMAIL).toBe(from);
  });

  it.each([
    ["invalid bare address", "notifications@"],
    ["invalid bracketed address", "Inwitness <notifications@>"],
    ["empty name", "<notifications@inwitness.app>"],
    ["blank name", "   <notifications@inwitness.app>"],
    ["missing closing bracket", "Inwitness <notifications@inwitness.app"],
    ["two bare addresses", "notifications@inwitness.app, sender@example.test"],
    ["two named addresses", "Inwitness <notifications@inwitness.app>, Sender <sender@example.test>"],
    ["bare address before a bracketed address", "sender@example.test <notifications@inwitness.app>"],
    ["extra text after the address", "Inwitness <notifications@inwitness.app> extra"],
    ["LF inside the value", "Inwitness\n<notifications@inwitness.app>"],
    ["CR inside the value", "Inwitness\r<notifications@inwitness.app>"],
    ["trailing line break", "notifications@inwitness.app\n"],
  ])("refuses POSTMARK_FROM_EMAIL with %s at build and boot", (_, from) => {
    const env = { ...mailEnv, ...p3Secrets, EMAIL_TRANSPORT: "postmark", POSTMARK_FROM_EMAIL: from };
    for (const result of [validateBuildEnv(env), validateServerEnv(env)]) {
      expect(result.ok).toBe(false);
      expect(result.errors.join("\n")).toContain("POSTMARK_FROM_EMAIL");
    }
  });

  it.each(["explicit Postmark", "implicit live Postmark"])("requires all four delivery secrets for %s", (mode) => {
    const env = mode === "explicit Postmark"
      ? { ...mailEnv, EMAIL_TRANSPORT: "postmark" }
      : { ...mailEnv, CLERK_SECRET_KEY: "sk_live_example", CLIENT_IP_SOURCE: "cloudflare-tunnel" };
    for (const validate of [validateBuildEnv, validateServerEnv]) {
      const missing = validate(env);
      expect(missing.ok).toBe(false);
      for (const name of Object.keys(p3Secrets)) expect(missing.errors.join("\n")).toContain(name);
      const invalid = validate({ ...env, ...p3Secrets, POSTMARK_WEBHOOK_SECRET: "short" });
      expect(invalid.errors.join("\n")).toContain("POSTMARK_WEBHOOK_SECRET");
      expect(validate({ ...env, ...p3Secrets, CRON_SECRET: undefined }).errors)
        .toContain("Postmark delivery requires CRON_SECRET.");
      expect(validate({ ...env, ...p3Secrets }).errors.join("\n")).not.toMatch(/SIGNING_LINK_SECRET|CRON_SECRET|POSTMARK_WEBHOOK_SECRET/);
    }
  });

  it("names all missing delivery secrets in the Next.js startup hook", async () => {
    const env = {
      ...mailEnv, EMAIL_TRANSPORT: "postmark", NEXT_RUNTIME: "nodejs",
      SIGNING_LINK_SECRET: undefined, REMINDERS_CRON_SECRET: undefined, POSTMARK_WEBHOOK_SECRET: undefined, CRON_SECRET: undefined,
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    try {
      await expect(register()).rejects.toThrow(/SIGNING_LINK_SECRET, REMINDERS_CRON_SECRET, POSTMARK_WEBHOOK_SECRET, CRON_SECRET/);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each(["mailbox", "postmark", undefined])("preserves the valid transport selection %s", (selection) => {
    const secrets = selection === "postmark" ? p3Secrets : {};
    const result = validateServerEnv({ ...mailEnv, ...secrets, EMAIL_TRANSPORT: selection });
    expect(result.ok).toBe(true);
    expect(result.data).toBeDefined();
    expect(result.data?.EMAIL_TRANSPORT).toBe(selection);
  });

  it("allows an unused Postmark token alone in explicit mailbox mode", () => {
    const result = validateServerEnv({ ...mailEnv, EMAIL_TRANSPORT: "mailbox", POSTMARK_FROM_EMAIL: undefined });
    expect(result.ok).toBe(true);
    expect(result.data?.EMAIL_TRANSPORT).toBe("mailbox");
  });

  it("requires a matching DEV_SUPABASE_HOST for explicit mailbox mode and preserves RAILWAY_ENVIRONMENT_NAME", async () => {
    const { env: seal } = await makeSealTestIdentity();
    expect(validateBuildEnv({ ...mailEnv, DEV_SUPABASE_HOST: undefined, EMAIL_TRANSPORT: "mailbox" }).ok).toBe(false);
    expect(validateServerEnv({ ...mailEnv, DEV_SUPABASE_HOST: undefined, EMAIL_TRANSPORT: "mailbox" }).ok).toBe(false);
    expect(validateBuildEnv({ ...mailEnv, DEV_SUPABASE_HOST: "https://dev-project.supabase.co", EMAIL_TRANSPORT: "mailbox" }).ok).toBe(false);
    expect(validateBuildEnv({
      ...mailEnv, ...seal, EMAIL_TRANSPORT: "mailbox",
      RAILWAY_ENVIRONMENT_NAME: "production", CLIENT_IP_SOURCE: "cloudflare-tunnel",
    }).ok).toBe(false);
    const prodRuntime = validateServerEnv({
      ...VALID_SERVER_ENV,
      ...seal,
      SUPABASE_URL: "https://dev-project.supabase.co",
      DEV_SUPABASE_HOST: "dev-project.supabase.co",
      RAILWAY_ENVIRONMENT_NAME: "production",
      CLIENT_IP_SOURCE: "cloudflare-tunnel",
    });
    expect(prodRuntime.ok).toBe(true);
    expect(prodRuntime.data?.RAILWAY_ENVIRONMENT_NAME).toBe("production");
  });

  it("validates ABUSE_REPORT_EMAIL and derives a hostname-based default", () => {
    expect(getAbuseReportEmail({ APP_BASE_URL: "https://inwitness.app" })).toBe("abuse@inwitness.app");
    expect(getAbuseReportEmail({ APP_BASE_URL: "https://sign.acme.org" })).toBe("abuse@sign.acme.org");
    for (const APP_BASE_URL of [undefined, "http://localhost:3000", "https://192.0.2.1", "https://[::1]"]) {
      expect(getAbuseReportEmail({ APP_BASE_URL })).toBe("abuse@invalid.invalid");
    }
    expect(getAbuseReportEmail({
      APP_BASE_URL: "https://sign.acme.org",
      ABUSE_REPORT_EMAIL: "security@acme.org",
    })).toBe("security@acme.org");

    const configured = validateServerEnv({ ...VALID_SERVER_ENV, ABUSE_REPORT_EMAIL: " security@acme.org " });
    expect(configured.ok).toBe(true);
    expect(configured.data?.ABUSE_REPORT_EMAIL).toBe("security@acme.org");
    expect(validateServerEnv({ ...VALID_SERVER_ENV, ABUSE_REPORT_EMAIL: "   " }).data?.ABUSE_REPORT_EMAIL).toBeUndefined();

    for (const bad of ["not-an-email", "security@acme.org\n", "security@acme.org, other@acme.org"]) {
      for (const result of [
        validateBuildEnv({ ...VALID_SERVER_ENV, ABUSE_REPORT_EMAIL: bad }),
        validateServerEnv({ ...VALID_SERVER_ENV, ABUSE_REPORT_EMAIL: bad }),
      ]) {
        expect(result.ok).toBe(false);
        expect(result.errors.join("\n")).toContain("ABUSE_REPORT_EMAIL");
      }
    }
  });
});
