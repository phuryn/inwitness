import Link from "next/link";
import { t } from "@/i18n";

export const legalLinks = [
  { href: "/privacy", label: "public.footer.privacy" },
  { href: "/terms", label: "public.footer.terms" },
  { href: "/dpa", label: "public.footer.dpa" },
  { href: "/privacy#sub-processors", label: "public.footer.processors" },
] as const;

export function StatusLink() {
  return <a href="https://status.staygreen.io/inwitness" rel="noopener noreferrer" className="hb-link hb-tap-link">
    {t("public.footer.status")}
  </a>;
}

export function LegalLinks({ fullPage = false, publicFooter = false }: { fullPage?: boolean; publicFooter?: boolean } = {}) {
  return <nav className="hb-site-foot-links" aria-label={t("public.footer.navAriaLabel")}>
    {legalLinks.map(({ href, label }) => fullPage
      ? <a key={href} href={href} className="hb-link hb-tap-link">{t(label)}</a>
      : <Link key={href} href={href} className="hb-link hb-tap-link">{t(label)}</Link>)}
    <StatusLink />
    {publicFooter && <a href="https://github.com/phuryn/inwitness" rel="noopener noreferrer" className="hb-link hb-tap-link hb-inline"
      aria-label={t("public.footer.githubLabel")}>
      <svg className="hb-icon hb-icon-sm" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" stroke="none" d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.8-1.33-3.8-1.33-.5-1.3-1.25-1.64-1.25-1.64-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 1.72 2.64 1.22 3.28.94.1-.73.39-1.22.71-1.5-2.5-.28-5.12-1.25-5.12-5.56 0-1.23.44-2.24 1.16-3.03-.12-.28-.5-1.43.1-2.98 0 0 .95-.3 3.1 1.16a10.7 10.7 0 0 1 5.63 0c2.15-1.46 3.1-1.16 3.1-1.16.61 1.55.23 2.7.11 2.98.72.8 1.16 1.8 1.16 3.03 0 4.32-2.63 5.27-5.14 5.55.4.35.76 1.04.76 2.1v3.07c0 .3.2.65.78.54A11.25 11.25 0 0 0 12 .75Z" />
      </svg>
      {t("public.footer.github")}
    </a>}
  </nav>;
}
