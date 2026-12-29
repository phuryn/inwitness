// @vitest-environment node
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { NodeNextRequest } from "next/dist/server/base-http/node";
import { ignoreLoggingIncomingRequests } from "next/dist/server/dev/log-requests";
import { expect, it, vi } from "vitest";
import nextConfig from "../next.config";

it("omits signing, download and report token paths from incoming request logs", () => {
  function isIgnored(url: string) {
    const request = new IncomingMessage(new Socket());
    request.method = "GET";
    request.url = url;
    return ignoreLoggingIncomingRequests(new NodeNextRequest(request), nextConfig.logging || undefined);
  }
  expect(isIgnored("/sign/test-token/pdf")).toBe(true);
  expect(isIgnored("/download/test-token")).toBe(true);
  expect(isIgnored("/report/test-token")).toBe(true);
  expect(isIgnored("/api/documents/test-id")).toBe(false);
});

it.each(["production", "development"])("only sends the one-year HSTS policy in production (%s)", async (mode) => {
  vi.stubEnv("NODE_ENV", mode);
  try {
    const headers = await nextConfig.headers?.();
    const site = headers?.find(({ source }) => source === "/:path*");
    const hsts = site?.headers.filter(({ key }) => key === "Strict-Transport-Security");
    expect(hsts).toEqual(mode === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []);
  } finally { vi.unstubAllEnvs(); }
});

it("sends no referrer and forbids caching for all personal link routes", async () => {
  const rules = await nextConfig.headers!();
  for (const source of ["/sign/:path*", "/report/:path*", "/download/:path*"]) {
    expect(rules.find((rule) => rule.source === source)?.headers).toEqual(expect.arrayContaining([
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Cache-Control", value: "private, no-store" },
    ]));
  }
});
