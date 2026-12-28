import { clerkMiddleware, type ClerkMiddlewareOptions } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { previewRequestOrigin } from "@/lib/development-preview";
import { getSupabaseOrigin } from "@/lib/env";
import { isProductionSite } from "@/lib/public-metadata";
import { publicLinkKind } from "@/lib/auth/csp";

/**
 * Bare Clerk proxy: attaches session metadata and writes the per-request strict
 * nonce CSP header. Protects nothing by path — every protected page and action
 * enforces authorization itself through SessionVerifier and the three guards.
 */
const storageOrigin = getSupabaseOrigin();
const clerkOptions = {
  contentSecurityPolicy: {
    strict: true,
    directives: {
      "frame-ancestors": ["'none'"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "img-src": ["'self'", "data:", "https://img.clerk.com"],
      "worker-src": ["'self'"],
      ...(storageOrigin ? { "connect-src": [storageOrigin] } : {}),
    },
  },
} satisfies ClerkMiddlewareOptions;

const withClerk = clerkMiddleware(clerkOptions);

function publicResponse(request: NextRequest, kind: "demo" | "sign" | "download" | "report") {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const evalSource = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${evalSource}`,
    "style-src 'self' 'unsafe-inline'",
    kind === "demo" ? "img-src 'self' data:" : "img-src 'self' data: https://img.clerk.com",
    kind === "sign" && storageOrigin ? `connect-src 'self' ${storageOrigin}` : "connect-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    kind === "report" ? "form-action 'self'" : "form-action 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export default async function proxy(request: NextRequest, event: NextFetchEvent) {
  const preview = previewRequestOrigin(request.headers);
  const link = publicLinkKind(request.nextUrl.pathname);
  const response = (preview === null ? new Response("Not found.", { status: 404 })
    : link ? publicResponse(request, link)
    : preview === undefined ? await withClerk(request, event)
    : await clerkMiddleware({ ...clerkOptions, authorizedParties: [preview] })(request, event)) ?? NextResponse.next();
  if (!isProductionSite()) response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

export const config = {
  matcher: [
    "/((?!(?:health|ready|mcp|robots\\.txt|sitemap\\.xml)/?$|\\.well-known(?:/|$)|api/(?:internal/(?:drain-email|agreement-schedule)|webhooks/postmark)/?$|_next(?:/|$)|(?:favicon\\.ico|icon\\.svg|apple-icon\\.png|social-image\\.png)$|films/inwitness-demo(?:\\.mp4|-poster\\.jpg|\\.en\\.vtt)$|guide-pictures/(?:(?:send-(?:upload|people|fields|review)|people-(?:order|invitation)|template-(?:roles|fields|use)|track-(?:follow-up|replace)|download-(?:files|email|certificate)|connect-(?:workspace|progress))(?:-mobile)?|(?:template-roles|connect-progress)-thumbnail)-(?:light|dark)(?:@2x)?\\.webp$|pdf-worker/[^/]+/(?:cmaps/[^/]+\\.bcmap|standard_fonts/[^/]+\\.pfb)$|(?:brand|fonts|landing|pdf-worker|samples)/[^?]*\\.(?:html?|css|js|mjs|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|pdf)$).*)",
    "/api((?!/(?:internal/(?:drain-email|agreement-schedule)|webhooks/postmark)/?$).*)",
    "/trpc(.*)",
  ],
};
