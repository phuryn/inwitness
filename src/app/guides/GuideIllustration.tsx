"use client";

import { useCallback, useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { guidePictureFile } from "@/lib/guide-paths";
import type { GuidePicture, GuidePictureSize } from "@/lib/guides";

const darkScheme = "(prefers-color-scheme: dark)";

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
const serverMobileCrop = () => false;

export function GuideIllustration({ picture, thumbnail, eager = false }: {
  picture: GuidePicture;
  thumbnail?: GuidePictureSize;
  eager?: boolean;
}) {
  const { id, width, height } = thumbnail ?? picture;
  const { alt, mobile } = picture;
  const theme = useSyncExternalStore(subscribeToTheme, themeSnapshot, serverTheme);
  const darkMedia = theme === "dark" ? "all" : theme === "light" ? "not all" : darkScheme;
  const selectedTheme = theme === "dark" || theme === "system-dark" ? "dark" : "light";
  const cropMedia = thumbnail ? undefined : mobile.media;
  const subscribeToCrop = useCallback((onChange: () => void) => {
    const preference = cropMedia ? window.matchMedia?.(cropMedia) : undefined;
    preference?.addEventListener("change", onChange);
    return () => preference?.removeEventListener("change", onChange);
  }, [cropMedia]);
  const cropSnapshot = useCallback(() =>
    Boolean(cropMedia && window.matchMedia?.(cropMedia).matches), [cropMedia]);
  const mobileCrop = useSyncExternalStore(subscribeToCrop, cropSnapshot, serverMobileCrop);
  function variants(stem: string, scheme: "light" | "dark") {
    return `${guidePictureFile(stem, scheme, 1)} 1x, ${guidePictureFile(stem, scheme, 2)} 2x`;
  }

  const description = t(alt);
  const illustration = (
    <picture className={thumbnail ? "hb-guide-picture hb-guide-thumb" : "hb-guide-picture"} data-picture={id}>
      {!thumbnail && <>
        <source media={theme === "dark" ? mobile.media : theme === "light" ? "not all" : `${mobile.media} and ${darkScheme}`}
          srcSet={variants(mobile.id, "dark")} type="image/webp" width={mobile.width} height={mobile.height} />
        <source media={mobile.media} srcSet={variants(mobile.id, "light")}
          type="image/webp" width={mobile.width} height={mobile.height} />
      </>}
      <source media={darkMedia} srcSet={variants(id, "dark")} type="image/webp" />
      <source srcSet={variants(id, "light")} type="image/webp" />
      <img src={guidePictureFile(id, "light", 1)} alt={thumbnail ? "" : description} width={width} height={height}
        loading={eager ? "eager" : "lazy"} decoding="async" />
    </picture>
  );
  if (thumbnail) return illustration;

  return <a className="hb-guide-image-link" data-picture={id} href={guidePictureFile(mobileCrop ? mobile.id : id, selectedTheme, 2)} target="_blank" rel="noopener"
    style={{ maxInlineSize: width }} aria-label={t("guides.picture.openFull", { description })}>
    {illustration}
  </a>;
}
