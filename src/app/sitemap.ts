import type { MetadataRoute } from "next";
import { isProductionSite, productionSite, publicPages } from "@/lib/public-metadata";

export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  return isProductionSite() ? Object.entries(publicPages).map(([path, lastModified]) => ({
    url: productionSite + path, lastModified,
  })) : [];
}
