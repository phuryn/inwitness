import { createServer } from "node:http";
import { once } from "node:events";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { makeSealTestIdentity } from "../fixtures/seal-test-ca.mjs";
import { assertHealthIntegrationTarget } from "../../scripts/target-pins.mjs";
import { loadTestEnvOnce } from "./db-client";

let mode: "ready" | "hung" = "ready";
let probes = 0;
const converter = createServer((request, response) => {
  if (request.method !== "HEAD" || request.url !== "/health") {
    response.writeHead(404).end();
    return;
  }
  probes += 1;
  if (mode === "ready") response.writeHead(200, { "x-private-diagnostic": "fixture upstream detail" }).end();
});

beforeAll(async () => {
  loadTestEnvOnce();
  assertHealthIntegrationTarget(process.env);
  const { env } = await makeSealTestIdentity();
  await once(converter.listen(0, "127.0.0.1"), "listening");
  const address = converter.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback port.");
  for (const [name, value] of Object.entries({
    ...env, GOTENBERG_URL: `http://127.0.0.1:${address.port}`,
    GOTENBERG_USERNAME: "fixture-user", GOTENBERG_PASSWORD: "fixture-password",
  })) vi.stubEnv(name, value);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (!converter.listening) return;
  const closed = once(converter, "close");
  converter.close();
  converter.closeAllConnections();
  await closed;
});

it.each(["ready", "hung"] as const)("reports private storage and a %s converter over real HTTP", async (state) => {
  vi.resetModules();
  const { GET: health } = await import("@/app/health/route");
  mode = state;
  const before = probes;
  const start = performance.now();
  const response = await health();
  expect(probes).toBe(before + 1);
  expect(performance.now() - start).toBeLessThan(4_000);
  const ok = state === "ready";
  expect(response.status).toBe(ok ? 200 : 503);
  expect(response.headers.get("x-private-diagnostic")).toBeNull();
  expect(await response.json()).toStrictEqual({
    ok, database: { ok: true }, email: { ok: true, oldestDueAgeSeconds: null }, seal: { ok: true },
    storage: { ok: true }, conversion: { ok },
  });
});
