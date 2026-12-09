"use client";

import { useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { guidePictureFile } from "@/lib/guide-paths";
import type { GuidePicture, GuideThumbnailCrop } from "@/lib/guides";

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function themeOverride() {
  return document.documentElement.getAttribute("data-theme");
}

const systemTheme = () => null;

export function GuideIllustration({ picture: { id, alt, width, height }, thumbnail, eager = false }: {
  picture: GuidePicture;
  thumbnail?: GuideThumbnailCrop;
  eager?: boolean;
}) {
  const theme = useSyncExternalStore(subscribeToTheme, themeOverride, systemTheme);
  // The crop is measured in pixels of the 1× illustration. Both densities share the same bounds.
  const [left, top, cropWidth, cropHeight] = thumbnail ?? [0, 0, width, height];

  function variants(scheme: "light" | "dark") {
    return `${guidePictureFile(id, scheme, 1)} 1x, ${guidePictureFile(id, scheme, 2)} 2x`;
  }

  return <picture className={thumbnail ? "hb-guide-picture hb-guide-thumb" : "hb-guide-picture"}
    style={thumbnail ? { aspectRatio: `${cropWidth} / ${cropHeight}` } : undefined}>
    <source media={theme === "dark" ? "all" : theme === "light" ? "not all" : "(prefers-color-scheme: dark)"}
      srcSet={variants("dark")} type="image/webp" />
    <source srcSet={variants("light")} type="image/webp" />
    <img src={guidePictureFile(id, "light", 1)} alt={thumbnail ? "" : t(alt)} width={width} height={height}
      style={thumbnail ? { width: `${width / cropWidth * 100}%`, transform: `translate(${-left / width * 100}%, ${-top / height * 100}%)` } : undefined}
      loading={eager ? "eager" : "lazy"} decoding="async" />
  </picture>;
}
