import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runClientAction } from "@/lib/actions/client";
import { extractNonceFromCsp, hasClerkSessionCookie } from "@/lib/auth/csp";

const ROOT_DIR = path.resolve(__dirname, "..");

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("Front door, session seam, and Supabase boundary source guards", () => {
  it("keeps /, legal pages, /sign/*, and root layout free of session reads and <Show>", () => {
    const publicFiles = [
      path.join(ROOT_DIR, "src", "app", "layout.tsx"),
      path.join(ROOT_DIR, "src", "app", "page.tsx"),
      path.join(ROOT_DIR, "src", "app", "Landing.tsx"),
      ...walkFiles(path.join(ROOT_DIR, "src", "app", "privacy"), [".ts", ".tsx"]),
      ...walkFiles(path.join(ROOT_DIR, "src", "app", "terms"), [".ts", ".tsx"]),
      ...walkFiles(path.join(ROOT_DIR, "src", "app", "sign"), [".ts", ".tsx"]),
      ...["dpa", "sub-processors", "report", "how-signing-works", "download", "sign-in", "sign-up", "support", "guides",
        "try", "for-signers", "the-law", "pricing"]
        .flatMap((route) => walkFiles(path.join(ROOT_DIR, "src", "app", route), [".ts", ".tsx"])),
      path.join(ROOT_DIR, "src", "components", "shell", "PublicShell.tsx"),
      path.join(ROOT_DIR, "src", "components", "shell", "PublicHeader.tsx"),
      path.join(ROOT_DIR, "src", "components", "shell", "LegalPage.tsx"),
      path.join(ROOT_DIR, "src", "components", "shell", "SiteFooter.tsx"),
      path.join(ROOT_DIR, "src", "components", "auth", "AuthChrome.tsx"),
      path.join(ROOT_DIR, "src", "components", "shell", "MemberHomeButton.tsx"),
      path.join(ROOT_DIR, "src", "components", "auth", "ClerkNonceProvider.tsx"),
    ];

    for (const file of publicFiles) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(ROOT_DIR, file);
      expect(content, `${rel} imports @clerk/nextjs/server`).not.toContain(
        "@clerk/nextjs/server"
      );
      expect(content, `${rel} imports session seam`).not.toContain(
        "@/lib/auth/session"
      );
      expect(content, `${rel} calls auth()`).not.toMatch(/\bauth\s*\(/);
      expect(content, `${rel} calls a member session guard`).not.toMatch(/\b(?:verifySession|requireMemberPage|requireCurrentWorkspace)\s*\(/);
      expect(content, `${rel} calls currentUser()`).not.toMatch(
        /\bcurrentUser\s*\(/
      );
      expect(content, `${rel} renders <Show>`).not.toMatch(/<Show\b/);
    }
  });

  it("never passes dynamic to <ClerkProvider> and never uses deleted <SignedIn>/<SignedOut>", () => {
    const srcFiles = walkFiles(path.join(ROOT_DIR, "src"), [".ts", ".tsx"]);
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(ROOT_DIR, file);
      expect(content, `${rel} passes dynamic to ClerkProvider`).not.toMatch(
        /<ClerkProvider[^>]*\bdynamic\b/
      );
      expect(content, `${rel} uses deleted <SignedIn>`).not.toMatch(
        /<SignedIn\b/
      );
      expect(content, `${rel} uses deleted <SignedOut>`).not.toMatch(
        /<SignedOut\b/
      );
    }
  });

  it("restricts @clerk/nextjs/server session reads to SessionVerifier and bare proxy.ts", () => {
    const srcFiles = walkFiles(path.join(ROOT_DIR, "src"), [".ts", ".tsx"]);
    const allowedClerkServerFiles = new Set([
      path.normalize(path.join(ROOT_DIR, "src", "proxy.ts")),
      path.normalize(path.join(ROOT_DIR, "src", "lib", "auth", "session.ts")),
    ]);

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      const norm = path.normalize(file);
      if (content.includes("@clerk/nextjs/server")) {
        expect(
          allowedClerkServerFiles.has(norm),
          `Unexpected @clerk/nextjs/server import in ${path.relative(ROOT_DIR, file)}`
        ).toBe(true);
      }
    }

    const proxyContent = fs.readFileSync(
      path.join(ROOT_DIR, "src", "proxy.ts"),
      "utf8"
    );
    expect(proxyContent).not.toContain("createRouteMatcher");
    expect(proxyContent).toContain("contentSecurityPolicy");
    expect(proxyContent).toContain("strict: true");

    // Nonce-based strict CSP requires dynamic rendering (PPR/cacheComponents strips nonces from static shell scripts).
    const nextConfigContent = fs.readFileSync(
      path.join(ROOT_DIR, "next.config.ts"),
      "utf8"
    );
    expect(nextConfigContent).not.toMatch(/\bcacheComponents\s*:\s*true\b/);
    const rootLayoutContent = fs.readFileSync(
      path.join(ROOT_DIR, "src", "app", "layout.tsx"),
      "utf8"
    );
    expect(rootLayoutContent).toMatch(
      /export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/
    );
  });

  it("confines @supabase/supabase-js to one server-only module with zero browser Supabase keys", () => {
    const srcFiles = walkFiles(path.join(ROOT_DIR, "src"), [".ts", ".tsx"]);
    const allowedSupabaseFile = path.normalize(
      path.join(ROOT_DIR, "src", "lib", "supabase", "server.ts")
    );

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(ROOT_DIR, file);
      expect(content, `${rel} uses @supabase/ssr`).not.toContain(
        "@supabase/ssr"
      );
      expect(content, `${rel} reads SUPABASE_PUBLISHABLE_KEY`).not.toContain(
        "SUPABASE_PUBLISHABLE_KEY"
      );
      if (content.includes("@supabase/supabase-js")) {
        expect(
          path.normalize(file),
          `Unexpected @supabase/supabase-js import in ${rel}`
        ).toBe(allowedSupabaseFile);
        expect(content).toContain('import "server-only"');
      }
    }
  });
});

describe("Front-door cookie parser and CSP nonce extractor", () => {
  it("detects plain and suffixed __client_uat cookies cleanly", () => {
    expect(hasClerkSessionCookie(undefined)).toBe(false);
    expect(hasClerkSessionCookie("")).toBe(false);
    expect(hasClerkSessionCookie("inwitness-theme=dark")).toBe(false);
    expect(hasClerkSessionCookie("__client_uat=0")).toBe(false);
    expect(hasClerkSessionCookie("__client_uat=")).toBe(false);
    expect(hasClerkSessionCookie("__client_uat_abc123=0")).toBe(false);
    expect(hasClerkSessionCookie("__client_uat_abc123=")).toBe(false);
    expect(hasClerkSessionCookie("__client_uat=1733190000")).toBe(true);
    expect(
      hasClerkSessionCookie(
        "inwitness-theme=light; __client_uat_AbC123=1733190000"
      )
    ).toBe(true);
    expect(
      hasClerkSessionCookie("__client_uat=0; __client_uat_x9y8=1733190001")
    ).toBe(true);
  });

  it("extracts CSP nonce from script-src or falls back to default-src, rejecting unsafe chars", () => {
    expect(
      extractNonceFromCsp(
        "default-src 'self'; script-src 'self' 'nonce-abc123XYZ==' 'strict-dynamic'"
      )
    ).toBe("abc123XYZ==");
    expect(
      extractNonceFromCsp("default-src 'self' 'nonce-fallbackNonce1'")
    ).toBe("fallbackNonce1");
    expect(extractNonceFromCsp("default-src 'self'")).toBeUndefined();
    expect(extractNonceFromCsp(null)).toBeUndefined();
    expect(
      extractNonceFromCsp("script-src 'nonce-bad<script>'")
    ).toBeUndefined();
  });

  it("wraps Server Action calls so rejected calls become structured errors", async () => {
    const ok = await runClientAction(
      async () => ({ ok: true as const, data: 42 }),
      "Fallback"
    );
    expect(ok).toEqual({ ok: true, data: 42 });

    const failed = await runClientAction(async () => {
      throw new Error("An unexpected response was received from the server");
    }, "Action failed.");
    expect(failed).toEqual({ ok: false, error: "Action failed." });
  });
});
