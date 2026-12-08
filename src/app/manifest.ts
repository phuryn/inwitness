import type { MetadataRoute } from "next";
import { t } from "@/i18n";
import { brandColors } from "@/lib/brand-colors";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: t("app.name"),
    short_name: t("app.name"),
    start_url: "/",
    display: "browser",
    theme_color: brandColors.lightAccent,
    background_color: brandColors.lightBackground,
    icons: [
      { src: "/brand/inwitness-mark.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/brand/inwitness-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/inwitness-icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
