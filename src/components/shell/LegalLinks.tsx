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

export function LegalLinks({ fullPage = false }: { fullPage?: boolean } = {}) {
  return <nav className="hb-site-foot-links" aria-label={t("public.footer.navAriaLabel")}>
    {legalLinks.map(({ href, label }) => fullPage
      ? <a key={href} href={href} className="hb-link hb-tap-link">{t(label)}</a>
      : <Link key={href} href={href} className="hb-link hb-tap-link">{t(label)}</Link>)}
    <StatusLink />
  </nav>;
}
