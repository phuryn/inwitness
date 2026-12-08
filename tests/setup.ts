import fs from "node:fs";
import path from "node:path";
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

vi.mock("server-only", () => ({}));

// In jsdom tests, serve static local `/samples/...` and `/fonts/...` assets from `public/`
// so repository `getDocumentBytes` calls mirror browser behavior without touching production code.
if (typeof window !== "undefined") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.pathname
          : input.url;
    if (url.startsWith("/samples/") || url.startsWith("/fonts/")) {
      const filePath = path.join(process.cwd(), "public", url.slice(1));
      if (fs.existsSync(filePath)) {
        const bytes = fs.readFileSync(filePath);
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            "content-type": url.endsWith(".pdf")
              ? "application/pdf"
              : "font/ttf",
          },
        });
      }
      return new Response(null, { status: 404 });
    }
    return originalFetch(input, init);
  }) as typeof fetch;
}

afterEach(() => {
  cleanup();
});
