// @vitest-environment node
import { NextRequest, type NextFetchEvent } from "next/server";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { eventContext, requireMutationOrigin } from "@/lib/data/real/request";
import { developmentMailboxEnabled, previewRequestOrigin } from "@/lib/development-preview";
import { signingEmailAvailable } from "@/lib/email/signing-outbox";
import { getServerEnv, validateServerEnv } from "@/lib/env";
import proxy from "@/proxy";
import { postmarkFixtureSecrets } from "./fixtures/postmark-env";
import { makeSealTestIdentity } from "./fixtures/seal-test-ca.mjs";

const { clerkMiddleware } = vi.hoisted(() => ({
  clerkMiddleware: vi.fn(() => () => new Response(null, { status: 200 })),
}));
vi.mock("@clerk/nextjs/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@clerk/nextjs/server")>(),
  clerkMiddleware,
}));

const preview = "https://preview-test.trycloudflare.com";
const previewHost = new URL(preview).host;
const development = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
  CLERK_SECRET_KEY: "sk_test_example",
  SUPABASE_URL: "https://dev-project.supabase.co",
  DEV_SUPABASE_HOST: "dev-project.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_example_value",
  APP_BASE_URL: "http://localhost:3000",
  DEV_PREVIEW_ORIGIN: undefined,
  CLIENT_IP_SOURCE: undefined,
  POSTMARK_SERVER_TOKEN: undefined,
  POSTMARK_FROM_EMAIL: undefined,
};
const configured = { ...development, APP_BASE_URL: preview, DEV_PREVIEW_ORIGIN: preview };
const postmark = { POSTMARK_SERVER_TOKEN: "test-placeholder", POSTMARK_FROM_EMAIL: "sender@example.test", ...postmarkFixtureSecrets };

it("records no IP in none mode even when localhost and proxy headers are present", () => {
  stubConfig({ ...configured, APP_BASE_URL: "http://localhost:3000", CLIENT_IP_SOURCE: "none" });
  expect(eventContext(new Headers({
    host: "localhost:3000", "x-forwarded-for": "192.0.2.1",
    "x-real-ip": "192.0.2.2", "cf-connecting-ip": "192.0.2.3", "user-agent": "Signer test",
  }))).toEqual({ p_ip: null, p_user_agent: "Signer test" });
});
const deployed = { ...development, ...postmark, APP_BASE_URL: "https://dev.example.test" };
let seal: Awaited<ReturnType<typeof makeSealTestIdentity>>;
beforeAll(async () => { seal = await makeSealTestIdentity(); });

function previewHeaders(host = previewHost, origin = preview) {
  return new Headers({ host, origin, "sec-fetch-site": "same-origin" });
}

function stubConfig(env: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("records Railway's edge IP even when the Cloudflare and forwarded headers are forged", () => {
  stubConfig({ ...deployed, CLIENT_IP_SOURCE: "railway-edge" });
  const headers = new Headers({
    host: "dev.example.test",
    "x-railway-edge": "waw1",
    "x-real-ip": "2001:db8::8",
    "cf-connecting-ip": "203.0.113.1",
    "x-forwarded-for": "192.0.2.1, 198.51.100.1",
    "user-agent": "Signer test",
  });
  expect(eventContext(headers)).toEqual({ p_ip: "2001:db8::8", p_user_agent: "Signer test" });
  headers.append("x-real-ip", "203.0.113.1");
  expect(eventContext(headers).p_ip).toBeNull();
  headers.delete("x-real-ip");
  expect(eventContext(headers).p_ip).toBeNull();
});

it("records the Cloudflare tunnel IP and rejects that header on Railway edge requests", () => {
  stubConfig({ ...deployed, APP_BASE_URL: "https://inwitness.example.test", CLIENT_IP_SOURCE: "cloudflare-tunnel" });
  const headers = new Headers({
    host: "inwitness.example.test",
    "cf-connecting-ip": "203.0.113.9",
    "x-real-ip": "192.0.2.1",
    "x-forwarded-for": "192.0.2.2",
  });
  expect(eventContext(headers).p_ip).toBe("203.0.113.9");
  for (const header of ["x-railway-edge", "x-railway-request-id"]) {
    headers.set(header, "edge-marker");
    expect(eventContext(headers).p_ip).toBeNull();
    headers.delete(header);
  }
});

it("records no IP on an ordinary hosted request with no configured source", () => {
  stubConfig({ ...deployed, SITE_ID: "retiring-site" });
  expect(eventContext(new Headers({
    host: new URL(deployed.APP_BASE_URL).host,
    "x-real-ip": "192.0.2.1",
    "cf-connecting-ip": "192.0.2.2",
    "x-forwarded-for": "192.0.2.3",
    "x-nf-client-connection-ip": "192.0.2.4",
  })).p_ip).toBeNull();
});

it("takes the Cloudflare IP only on the authorized tunnel request", () => {
  stubConfig({ ...configured, EMAIL_TRANSPORT: undefined });
  const headers = previewHeaders();
  headers.set("cf-connecting-ip", "203.0.113.9");
  headers.set("x-nf-client-connection-ip", "192.0.2.3");
  headers.set("x-forwarded-for", "192.0.2.2");
  expect(eventContext(headers).p_ip).toBe("203.0.113.9");
  headers.set("host", "other.trycloudflare.com");
  expect(eventContext(headers).p_ip).toBeNull();
});

it("allows forwarded IP evidence only for the configured localhost request", () => {
  stubConfig(development);
  const headers = new Headers({
    host: "localhost:3000", "cf-connecting-ip": "203.0.113.9",
    "x-forwarded-for": "192.0.2.1, 198.51.100.1",
  });
  expect(eventContext(headers).p_ip).toBe("192.0.2.1");
  headers.set("host", "dev.example.test");
  expect(eventContext(headers).p_ip).toBeNull();
  vi.stubEnv("APP_BASE_URL", "https://dev.example.test");
  headers.set("host", "localhost:3000");
  expect(eventContext(headers).p_ip).toBeNull();
});

it.each([
  "http://preview-test.trycloudflare.com",
  "https://trycloudflare.com",
  "https://.trycloudflare.com",
  "https://preview-test.trycloudflare.com.example.test",
  "https://preview-test.trycloudflare.com:444",
  "https://preview-test.trycloudflare.com/path",
  "https://preview-test.trycloudflare.com?query",
  "https://preview-test.trycloudflare.com#fragment",
  "https://name@preview-test.trycloudflare.com",
])("rejects a preview value outside the HTTPS origin contract (%s)", (value) => {
  const inputs = { ...configured, APP_BASE_URL: value, DEV_PREVIEW_ORIGIN: value };
  expect(validateServerEnv(inputs).ok).toBe(false);
  expect(previewRequestOrigin(previewHeaders(), inputs)).toBeNull();
});

it("requires the preview origin to match APP_BASE_URL exactly", () => {
  expect(getServerEnv(configured).DEV_PREVIEW_ORIGIN).toBe(preview);
  const mismatch = { ...configured, APP_BASE_URL: preview + "/" };
  expect(validateServerEnv(mismatch).errors).toContain(
    "APP_BASE_URL must equal DEV_PREVIEW_ORIGIN when a preview is configured.",
  );
  expect(previewRequestOrigin(previewHeaders(), mismatch)).toBeNull();
});

it("accepts only the matching incoming Host and enables the same mailbox transport", () => {
  const env = getServerEnv(configured);
  expect(developmentMailboxEnabled(env, previewHost)).toBe(true);
  expect(signingEmailAvailable(env)).toBe(true);
  for (const host of [null, "localhost:3000", "other.trycloudflare.com", previewHost + ":443"]) {
    expect(developmentMailboxEnabled(env, host)).toBe(false);
  }
  const forwardedOnly = new Headers({ host: "localhost:3000", "x-forwarded-host": previewHost });
  expect(previewRequestOrigin(forwardedOnly, configured)).toBeNull();
});

it.each([
  { SUPABASE_URL: "https://other-project.supabase.co" },
  { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example" },
  { CLERK_SECRET_KEY: "sk_live_example" },
  { POSTMARK_SERVER_TOKEN: "test-placeholder", POSTMARK_FROM_EMAIL: "sender@example.test" },
  { CLERK_SECRET_KEY: "sk_live_example", POSTMARK_SERVER_TOKEN: "test-placeholder", POSTMARK_FROM_EMAIL: "sender@example.test" },
])("refuses preview outside the development mailbox conditions", (override) => {
  const inputs = { ...configured, ...seal.env, CLIENT_IP_SOURCE: "cloudflare-tunnel", ...override };
  const env = getServerEnv(inputs);
  expect(developmentMailboxEnabled(env, previewHost)).toBe(false);
  expect(signingEmailAvailable(env)).toBe(false);
  expect(previewRequestOrigin(previewHeaders(), inputs)).toBeNull();
});

it("keeps the localhost mailbox rule and requires explicit tunnel opt-in", () => {
  const env = getServerEnv(development);
  expect(developmentMailboxEnabled(env, "localhost:3000")).toBe(true);
  expect(developmentMailboxEnabled(env, previewHost)).toBe(false);
  const noOptIn = { ...development, APP_BASE_URL: preview };
  expect(validateServerEnv(noOptIn).ok).toBe(false);
  expect(previewRequestOrigin(previewHeaders(), noOptIn)).toBeNull();
  expect(previewRequestOrigin(new Headers({ host: "localhost:3000" }), development)).toBeUndefined();
});

it.each([
  { key: "sk_test_example", mode: undefined, available: false },
  { key: "sk_test_example", mode: "postmark", available: true },
  { key: "sk_live_example", mode: undefined, available: true },
])("requires opt-in only on test keys ($key, $mode)", ({ key, mode, available }) => {
  const env = getServerEnv({ ...deployed, ...seal.env, CLERK_SECRET_KEY: key, EMAIL_TRANSPORT: mode, CLIENT_IP_SOURCE: "cloudflare-tunnel" });
  expect(signingEmailAvailable(env)).toBe(available);
  expect(developmentMailboxEnabled(env, new URL(env.APP_BASE_URL).host)).toBe(false);
});

it.each([
  { DEV_PREVIEW_ORIGIN: preview, APP_BASE_URL: preview },
  { APP_BASE_URL: development.APP_BASE_URL },
  { POSTMARK_SERVER_TOKEN: undefined },
  { POSTMARK_FROM_EMAIL: undefined },
  { POSTMARK_SERVER_TOKEN: undefined, POSTMARK_FROM_EMAIL: undefined },
])("requires HTTPS, both Postmark variables and no preview to enable Postmark (%j)", (override) => {
  expect(signingEmailAvailable({ ...getServerEnv(deployed), ...override })).toBe(false);
});

it.each([development, configured])("disables the mailbox when a Postmark token is present ($APP_BASE_URL)", (env) => {
  const withToken = { ...getServerEnv(env), POSTMARK_SERVER_TOKEN: "test-placeholder" };
  expect(developmentMailboxEnabled(withToken, new URL(env.APP_BASE_URL).host)).toBe(false);
  expect(signingEmailAvailable(withToken)).toBe(false);
});

it("serves the explicitly enabled deployment mailbox only for APP_BASE_URL's Host", () => {
  const env = getServerEnv({ ...deployed, EMAIL_TRANSPORT: "mailbox" });
  expect(developmentMailboxEnabled(env, "dev.example.test")).toBe(true);
  expect(developmentMailboxEnabled(env, "other.example.test")).toBe(false);
  expect(developmentMailboxEnabled(env, null)).toBe(false);
});

it("fails closed on both mailbox modes when DEV_SUPABASE_HOST is unset or mismatched", () => {
  const implicitUnset = getServerEnv({ ...development, DEV_SUPABASE_HOST: undefined });
  expect(developmentMailboxEnabled(implicitUnset, "localhost:3000")).toBe(false);
  expect(signingEmailAvailable(implicitUnset)).toBe(false);

  const implicitMismatch = getServerEnv({ ...development, DEV_SUPABASE_HOST: "other-project.supabase.co" });
  expect(developmentMailboxEnabled(implicitMismatch, "localhost:3000")).toBe(false);
  expect(signingEmailAvailable(implicitMismatch)).toBe(false);

  expect(validateServerEnv({ ...deployed, DEV_SUPABASE_HOST: undefined, EMAIL_TRANSPORT: "mailbox" }).ok).toBe(false);
  const forgedExplicit = { ...getServerEnv(deployed), DEV_SUPABASE_HOST: undefined, EMAIL_TRANSPORT: "mailbox" as const };
  expect(developmentMailboxEnabled(forgedExplicit, "dev.example.test")).toBe(false);
});

it("refuses implicit and explicit mailbox when RAILWAY_ENVIRONMENT_NAME=production even with test keys and localhost", () => {
  for (const devHost of [undefined, development.DEV_SUPABASE_HOST]) {
    const prodWithTestKeys = getServerEnv({
      ...development,
      ...seal.env,
      DEV_SUPABASE_HOST: devHost,
      RAILWAY_ENVIRONMENT_NAME: "production",
      CLIENT_IP_SOURCE: "cloudflare-tunnel",
      EMAIL_TRANSPORT: undefined,
      POSTMARK_SERVER_TOKEN: undefined,
      POSTMARK_FROM_EMAIL: undefined,
    });
    expect(prodWithTestKeys.RAILWAY_ENVIRONMENT_NAME).toBe("production");
    expect(developmentMailboxEnabled(prodWithTestKeys, "localhost:3000")).toBe(false);
    expect(signingEmailAvailable(prodWithTestKeys)).toBe(false);
    expect(developmentMailboxEnabled({ ...prodWithTestKeys, EMAIL_TRANSPORT: "mailbox" }, "localhost:3000")).toBe(false);
  }

  // Production with today's variables (DEV_SUPABASE_HOST unset, live Clerk keys, Postmark set) still selects Postmark.
  const prodLive = getServerEnv({
    ...deployed,
    ...seal.env,
    APP_BASE_URL: "https://inwitness.app",
    DEV_SUPABASE_HOST: undefined,
    RAILWAY_ENVIRONMENT_NAME: "production",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example",
    CLERK_SECRET_KEY: "sk_live_example",
    CLIENT_IP_SOURCE: "cloudflare-tunnel",
    EMAIL_TRANSPORT: undefined,
  });
  expect(developmentMailboxEnabled(prodLive, "inwitness.app")).toBe(false);
  expect(signingEmailAvailable(prodLive)).toBe(true);
});

it("allows the exact configured tunnel in explicit mailbox mode even with Postmark configured", () => {
  const env = { ...configured, ...postmark, EMAIL_TRANSPORT: "mailbox" };
  expect(previewRequestOrigin(previewHeaders(), env)).toBe(preview);
  expect(previewRequestOrigin(previewHeaders("other.trycloudflare.com"), env)).toBeNull();
});

it("accepts mutations from the configured preview and refuses cross-site and unconfigured ones", () => {
  stubConfig(configured);
  const valid = previewHeaders();
  expect(() => requireMutationOrigin(valid)).not.toThrow();
  valid.delete("sec-fetch-site");
  expect(() => requireMutationOrigin(valid)).not.toThrow();
  valid.set("sec-fetch-site", "cross-site");
  expect(() => requireMutationOrigin(valid)).toThrow();
  expect(() => requireMutationOrigin(previewHeaders(previewHost, "https://other.trycloudflare.com"))).toThrow();
  expect(() => requireMutationOrigin(previewHeaders("localhost:3000"))).toThrow();
  vi.stubEnv("DEV_PREVIEW_ORIGIN", undefined);
  expect(() => requireMutationOrigin(previewHeaders())).toThrow();
});

it("passes the exact preview party and strict CSP to Clerk only for the configured tunnel host", async () => {
  stubConfig(configured);
  const event = {} as NextFetchEvent;
  const signIn = new NextRequest(preview + "/sign-in", { headers: previewHeaders() });
  expect((await proxy(signIn, event))?.status).toBe(200);
  expect(clerkMiddleware).toHaveBeenLastCalledWith(expect.objectContaining({
    authorizedParties: [preview],
    contentSecurityPolicy: { strict: true, directives: expect.objectContaining({ "worker-src": ["'self'"] }) },
  }));
  const wrongHost = new NextRequest(preview + "/sign-in", { headers: previewHeaders("other.trycloudflare.com") });
  expect((await proxy(wrongHost, event))?.status).toBe(404);
  vi.stubEnv("DEV_PREVIEW_ORIGIN", undefined);
  expect((await proxy(signIn, event))?.status).toBe(404);
});

it("configures Clerk's Storage connect-src with the normalized Supabase origin", async () => {
  const rawEnv = { ...development, SUPABASE_URL: "\u00a0 https://storage.example.test \u00a0" };
  stubConfig(rawEnv);
  vi.resetModules();
  const { default: freshProxy } = await import("@/proxy");
  await freshProxy(new NextRequest(development.APP_BASE_URL + "/agreements"), {} as NextFetchEvent);
  expect(clerkMiddleware).toHaveBeenLastCalledWith(expect.objectContaining({
    contentSecurityPolicy: expect.objectContaining({
      directives: expect.objectContaining({ "connect-src": [new URL(getServerEnv(rawEnv).SUPABASE_URL).origin] }),
    }),
  }));
});
