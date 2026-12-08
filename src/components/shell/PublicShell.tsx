import Link from "next/link";
import type { ReactNode } from "react";
import { t } from "@/i18n";
import { ThemeToggle } from "../ui/ThemeToggle";
import { MemberHomeButton } from "./MemberHomeButton";
import { LegalLinks } from "./LegalLinks";
import { ProductLogoLink } from "./ProductLogoLink";

export interface PublicShellProps {
  children: ReactNode;
  fullWidth?: boolean;
}

const publicNavigation = [
  ["/how-signing-works", "landing.nav.howItWorks"],
  ["/#signer-journey", "landing.nav.signers"],
  ["/#law", "landing.nav.law"],
  ["/#pricing", "landing.nav.pricing"],
  ["/#faq", "landing.nav.faq"],
] as const;

export function PublicShell({ children, fullWidth = false }: PublicShellProps) {
  return (
    <div className="hb-site">
      <header className="hb-site-head">
        <div className="hb-site-head-inner">
          <ProductLogoLink href="/" />
          <nav
            className="hb-site-nav"
            aria-label={t("public.nav.ariaLabel")}
          >
            {/* A document navigation applies the demo's own CSP. */}
            <a href="/try" className="hb-site-nav-link">{t("landing.nav.try")}</a>
            {publicNavigation.map(([path, label]) => (
              <Link key={path} href={path} className="hb-site-nav-link">{t(label)}</Link>
            ))}
          </nav>
          <div className="hb-topbar-end">
            <ThemeToggle />
            <MemberHomeButton secondary />
            <Link href="/sign-up" prefetch={false} className="hb-btn hb-btn-primary">
              {t("landing.hero.primaryCta")}
            </Link>
          </div>
        </div>
      </header>

      <main className={fullWidth ? "hb-site-main hb-site-main-full" : "hb-site-main"}>{children}</main>

      <footer className="hb-site-foot">
        <div className="hb-site-foot-inner">
          <p className="hb-meta">{t("public.footer.note")}</p>
          <LegalLinks publicFooter />
        </div>
      </footer>
    </div>
  );
}
