"use client";

import { useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { guidePictureFile } from "@/lib/guide-paths";
import type { GuidePicture, GuideThumbnailCrop } from "@/lib/guides";

const darkScheme = "(prefers-color-scheme: dark)";
export const guidePhoneMedia = "(width < 640px)";

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  const preference = window.matchMedia?.(darkScheme);
  preference?.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    preference?.removeEventListener("change", onChange);
  };
}

function themeSnapshot() {
  return document.documentElement.getAttribute("data-theme")
    ?? (window.matchMedia?.(darkScheme).matches ? "system-dark" : null);
}

const serverTheme = () => null;

export function GuideIllustration({ picture: { id, alt, width, height, mobile }, thumbnail, eager = false }: {
  picture: GuidePicture;
  thumbnail?: GuideThumbnailCrop;
  eager?: boolean;
}) {
  const theme = useSyncExternalStore(subscribeToTheme, themeSnapshot, serverTheme);
  const darkMedia = theme === "dark" ? "all" : theme === "light" ? "not all" : darkScheme;
  const selectedTheme = theme === "dark" || theme === "system-dark" ? "dark" : "light";
  // The crop is measured in pixels of the 1× illustration. Both densities share the same bounds.
  const [left, top, cropWidth, cropHeight] = thumbnail ?? [0, 0, width, height];

  function variants(stem: string, scheme: "light" | "dark") {
    return `${guidePictureFile(stem, scheme, 1)} 1x, ${guidePictureFile(stem, scheme, 2)} 2x`;
  }

  const description = t(alt);
  return <a className="hb-guide-image-link" href={guidePictureFile(id, selectedTheme, 2)} target="_blank" rel="noopener"
    aria-label={t("guides.picture.openFull", { description })}>
    <picture className={thumbnail ? "hb-guide-picture hb-guide-thumb" : "hb-guide-picture"}
      style={thumbnail ? { aspectRatio: `${cropWidth} / ${cropHeight}` } : undefined}>
      {!thumbnail && <>
        <source media={theme === "dark" ? guidePhoneMedia : theme === "light" ? "not all" : `${guidePhoneMedia} and ${darkScheme}`}
          srcSet={variants(mobile.id, "dark")} type="image/webp" width={mobile.width} height={mobile.height} />
        <source media={guidePhoneMedia} srcSet={variants(mobile.id, "light")}
          type="image/webp" width={mobile.width} height={mobile.height} />
      </>}
      <source media={darkMedia} srcSet={variants(id, "dark")} type="image/webp" />
      <source srcSet={variants(id, "light")} type="image/webp" />
      <img src={guidePictureFile(id, "light", 1)} alt={thumbnail ? "" : description} width={width} height={height}
        style={thumbnail ? { width: `${width / cropWidth * 100}%`, transform: `translate(${-left / width * 100}%, ${-top / height * 100}%)` } : undefined}
        loading={eager ? "eager" : "lazy"} decoding="async" />
    </picture>
  </a>;
}
