import type { NextConfig } from "next";
import { assertValidBuildEnv } from "./src/lib/env";

assertValidBuildEnv(process.env);

/**
 * `cacheComponents` (Partial Prerendering) stays off because PPR prerenders
 * static HTML shells whose `<script>` tags carry no per-request CSP nonce,
 * which Clerk's strict nonce CSP blocks (Next.js CSP guide § Static vs Dynamic
 * Rendering with CSP). Every HTML route renders dynamically per request via
 * `export const dynamic = "force-dynamic"` in `src/app/layout.tsx`.
 */
const nextConfig: NextConfig = {
  // Serve canonical and robots metadata in the initial head for every crawler.
  htmlLimitedBots: /.*/,
  experimental: { proxyClientMaxBodySize: "26mb" },
  serverExternalPackages: ["@napi-rs/canvas", "pdfjs-dist"],
  logging: { incomingRequests: { ignore: [/^\/sign\//, /^\/download\//, /^\/report\//, /^\/mcp(?:[/?]|$)/] } },
  outputFileTracingIncludes: {
    "/*": ["./src/fonts/**/*", "./design/logo/logo.svg"],
    "/agreements": ["./public/samples/sample-practice-agreement.pdf"],
    "/brand": ["./design/tokens.css", "./public/brand/inwitness-logo*.svg", "./public/brand/inwitness-brand-kit.zip"],
  },
  async headers() {
    return [
      ...["/fonts/v1/:file*", "/pdf-worker/:version/pdf.worker.min.mjs"].map((source) => ({
        source,
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      })),
      {
        source: "/:path*",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          ...(process.env.NODE_ENV === "production"
            ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
            : []),
        ],
      },
      {
        source: "/download/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        source: "/report/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
    ];
  },
};

export default nextConfig;
