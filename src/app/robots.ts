import type { MetadataRoute } from "next";
import { isProductionSite, productionSite } from "@/lib/public-metadata";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  if (!isProductionSite()) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/sign/", "/download/", "/report/",
        "/agreements", "/library", "/templates", "/api/",
        "/sign-in", "/sign-up", "/dev", "/health", "/ready",
      ],
    },
    sitemap: productionSite + "/sitemap.xml",
  };
}
