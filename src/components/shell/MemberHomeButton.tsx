"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { t } from "@/i18n";
import { hasClerkSessionCookie } from "@/lib/auth/csp";

function subscribeNoop(): () => void {
  return () => {};
}

function getClientSnapshot(): boolean {
  if (typeof document === "undefined") return false;
  return hasClerkSessionCookie(document.cookie);
}

const LikelySignedInContext = createContext(false);

export function LikelySignedInProvider({ likelySignedIn, children }: { likelySignedIn: boolean; children: ReactNode }) {
  return <LikelySignedInContext value={likelySignedIn}>{children}</LikelySignedInContext>;
}

/** Selects the public account links from Clerk's client activity cookie. */
export function useLikelySignedIn() {
  const likelySignedIn = useContext(LikelySignedInContext);
  return useSyncExternalStore(
    subscribeNoop,
    getClientSnapshot,
    () => likelySignedIn
  );
}

/** Uses a document link so public surfaces can open Agreements without prefetching member code. */
export function MemberHomeButton() {
  const likelySignedIn = useLikelySignedIn();
  const label = t(likelySignedIn ? "public.nav.openAgreements" : "public.nav.signIn");

  return (
    /* eslint-disable-next-line @next/next/no-html-link-for-pages -- Plain anchor avoids prefetching dynamic member home on public pages. */
    <a href="/agreements" className="hb-btn hb-btn-primary">{label}</a>
  );
}
