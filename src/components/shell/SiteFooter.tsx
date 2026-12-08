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

function FooterLink({ destination: { href, label, external }, newTab, fullPage }: {
  destination: Destination;
  newTab?: boolean;
  fullPage?: boolean;
}) {
  const className = "hb-link hb-tap-link";
  if (external || newTab) {
    return <a href={href} className={className} target="_blank" rel="noopener noreferrer">{t(label)}</a>;
  }
  // The signing demo uses a different CSP, so entering or leaving it loads a new document.
  return fullPage || href === "/try"
    ? <a href={href} className={className}>{t(label)}</a>
    : <Link href={href} className={className}>{t(label)}</Link>;
}

export function StatusLink() {
  return <FooterLink destination={status} />;
}

type SiteFooterProps =
  | { variant: "public" | "member" | "auth" }
  | { variant: "signer"; newTab?: boolean };

export function SiteFooter(props: SiteFooterProps) {
  if (props.variant === "public") {
    return (
      <footer className="hb-site-foot">
        <div className="hb-site-foot-inner">
          <p className="hb-meta">{t("public.footer.note")}</p>
          <nav className="hb-site-foot-map" aria-label={t("public.footer.navAriaLabel")}>
            {publicGroups.map(({ title, links }) => (
              <div className="hb-site-foot-group" key={title} role="group" aria-label={t(title)}>
                <p className="hb-strong">{t(title)}</p>
                {links.map((destination) => <FooterLink key={destination.href} destination={destination} />)}
              </div>
            ))}
          </nav>
        </div>
      </footer>
    );
  }

  const signer = props.variant === "signer";
  return (
    <footer
      className={signer ? "hb-sign-foot" : props.variant === "member" ? "hb-app-foot" : "hb-quiet-foot"}
      aria-label={signer ? t("sign.footerAriaLabel") : undefined}
    >
      {signer && <span className="hb-inline"><Icon name="brand" size="sm" />{t("app.name")}</span>}
      <nav className="hb-site-foot-links" aria-label={t("public.footer.navAriaLabel")}>
        {compactLinks[props.variant].map((destination) => (
          <FooterLink key={destination.href} destination={destination}
            newTab={signer && props.newTab} fullPage={signer} />
        ))}
      </nav>
    </footer>
  );
}
