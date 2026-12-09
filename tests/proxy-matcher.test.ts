// @vitest-environment node
import { readFileSync } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clerkHandler = vi.fn(async () => NextResponse.next());
vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: () => clerkHandler }));

// The first matcher decides which page and asset requests run through Clerk's middleware.
const source = readFileSync("src/proxy.ts", "utf8");
const start = source.indexOf("matcher: [");
const open = source.indexOf('"', start);
const close = source.indexOf('",', open);
const literal = source.slice(open, close + 1);
const pattern = new RegExp("^" + (JSON.parse(literal) as string) + "$");

describe("proxy matcher", () => {
  beforeEach(() => {
    clerkHandler.mockClear();
  });

  it("leaves MCP bearer authentication and public OAuth discovery to the route handlers", () => {
    for (const path of ["/mcp", "/mcp/", "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"]) {
      expect(pattern.test(path), path).toBe(false);
    }
  });

  it("keeps the landing pictures and other public assets out of Clerk", () => {
    for (const path of ["/landing/pic-01-hero-light@2x.webp", "/guides/send-upload-light@2x.webp", "/samples/certificate-preview.webp", "/brand/inwitness-mark.svg"]) {
      expect(pattern.test(path), path).toBe(false);
    }
  });

  it("still runs pages through the proxy", () => {
    for (const path of ["/", "/privacy", "/agreements", "/sign/abc", "/try", "/try/", "/brand", "/guides", "/guides/send-an-agreement-for-signature"]) {
      expect(pattern.test(path), path).toBe(true);
    }
  });

  it("routes /try and /try/ to the demo CSP without running Clerk middleware", async () => {
    const { default: proxy } = await import("@/proxy");
    for (const path of ["/try", "/try/"]) {
      const request = new NextRequest(`https://inwitness.app${path}`, { headers: { Host: "inwitness.app" } });
      const response = await proxy(request, {} as Parameters<typeof proxy>[1]);
      expect(response.headers.get("content-security-policy"), path).toContain("connect-src 'self'");
      expect(clerkHandler, path).not.toHaveBeenCalled();
    }
    const privacy = new NextRequest("https://inwitness.app/privacy", { headers: { Host: "inwitness.app" } });
    await proxy(privacy, {} as Parameters<typeof proxy>[1]);
    expect(clerkHandler).toHaveBeenCalledTimes(1);
  });
});
