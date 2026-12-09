import Link from "next/link";
import { t } from "@/i18n";
import { Icon } from "@/components/ui/Icon";
import { compactFooterLinks, publicFooterGroups, statusDestination, type Destination } from "./public-destinations";

function FooterLink({ destination: { href, label, external, fullPage: destinationFullPage }, newTab, fullPage, className }: {
  destination: Destination;
  newTab?: boolean;
  fullPage?: boolean;
  className?: string;
}) {
  if (external || newTab) {
    return <a href={href} className={className} target="_blank" rel="noopener noreferrer">{t(label)}</a>;
  }
  // The signing demo uses a different CSP, so entering or leaving it loads a new document.
  return fullPage || destinationFullPage
    ? <a href={href} className={className}>{t(label)}</a>
    : <Link href={href} className={className}>{t(label)}</Link>;
}

export function StatusLink() {
  return <FooterLink destination={statusDestination} className="hb-link hb-tap-link" />;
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
          {isPublic ? publicFooterGroups.map(({ title, links }) => (
            <div className="hb-site-foot-group" key={title} role="group" aria-label={t(title)}>
              <h2 className="hb-site-foot-heading">{t(title)}</h2>
              <ul role="list">
                {links.map((destination) => (
                  <li key={destination.href}><FooterLink destination={destination} /></li>
                ))}
              </ul>
            </div>
          )) : compactFooterLinks[variant].map((destination) => (
            <FooterLink key={destination.href} destination={destination}
              newTab={variant === "member" || (signer && props.newTab)} fullPage={signer} />
          ))}
        </nav>
        <p className="hb-site-foot-copyright">{t("public.footer.copyright")}</p>
      </div>
    </footer>
  );
}
