import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import type { AgreementLimits } from "@/lib/data/real/public-agreement-limits";
import { landingPictures, type LandingPictureId } from "./landing-pictures";

const signerSteps = ["email", "consent", "fields", "signature", "finish", "delivery"] as const;
const planFeatures = ["uploads", "signers", "library", "workflow", "branding", "proof"] as const;

export function LandingPictureFigure({ id }: { id: LandingPictureId }) {
  const picture = landingPictures[id];
  if (!picture) return null;

  return <figure className="hb-landing-picture">
    {(["light", "dark"] as const).map((theme) => {
      const { oneX, twoX } = picture[theme];
      const fullSize = id === "certificate";
      const image = (
        // eslint-disable-next-line @next/next/no-img-element -- The manifest serves pre-encoded WebP density variants.
        <img key={theme} src={oneX} srcSet={`${oneX} 1x, ${twoX} 2x`} data-picture-theme={fullSize ? undefined : theme}
          width={picture.width} height={picture.height} alt={t(picture.alt)}
          loading={id === "hero" ? "eager" : "lazy"} decoding="async" />
      );
      return fullSize
        ? <a key={theme} href={twoX} data-picture-theme={theme} className="hb-link" aria-label={t("landing.pictures.openCertificate")}>
            {image}
            <span className="hb-tap-link">{t("landing.pictures.openCertificate")}</span>
          </a>
        : image;
    })}
  </figure>;
}

export function StartFree({ arrow = false, signupHref = "/sign-up" }: { arrow?: boolean; signupHref?: string }) {
  return <Link href={signupHref} prefetch={false} className="hb-btn hb-btn-primary">
    {t("landing.hero.primaryCta")}{arrow && <Icon name="arrowRight" />}
  </Link>;
}

export function StepHeading({ step, children, heading: Heading = "h3" }: {
  step: number; children: ReactNode; heading?: "h2" | "h3";
}) {
  return <Heading className="hb-h2 hb-landing-step-heading">
    <span className="hb-landing-step-number" aria-hidden="true">{step}</span>
    {children}
  </Heading>;
}

export function SignerJourneyDetails({ standalone = false }: { standalone?: boolean }) {
  return <>
    <p className="hb-landing-intro">{t("landing.signer.identity")}</p>
    <ol className="hb-step-grid" role="list">
      {signerSteps.map((id, index) => (
        <li key={id} className="hb-card hb-landing-signer-card">
          <LandingPictureFigure id={id} />
          <StepHeading step={index + 1} heading={standalone ? "h2" : "h3"}>{t(`landing.signer.${id}.heading`)}</StepHeading>
          <p>{t(`landing.signer.${id}.body`)}</p>
        </li>
      ))}
    </ol>
  </>;
}

export function LawDetails({ standalone = false }: { standalone?: boolean }) {
  const Heading = standalone ? "h2" : "h3";
  return <>
    <p className="hb-landing-intro">{t("landing.law.intro")}</p>
    <div className="hb-cols-2">
      <div className="hb-stack-xs">
        <Heading className="hb-h2">{t("landing.law.eu.heading")}</Heading>
        <p>{t("landing.law.eu.body")}</p>
      </div>
      <div className="hb-stack-xs">
        <Heading className="hb-h2">{t("landing.law.us.heading")}</Heading>
        <p>{t("landing.law.us.body")}</p>
        <details className="hb-details">
          <summary>{t("landing.law.us.exclusionsHeading")}<Icon name="chevronDown" /></summary>
          <p className="hb-details-body">{t("landing.law.us.exclusions")}</p>
        </details>
      </div>
    </div>
    <div className="hb-cols-2">
      {(["fits", "formal"] as const).map((id) => (
        <div key={id} className="hb-stack-sm">
          <Heading className="hb-h2">{t(`landing.law.${id}.heading`)}</Heading>
          <ul className="hb-landing-list" role="list">
            {(["first", "second", "third"] as const).map((item) => (
              <li key={item}><span aria-hidden="true">{id === "fits" ? "✓" : "—"}</span>{t(`landing.law.${id}.${item}`)}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
    <p className="hb-meta">{t("landing.law.notice")}</p>
  </>;
}

export function PricingPlan({ limits, signupHref }: { limits?: AgreementLimits; signupHref?: string }) {
  return <div className="hb-card hb-cols-2 hb-landing-plan">
    <div className="hb-stack-sm">
      <p className="hb-landing-price">{t("landing.pricing.price")}</p>
      <p className="hb-strong">{limits ? t("landing.pricing.limits", limits) : t("landing.pricing.shared")}</p>
      <p className="hb-meta">{t("landing.pricing.counting")}</p>
      <p>{t("landing.pricing.colleagues")}</p>
      <div className="hb-row"><StartFree arrow signupHref={signupHref} /></div>
    </div>
    <ul className="hb-landing-list" role="list">
      {planFeatures.map((id) => <li key={id}><Icon name="check" />{t(`landing.pricing.feature.${id}`)}</li>)}
    </ul>
  </div>;
}
