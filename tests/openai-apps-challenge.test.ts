// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/.well-known/openai-apps-challenge/route";

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, ""])("returns an uncached 404 when the verification value is %s", async (value) => {
  vi.stubEnv("OPENAI_APPS_CHALLENGE", value);
  const response = GET();
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
});

it("returns the exact verification bytes as uncached plain text", async () => {
  const value = "  domain-proof_é\r\n";
  vi.stubEnv("OPENAI_APPS_CHALLENGE", value);
  const response = GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(value, "utf8"));
});
