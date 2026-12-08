// @vitest-environment node
import { createRailwayContext, project } from "railway/iac";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import railway from "../.railway/railway";

const fixtureRepo = "example-org/inwitness";

beforeEach(() => {
  vi.stubEnv("RAILWAY_SOURCE_REPO", fixtureRepo);
  vi.stubEnv("INGRESS", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([
  ["development", "us-west2", ["gotenberg", "web", "drain-email"]],
  ["production", "europe-west4-drams3a", ["gotenberg", "web", "drain-email"]],
])("places all %s services in %s", async (environmentName, region, names) => {
  const definition = await railway(createRailwayContext({ environmentName }), project);
  expect(definition.resources).toMatchObject(names.map((name) => ({
    name, deploy: { multiRegionConfig: { [region]: { numReplicas: 1 } } },
  })));
  expect(definition.resources?.flat().map((resource) =>
    resource.type === "service" ? Object.keys(resource.deploy?.multiRegionConfig ?? {}) : null,
  )).toEqual(names.map(() => [region]));
});

it("adds the always-restarted Cloudflare Tunnel connector only with explicit tunnel ingress", async () => {
  const find = async (environmentName: string) => (await railway(createRailwayContext({ environmentName }), project))
    .resources?.flat().find((resource) => resource.name === "cloudflared");
  expect(await find("development")).toBeUndefined();
  expect(await find("production")).toBeUndefined();
  vi.stubEnv("INGRESS", "cloudflare-tunnel");
  expect(await find("production")).toMatchObject({
    deploy: { startCommand: "cloudflared tunnel --no-autoupdate run", restartPolicyType: "ALWAYS" },
  });
});

it("rejects an unknown Railway environment", async () => {
  await expect(async () => railway(createRailwayContext({ environmentName: "preview" }), project))
    .rejects.toThrow("Unsupported Railway environment: preview");
});

it.each([undefined, "", "   ", "inwitness", "https://github.com/example-org/inwitness"])(
  "refuses Railway IaC evaluation when RAILWAY_SOURCE_REPO is unset or malformed (%j)",
  async (value) => {
    vi.stubEnv("RAILWAY_SOURCE_REPO", value);
    await expect(async () => railway(createRailwayContext({ environmentName: "development" }), project))
      .rejects.toThrow(/RAILWAY_SOURCE_REPO/);
  },
);

it("points Railway deployments at the dependency-free readiness route", async () => {
  const definition = await railway(createRailwayContext({ environmentName: "development" }), project);
  expect(definition.resources?.flat().find((resource) => resource.name === "web"))
    .toMatchObject({ deploy: { healthcheckPath: "/ready" } });
});

it.each([
  ["development", "main"],
  ["production", "production"],
])("deploys %s web from the configured repo and %s branch", async (environmentName, branch) => {
  const definition = await railway(createRailwayContext({ environmentName }), project);
  const serialized = JSON.stringify(definition.resources?.flat().find((resource) => resource.name === "web"));
  expect(serialized).toContain(`"branch":"${branch}"`);
  expect(serialized).toContain(fixtureRepo);
});
