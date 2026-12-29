import type { NextConfig } from "next";
import { assertValidBuildEnv } from "./src/lib/env";

assertValidBuildEnv(process.env);

// The upload check runs as its own process, so none of its files are bundled.
// PDF.js also loads its Node worker and binary assets dynamically.
const pdfCheckFiles = [
  "./src/lib/pdf/check-upload.mjs", "./src/lib/pdf/freeze.ts", "./src/lib/pdf/pdfjs-server-options.mjs",
  "./src/lib/pdf/page-fonts.mjs", "./src/lib/pdf/page-images.mjs",
  "./node_modules/pdf-lib/**/*.{js,json}", "./node_modules/@pdf-lib/{standard-fonts,upng}/**/*.{js,json}",
  "./node_modules/pako/**/*.{js,json}",
  "./node_modules/pdfjs-dist/package.json", "./node_modules/pdfjs-dist/legacy/build/{pdf,pdf.worker}.mjs",
  "./node_modules/pdfjs-dist/cmaps/*.bcmap", "./node_modules/pdfjs-dist/standard_fonts/*",
  "./node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm",
];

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
    "/api/documents": pdfCheckFiles,
    "/api/documents/finalize": pdfCheckFiles,
    "/api/library": pdfCheckFiles,
    "/agreements": ["./public/samples/sample-practice-agreement.pdf", ...pdfCheckFiles],
    "/brand": ["./design/tokens.css", "./public/brand/inwitness-logo*.svg", "./public/brand/inwitness-brand-kit.zip"],
  },
  async headers() {
    return [
      ...["/fonts/v1/:file*", "/pdf-worker/:version/:file+"].map((source) => ({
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
