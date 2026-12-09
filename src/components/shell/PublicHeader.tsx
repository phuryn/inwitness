"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { t } from "@/i18n";
import { Icon } from "../ui/Icon";
import { ThemeToggle } from "../ui/ThemeToggle";
import { useLikelySignedIn } from "./MemberHomeButton";
import { ProductLogoLink } from "./ProductLogoLink";
import { publicNavigation } from "./public-destinations";

function NavigationLinks({ pathname }: { pathname: string }) {
  return publicNavigation.map(({ href, label, fullPage }) => {
    const props = {
      href,
      className: "hb-site-nav-link",
      "aria-current": pathname === href ? "page" as const : undefined,
    };
    // A document navigation applies the demo's own CSP.
    return <li key={href}>{fullPage
      ? <a {...props}>{t(label)}</a>
      : <Link {...props}>{t(label)}</Link>}</li>;
  });
}

function AccountLinks({ signedIn, sheet = false }: { signedIn: boolean; sheet?: boolean }) {
  if (signedIn) {
    const label = sheet ? "public.nav.openAgreements" : "public.nav.agreementsCompact";
    return (
      /* eslint-disable-next-line @next/next/no-html-link-for-pages -- Avoid prefetching dynamic member code. */
      <a href="/agreements" className="hb-btn hb-btn-primary">{t(label)}</a>
    );
  }
  return <>
    <Link href="/sign-in" prefetch={false} className="hb-site-nav-link hb-site-sign-in">{t("public.nav.signIn")}</Link>
    <Link href="/sign-up" prefetch={false} className="hb-btn hb-btn-primary">{t("public.nav.startFree")}</Link>
  </>;
}

export function PublicHeader() {
  const pathname = usePathname();
  const signedIn = useLikelySignedIn();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open || !trigger.current) return;
    const button = trigger.current;
    function closeAtDesktopWidth() {
      if (!button.getClientRects().length) dialog.current?.close();
    }
    window.addEventListener("resize", closeAtDesktopWidth);
    return () => window.removeEventListener("resize", closeAtDesktopWidth);
  }, [open]);

  function showMenu() {
    closeButton.current?.setAttribute("autofocus", "");
    dialog.current?.showModal();
    setOpen(true);
  }

  return <header className="hb-site-head">
    <div className="hb-site-head-inner">
      <ProductLogoLink href="/" />
      <nav className="hb-site-nav" aria-label={t("public.nav.ariaLabel")}>
        <ul role="list"><NavigationLinks pathname={pathname} /></ul>
      </nav>
      <div className="hb-site-actions">
        <ThemeToggle className="hb-site-icon hb-site-theme" />
        <AccountLinks signedIn={signedIn} />
        <button ref={trigger} type="button" className="hb-btn hb-btn-icon hb-site-icon hb-site-menu-trigger"
          aria-label={t("public.nav.menu")} aria-haspopup="dialog" aria-expanded={open} aria-controls={menuId}
          onClick={showMenu}>
          <Icon name="menu" />
        </button>
      </div>
    </div>
    <dialog ref={dialog} id={menuId} className="hb-dialog hb-site-menu" aria-label={t("public.nav.menu")}
      onClose={() => {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }}
      onClick={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("a[href]:not([download])")) dialog.current?.close();
      }}>
      <div className="hb-card-head">
        <ProductLogoLink href="/" />
        <button ref={closeButton} type="button" className="hb-btn hb-btn-icon hb-site-icon"
          aria-label={t("public.nav.closeMenu")} onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </div>
      <nav aria-label={t("public.nav.ariaLabel")}>
        <ul role="list"><NavigationLinks pathname={pathname} /></ul>
      </nav>
      <ThemeToggle labelled className="hb-site-icon hb-site-menu-theme" />
      <div className="hb-site-menu-account"><AccountLinks signedIn={signedIn} sheet /></div>
    </dialog>
  </header>;
}
