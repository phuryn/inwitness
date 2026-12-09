import Link from "next/link";
import { t, type TranslationKey } from "@/i18n";
import { connectGuidePath, guidesIndex } from "@/lib/guide-paths";
import { Icon } from "@/components/ui/Icon";

type Destination = { href: string; label: TranslationKey; external?: boolean };

const privacy = { href: "/privacy", label: "public.footer.privacy" } as const;
const terms = { href: "/terms", label: "public.footer.terms" } as const;
const status = { href: "https://status.staygreen.io/inwitness", label: "public.footer.status", external: true } as const;
const guides = { href: guidesIndex.path, label: guidesIndex.title } as const;
const support = { href: "/support", label: "support.title" } as const;

const legal = [
  privacy,
  terms,
  { href: "/dpa", label: "public.footer.dpa" },
  { href: "/privacy#sub-processors", label: "public.footer.processors" },
] as const;

const publicGroups = [
  { title: "public.footer.product", links: [
    { href: "/try", label: "public.footer.try" },
    { href: "/how-signing-works", label: "landing.nav.howItWorks" },
    { href: connectGuidePath, label: "public.footer.connect" },
    { href: "/brand", label: "brand.title" },
  ] },
  { title: "public.footer.help", links: [
    guides,
    support,
    status,
    { href: "https://github.com/phuryn/inwitness", label: "public.footer.github", external: true },
  ] },
  { title: "public.footer.legal", links: legal },
] as const satisfies readonly { title: TranslationKey; links: readonly Destination[] }[];

const compactLinks = {
  member: [guides, support, status, privacy, terms],
  signer: [privacy, terms],
  auth: [...legal, status],
} as const;

function FooterLink({ destination: { href, label, external }, newTab, fullPage, className }: {
  destination: Destination;
  newTab?: boolean;
  fullPage?: boolean;
  className?: string;
}) {
  if (external || newTab) {
    return <a href={href} className={className} target="_blank" rel="noopener noreferrer">{t(label)}</a>;
  }
  // The signing demo uses a different CSP, so entering or leaving it loads a new document.
  return fullPage || href === "/try"
    ? <a href={href} className={className}>{t(label)}</a>
    : <Link href={href} className={className}>{t(label)}</Link>;
}

export function StatusLink() {
  return <FooterLink destination={status} className="hb-link hb-tap-link" />;
}

type SiteFooterProps =
  | { variant: "public" | "member" | "auth" }
  | { variant: "signer"; newTab?: boolean };

export function SiteFooter(props: SiteFooterProps) {
  const { variant } = props;
  const isPublic = variant === "public";
  const signer = props.variant === "signer";
  const footerClass = isPublic ? "hb-site-foot hb-site-foot-public"
    : variant === "member" ? "hb-site-foot hb-app-foot" : "hb-site-foot";

  return (
    <footer className={footerClass} aria-label={signer ? t("sign.footerAriaLabel") : undefined}>
      <div className="hb-site-foot-inner">
        {isPublic && (
          <div className="hb-site-foot-brand">
            <strong>{t("app.name")}</strong>
            <p>{t("app.tagline")}</p>
          </div>
        )}
        {signer && <span className="hb-inline"><Icon name="brand" size="sm" />{t("app.name")}</span>}
        <nav className={isPublic ? "hb-site-foot-map" : "hb-site-foot-links"} aria-label={t("public.footer.navAriaLabel")}>
          {isPublic ? publicGroups.map(({ title, links }) => (
            <div className="hb-site-foot-group" key={title} role="group" aria-label={t(title)}>
              <h2 className="hb-site-foot-heading">{t(title)}</h2>
              <ul role="list">
                {links.map((destination) => (
                  <li key={destination.href}><FooterLink destination={destination} /></li>
                ))}
              </ul>
            </div>
          )) : compactLinks[variant].map((destination) => (
            <FooterLink key={destination.href} destination={destination}
              newTab={variant === "member" || (signer && props.newTab)} fullPage={signer} />
          ))}
        </nav>
        <p className="hb-site-foot-copyright">{t("public.footer.copyright")}</p>
      </div>
    </footer>
  );
}
