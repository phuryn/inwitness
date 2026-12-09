"use client";

import { useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { hasClerkSessionCookie } from "@/lib/auth/csp";

function subscribeNoop(): () => void {
  return () => {};
}

function getClientSnapshot(): boolean {
  if (typeof document === "undefined") return false;
  return hasClerkSessionCookie(document.cookie);
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Single front-door button to the member home (/agreements).
 * Uses a plain `<a href>` (never `<Link>`) so landing views never prefetch
 * dynamic member code, and labels itself from `__client_uat` via
 * `useSyncExternalStore` without calling any session API.
 */
export function MemberHomeButton({ secondary = false }: { secondary?: boolean }) {
  const likelySignedIn = useSyncExternalStore(
    subscribeNoop,
    getClientSnapshot,
    getServerSnapshot
  );
  const label = t(likelySignedIn ? "public.nav.openAgreements" : "public.nav.signIn");
  const compact = secondary && likelySignedIn;

  return (
    /* eslint-disable-next-line @next/next/no-html-link-for-pages -- Plain anchor avoids prefetching dynamic member home on public pages. */
    <a href="/agreements" className={secondary ? "hb-btn hb-btn-secondary" : "hb-btn hb-btn-primary"}
      aria-label={compact ? label : undefined}>
      {compact ? <>
        <span className="hb-member-home-label">{label}</span>
        <span className="hb-member-home-compact">{t("public.nav.agreementsCompact")}</span>
      </> : label}
    </a>
  );
}
