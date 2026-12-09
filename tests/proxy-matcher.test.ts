// @vitest-environment node
import { readdirSync } from "node:fs";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import proxy, { config } from "@/proxy";

const clerkHandler = vi.hoisted(() => vi.fn(async () => NextResponse.next()));
vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: () => clerkHandler }));

function runsProxy(url: string) {
  return unstable_doesMiddlewareMatch({ config, url });
}

describe("proxy matcher", () => {
  beforeEach(() => {
    clerkHandler.mockClear();
  });

  it("leaves MCP authentication, discovery and the domain challenge to the route handlers", () => {
    for (const path of ["/mcp", "/mcp/", "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/.well-known/openai-apps-challenge"]) {
      expect(runsProxy(path), path).toBe(false);
    }
  });

  it("keeps the landing pictures and other public assets out of Clerk", () => {
    const pictures = readdirSync("public/guide-pictures").map((file) => `/guide-pictures/${file}`);
    for (const path of ["/landing/pic-01-hero-light@2x.webp", "/samples/certificate-preview.webp",
      "/brand/inwitness-mark.svg", ...pictures]) {
      expect(runsProxy(path), path).toBe(false);
    }
  });

  it("still runs pages through the proxy", () => {
    for (const path of ["/", "/privacy", "/agreements", "/sign/abc", "/try", "/try/", "/brand",
      "/guides", "/guides/send-an-agreement-for-signature"]) {
      expect(runsProxy(path), path).toBe(true);
    }
  });

  it.each([
    "/guides/unknown.webp", "/guides/nested/unknown.webp", "/guide-pictures/x.html", "/guide-pictures/unknown.webp",
    "/guide-pictures/unknown-light.webp", "/guide-pictures/nested/send-upload-light.webp", "/guide-pictures/send-upload-light@3x.webp",
  ])("runs %s through the proxy", (path) => {
    expect(runsProxy(path)).toBe(true);
  });

  it("routes /try and /try/ to the demo CSP without running Clerk middleware", async () => {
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
