import type { Metadata } from "next";
import { t } from "@/i18n";
import type { guidePath, guidesIndex } from "@/lib/guide-paths";

export const productionSite = "https://inwitness.app";

export const demoFilm = {
  src: "/films/inwitness-demo.mp4",
  poster: "/films/inwitness-demo-poster.jpg",
  captions: "/films/inwitness-demo.en.vtt",
};

// Content revision dates for the public pages. Update a date when the page content changes.
export const publicPages = {
  "/": "2026-12-29",
  "/privacy": "2026-12-26",
  "/terms": "2026-12-12",
  "/dpa": "2026-12-12",
  "/how-signing-works": "2026-12-27",
  "/try": "2026-12-08",
  "/support": "2026-12-08",
  "/brand": "2026-12-09",
  "/for-signers": "2026-12-09",
  "/the-law": "2026-12-09",
  "/pricing": "2026-12-29",
  "/sub-processors": "2026-12-09",
} as const;

export type PublicPath = keyof typeof publicPages | typeof guidesIndex.path | ReturnType<typeof guidePath>;

export function isProductionSite() {
  return URL.parse(process.env.APP_BASE_URL?.trim() ?? "")?.href === productionSite + "/";
}

export function publicPageMetadata(path: PublicPath, title: string, description: string): Metadata {
  const url = productionSite + path;
  const image = productionSite + "/social-image.png";
  const index = isProductionSite();
  return {
    title, description,
    alternates: { canonical: url },
    robots: { index, follow: index },
    openGraph: {
      title, description, type: "website", url,
      images: [{ url: image, width: 1200, height: 630, alt: t("landing.social.alt") }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
