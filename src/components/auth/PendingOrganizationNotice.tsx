"use client";

import { OrganizationSwitcher, UserButton } from "@clerk/nextjs";
import Link from "next/link";
import { ProductLogoLink } from "@/components/shell/ProductLogoLink";
import { Banner, Card } from "@/components/ui/Primitives";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { t } from "@/i18n";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";

/**
 * Shown when a signed-in user's Clerk session is pending (missing an active
 * organization). Refuses plainly without looping back to /sign-in.
 */
export function PendingOrganizationNotice({ limitReached = false }: { limitReached?: boolean }) {
  return (
    <div className="hb-quiet">
      <header className="hb-quiet-top">
        <ProductLogoLink href="/" />
        <div className="hb-row">
          <ThemeToggle />
          <UserButton appearance={clerkAppearance} />
        </div>
      </header>

      <main className="hb-quiet-mid">
        <Card className="hb-auth-card">
          <h1 className="hb-h1">{t(limitReached ? "auth.pendingOrg.limitTitle" : "auth.pendingOrg.title")}</h1>
          <Banner tone="warn">{t(limitReached ? "auth.pendingOrg.limitBody" : "auth.pendingOrg.body")}</Banner>
          <div className="hb-row">
            <OrganizationSwitcher
              hidePersonal
              appearance={clerkAppearance}
              afterCreateOrganizationUrl="/agreements"
              afterSelectOrganizationUrl="/agreements"
            />
          </div>
          <div className="hb-row">
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- Full navigation re-verifies the session after org selection. */}
            <a href="/agreements" className="hb-btn hb-btn-primary">
              {t("auth.pendingOrg.signInAgain")}
            </a>
            <Link href="/" className="hb-btn hb-btn-secondary">
              {t("auth.pendingOrg.backHome")}
            </Link>
          </div>
        </Card>
      </main>
    </div>
  );
}
