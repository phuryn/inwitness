// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { checkSignerIps, logSignerResponse, redactBearerUrls, reportLookFailure } from "../scripts/signing-smoke-checks.mjs";

afterEach(() => vi.restoreAllMocks());

it("pins the production origin and limits smoke cleanup to the IDs returned by creation", () => {
  const source = readFileSync(new URL("../scripts/flow-prod-smoke.mjs", import.meta.url), "utf8");
  expect.soft(source).toContain("const base = new URL(requestedBase).origin");
  expect.soft(source).toContain('if (base !== "https://inwitness.app")');
  expect.soft(source.indexOf('if (base !== "https://inwitness.app")')).toBeLessThan(source.indexOf("chromium.launch"));
  expect.soft(source).toContain("password: randomBytes(32)");
  expect.soft(source).not.toContain("/users?email_address=");
  expect.soft(source).not.toContain("/organization_memberships");
  expect.soft(source).toContain("clerk_org_id=eq.${createdOrganizationId}");
  expect.soft(source).toContain("/users/${createdUserId}");
  expect.soft(source).toContain("/organizations/${createdOrganizationId}");
});
it("redacts signing paths and bearer URLs before shortening diagnostics", () => {
  const fixture = "Failed at /sign/first-token/pdf and https://example.test/sign/second-token?token=third-token, /download/fourth-token, and https://example.test/go?access_token=fifth-token";
  expect(redactBearerUrls(fixture)).toBe(
    "Failed at /sign/…/pdf and https://example.test/sign/…?token=…, /download/…, and https://example.test/go?access_token=…",
  );
  const long = "x".repeat(150) + " /sign/sensitive-tail";
  expect(redactBearerUrls(long).slice(0, 160)).toBe("x".repeat(150) + " /sign/…");
  expect(redactBearerUrls("redirect=https%3A%2F%2Fexample.test%2Fsign%2Ftoken-value%2Fpdf%3Ftoken%3Dother-value"))
    .toBe("redirect=https%3A%2F%2Fexample.test%2Fsign%2F…%2Fpdf%3Ftoken%3D…");
});

it("redacts a Clerk sign-in ticket from smoke diagnostics", () => {
  expect(redactBearerUrls("/sign-in?__clerk_ticket=fixture-credential")).toBe("/sign-in?__clerk_ticket=…");
});

it.each(["flow-p3-look.mjs", "flow-b3-look.mjs"])("redacts error and console output in %s", (script) => {
  const source = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");
  expect(source.match(/errors\.push\("(?:sender|signer): " \+ redactBearerUrls\(m\.text\(\)\)\.slice/g)).toHaveLength(2);
  expect(source).toContain("reportLookFailure(error);");
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const exitCode = process.exitCode;
  try {
    reportLookFailure(new Error('page.goto: failed at "https://app.example.test/sign/token-fixture/pdf"'));
    expect(log).toHaveBeenCalledExactlyOnceWith("failed:", 'page.goto: failed at "https://app.example.test/sign/…/pdf"');
    expect(process.exitCode).toBe(1);
  } finally { process.exitCode = exitCode; }
});

it("logs the signer response status, host and a fixed route label", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  logSignerResponse({
    status: () => 404,
    url: () => "https://app.example.test/sign/token-must-stay-out-of-logs",
    headers: () => ({ server: "edge" }),
  });
  expect(log).toHaveBeenCalledExactlyOnceWith("signer response", 404, "app.example.test", "signing");
});

const forged = ["203.0.113.9", "203.0.113.10"];
const consent = { kind: "consented", ip: "192.0.2.1" };
const sign = { kind: "signed", ip: "2001:db8::1" };

it.each([
  { events: [], reason: "missing" },
  { events: [consent], reason: "missing" },
  { events: [consent, { ...sign, ip: null }], reason: "missing" },
  { events: [{ ...consent, ip: forged[0] }, sign], reason: "forged" },
  { events: [consent, { ...sign, ip: forged[1] }], reason: "forged" },
])("fails for $reason signing IP evidence ($events)", ({ events, reason }) => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  expect(() => checkSignerIps(events, forged)).toThrow(reason);
});

it("accepts valid IP evidence for both signing events", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  expect(() => checkSignerIps([consent, sign], forged)).not.toThrow();
});
