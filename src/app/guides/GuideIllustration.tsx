"use client";

import { useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { guidePictureFile } from "@/lib/guide-paths";
import type { GuidePicture } from "@/lib/guides";

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function themeOverride() {
  return document.documentElement.getAttribute("data-theme");
}

const systemTheme = () => null;

export function GuideIllustration({ picture: { id, alt, width, height }, thumbnail = false, eager = false }: {
  picture: GuidePicture;
  thumbnail?: boolean;
  eager?: boolean;
}) {
  const theme = useSyncExternalStore(subscribeToTheme, themeOverride, systemTheme);

  function variants(scheme: "light" | "dark") {
    return `${guidePictureFile(id, scheme, 1)} 1x, ${guidePictureFile(id, scheme, 2)} 2x`;
  }

  return <picture className="hb-guide-picture">
    <source media={theme === "dark" ? "all" : theme === "light" ? "not all" : "(prefers-color-scheme: dark)"}
      srcSet={variants("dark")} type="image/webp" />
    <source srcSet={variants("light")} type="image/webp" />
    <img src={guidePictureFile(id, "light", 1)} alt={thumbnail ? "" : t(alt)} width={width} height={height}
      loading={eager ? "eager" : "lazy"} decoding="async" />
  </picture>;
}
