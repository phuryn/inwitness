import type { MetadataRoute } from "next";
import { guidePath, guides, guidesIndex } from "@/lib/guides";
import { isProductionSite, productionSite, publicPages } from "@/lib/public-metadata";

export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  if (!isProductionSite()) return [];
  const pages = [
    ...Object.entries(publicPages),
    [guidesIndex.path, guidesIndex.lastModified],
    ...guides.map((guide) => [guidePath(guide.slug), guide.lastModified]),
  ];
  return pages.map(([path, lastModified]) => ({
    url: productionSite + path, lastModified,
  }));
}
