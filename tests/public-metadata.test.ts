// @vitest-environment node
import type { Metadata, MetadataRoute } from "next";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { guidePath, guides, guidesIndex } from "@/lib/guides";

vi.mock("@clerk/nextjs/server", () => ({ clerkMiddleware: () => async () => NextResponse.next() }));

const production = "https://inwitness.app";
const development = "https://preview.example.test";
const urls = [
  "/", "/privacy", "/terms", "/dpa", "/how-signing-works", "/try", "/support", "/brand",
  "/for-signers", "/the-law", "/pricing", "/sub-processors", guidesIndex.path,
  ...guides.map(({ slug }) => guidePath(slug)),
];
const tokenPages = [
  "/src/app/sign/[token]/page.tsx",
  "/src/app/download/[token]/files/page.tsx",
  "/src/app/report/[token]/page.tsx",
];
const pages = import.meta.glob<{ metadata: Metadata }>("/src/app/**/page.tsx");
const crawlerRoutes = import.meta.glob<{ default: () => MetadataRoute.Robots | MetadataRoute.Sitemap }>([
  "/src/app/robots.ts", "/src/app/sitemap.ts",
]);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

function configure(baseUrl: string) {
  vi.stubEnv("APP_BASE_URL", baseUrl);
}

async function pageMetadata(path: string) {
  const guide = guides.find(({ slug }) => guidePath(slug) === path);
  if (guide) {
    const { generateMetadata } = await import("@/app/guides/[slug]/page");
    return generateMetadata({ params: Promise.resolve({ slug: guide.slug }), searchParams: Promise.resolve({}) });
  }
  return pages[`/src/app${path === "/" ? "" : path}/page.tsx`]().then(({ metadata }) => metadata);
}

it.each([development, production])("serves canonical metadata for the public pages at %s", async (baseUrl) => {
  configure(baseUrl);
  const metadata = await Promise.all(urls.map(pageMetadata));
  expect(metadata.map((page) => page.alternates?.canonical)).toEqual(urls.map((path) => production + path));
});

it.each([development, production])("sets the public robots metadata from the configured URL %s", async (baseUrl) => {
  configure(baseUrl);
  const index = baseUrl === production;
  for (const page of await Promise.all(urls.map(pageMetadata))) {
    expect(page.robots).toMatchObject({ index, follow: index });
  }
});

it.each([guidesIndex, ...guides])("uses registry copy in search and share metadata for $title", async (entry) => {
  configure(production);
  const { t } = await import("@/i18n");
  const path = "slug" in entry ? guidePath(entry.slug) : entry.path;
  const title = `${t(entry.title)} · ${t("app.name")}`;
  const description = t(entry.summary);
  expect(await pageMetadata(path)).toMatchObject({
    title, description,
    openGraph: { title, description, url: production + path },
    twitter: { title, description, card: "summary_large_image" },
  });
});

it.each([
  [development, production, "noindex, nofollow"],
  [production, development, null],
])("sets the header from %s even if the request uses %s", async (baseUrl, requestUrl, directive) => {
  configure(baseUrl);
  const { default: proxy } = await import("@/proxy");
  const request = new NextRequest(requestUrl, { headers: { Host: new URL(requestUrl).host } });
  const response = await proxy(request, {} as Parameters<typeof proxy>[1]);
  expect(response.headers.get("x-robots-tag")).toBe(directive);
});

it.each([development, production])("serves the crawler rules for %s", async (baseUrl) => {
  configure(baseUrl);
  const index = baseUrl === production;
  const route = crawlerRoutes["/src/app/robots.ts"];
  expect(route, "robots.txt route").toBeDefined();
  const { default: robots } = await route();
  expect(robots()).toEqual(index ? {
    rules: {
      userAgent: "*", allow: "/",
      disallow: [
        "/sign/", "/download/", "/report/",
        "/agreements", "/library", "/templates", "/api/",
        "/sign-in", "/sign-up", "/dev", "/health", "/ready",
      ],
    },
    sitemap: production + "/sitemap.xml",
  } : { rules: { userAgent: "*", disallow: "/" } });
});

it("keeps every token page out of the index even on production", async () => {
  configure(production);
  expect(Object.keys(pages).filter((path) => path.includes("/[token]/")).sort()).toEqual([...tokenPages].sort());
  for (const path of tokenPages) {
    const { metadata } = await pages[path]();
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  }
});

it.each([development, production])("serves the sitemap for %s", async (baseUrl) => {
  configure(baseUrl);
  const route = crawlerRoutes["/src/app/sitemap.ts"];
  expect(route, "sitemap.xml route").toBeDefined();
  const { default: sitemap } = await route();
  expect(sitemap()).toEqual(baseUrl === production ? urls.map((path) => ({
    url: production + path, lastModified: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  })) : []);
});

it("keeps the home sitemap date at or after the demo film upload date", async () => {
  configure(production);
  const { default: sitemap } = await import("@/app/sitemap");
  const { PublicPageSchema } = await import("@/components/shell/PublicPageSchema");
  const { __html } = PublicPageSchema({ path: "/", name: "Home" }).props.dangerouslySetInnerHTML;
  const data = JSON.parse(__html) as { "@graph": { "@type": string; uploadDate?: string }[] };
  const film = data["@graph"].find((item) => item["@type"] === "VideoObject");
  const home = sitemap().find(({ url }) => url === production + "/");

  expect(Date.parse(String(home?.lastModified))).toBeGreaterThanOrEqual(Date.parse(film?.uploadDate ?? ""));
});
