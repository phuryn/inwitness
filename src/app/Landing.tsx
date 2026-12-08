import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusLink } from "@/components/shell/LegalLinks";
import { PublicShell } from "@/components/shell/PublicShell";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { Icon } from "@/components/ui/Icon";
import { joinNames, t } from "@/i18n";
import { mcpFaqCapabilities } from "@/i18n/en";
import { landingPictures, type LandingPictureId } from "./landing-pictures";

const signerSteps = ["email", "consent", "fields", "signature", "finish", "delivery"] as const;
const senderSteps = ["people", "fields", "review"] as const;
const capabilities = [
  { id: "library", icon: "library" },
  { id: "reminders", icon: "bell" },
  { id: "team", icon: "user" },
  { id: "company", icon: "building" },
] as const;
const proofPoints = ["seal", "fingerprint", "evidence"] as const;
const planFeatures = ["uploads", "signers", "library", "workflow", "branding", "proof"] as const;
const privacyLinks = [
  ["/privacy", "policy"],
  ["/dpa", "dpa"],
  ["/privacy#sub-processors", "processors"],
] as const;

type Limits = { daily: number; monthly: number };
type UploadLimits = { megabytes: number; pages: number };

function LandingPictureFigure({ id }: { id: LandingPictureId }) {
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

function StartFree({ arrow = false }: { arrow?: boolean }) {
  return <Link href="/sign-up" prefetch={false} className="hb-btn hb-btn-primary">
    {t("landing.hero.primaryCta")}{arrow && <Icon name="arrowRight" />}
  </Link>;
}

function LandingSection({ id, heading, children }: { id: string; heading: string; children: ReactNode }) {
  return <section id={id} className="hb-landing-band" aria-labelledby={`${id}-heading`}>
    <div className="hb-landing-inner hb-landing-section">
      <h2 id={`${id}-heading`} className="hb-landing-title">{heading}</h2>
      {children}
    </div>
  </section>;
}

function StepHeading({ step, children }: { step: number; children: ReactNode }) {
  return <h3 className="hb-h2 hb-landing-step-heading">
    <span className="hb-landing-step-number" aria-hidden="true">{step}</span>
    {children}
  </h3>;
}

function Hero({ limits }: { limits?: Limits }) {
  return <section id="hero" className="hb-landing-band" aria-labelledby="landing-hero">
    <div className="hb-landing-inner hb-hero-band">
      <div className="hb-hero-copy">
        <h1 className="hb-h1-display" id="landing-hero">{t("landing.hero.heading")}</h1>
        <p className="hb-sub">{t("landing.hero.subtitle")}</p>
        <p className="hb-strong">{limits
          ? t("landing.hero.allowanceWithLimits", limits)
          : t("landing.hero.allowance")}</p>
        <div className="hb-stack-sm">
          <div className="hb-row">
            <StartFree arrow />
            {/* A document navigation applies the demo's own CSP. */}
            <a href="/try" className="hb-btn hb-btn-secondary">{t("landing.hero.secondaryCta")}</a>
          </div>
          <p className="hb-meta">{t("landing.hero.google")}</p>
        </div>
      </div>
      {landingPictures.hero ? <LandingPictureFigure id="hero" /> : (
        <div className="hb-landing-sample">
          <figure className="hb-certificate-preview hb-stack-sm">
            <a href="/samples/certificate-preview.webp">
              <Image unoptimized preload src="/samples/certificate-preview.webp" width={952} height={1347}
                alt={t("landing.preview.alt")} />
            </a>
            <figcaption className="hb-meta">{t("landing.preview.caption")}</figcaption>
          </figure>
        </div>
      )}
    </div>
  </section>;
}

function SignerJourney() {
  return <LandingSection id="signer-journey" heading={t("landing.signer.heading")}>
    <p className="hb-landing-intro">{t("landing.signer.identity")}</p>
    <ol className="hb-step-grid" role="list">
      {signerSteps.map((id, index) => (
        <li key={id} className="hb-card hb-landing-signer-card">
          <LandingPictureFigure id={id} />
          <StepHeading step={index + 1}>{t(`landing.signer.${id}.heading`)}</StepHeading>
          <p>{t(`landing.signer.${id}.body`)}</p>
        </li>
      ))}
    </ol>
  </LandingSection>;
}

function Sending() {
  return <LandingSection id="sending" heading={t("landing.sending.heading")}>
    <div className={landingPictures.editor ? "hb-cols-2 hb-landing-paired" : undefined}>
      <ol className={landingPictures.editor ? "hb-stack" : "hb-step-grid"} role="list">
        {senderSteps.map((id, index) => (
          <li key={id} className="hb-stack-xs">
            <StepHeading step={index + 1}>{t(`landing.sending.${id}.heading`)}</StepHeading>
            <p>{t(`landing.sending.${id}.body`)}</p>
          </li>
        ))}
      </ol>
      <LandingPictureFigure id="editor" />
    </div>
    <div className="hb-landing-capabilities">
      {capabilities.map(({ id, icon }) => (
        <div key={id} className="hb-landing-capability">
          <Icon name={icon} />
          <div className="hb-stack-xs">
            <h3 className="hb-h2">{t(`landing.sending.${id}.heading`)}</h3>
            <p>{t(`landing.sending.${id}.body`)}</p>
          </div>
        </div>
      ))}
    </div>
    <div className="hb-row"><StartFree arrow /></div>
  </LandingSection>;
}

function Proof() {
  return <LandingSection id="proof" heading={t("landing.proof.heading")}>
    <div className={landingPictures.certificate ? "hb-cols-2 hb-landing-proof" : undefined}>
      <LandingPictureFigure id="certificate" />
      <div className="hb-stack">
        {proofPoints.map((id) => (
          <div key={id} className="hb-stack-xs">
            <h3 className="hb-h2">{t(`landing.proof.${id}.heading`)}</h3>
            <p>{t(`landing.proof.${id}.body`)}</p>
          </div>
        ))}
        <div><Link className="hb-link hb-tap-link" href="/how-signing-works">{t("landing.nav.howItWorks")}</Link></div>
      </div>
    </div>
  </LandingSection>;
}

function Law() {
  return <LandingSection id="law" heading={t("landing.law.heading")}>
    <p className="hb-landing-intro">{t("landing.law.intro")}</p>
    <div className="hb-cols-2">
      <div className="hb-stack-xs">
        <h3 className="hb-h2">{t("landing.law.eu.heading")}</h3>
        <p>{t("landing.law.eu.body")}</p>
      </div>
      <div className="hb-stack-xs">
        <h3 className="hb-h2">{t("landing.law.us.heading")}</h3>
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
          <h3 className="hb-h2">{t(`landing.law.${id}.heading`)}</h3>
          <ul className="hb-landing-list" role="list">
            {(["first", "second", "third"] as const).map((item) => (
              <li key={item}><span aria-hidden="true">{id === "fits" ? "✓" : "—"}</span>{t(`landing.law.${id}.${item}`)}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
    <p className="hb-meta">{t("landing.law.notice")}</p>
  </LandingSection>;
}

function Pricing({ limits }: { limits?: Limits }) {
  const email = t("landing.contact.email");
  return <LandingSection id="pricing" heading={t("landing.pricing.heading")}>
    <div className="hb-card hb-cols-2 hb-landing-plan">
      <div className="hb-stack-sm">
        <p className="hb-landing-price">{t("landing.pricing.price")}</p>
        <p className="hb-strong">{limits ? t("landing.pricing.limits", limits) : t("landing.pricing.shared")}</p>
        <p>{t("landing.pricing.colleagues")}</p>
        <div className="hb-row"><StartFree arrow /></div>
      </div>
      <ul className="hb-landing-list" role="list">
        {planFeatures.map((id) => <li key={id}><Icon name="check" />{t(`landing.pricing.feature.${id}`)}</li>)}
      </ul>
    </div>
    <div>
      <p>{t("landing.pricing.note")}</p>
      <a className="hb-link hb-tap-link" href={`mailto:${email}`}>{t("landing.data.allowance.contact")}</a>
    </div>
  </LandingSection>;
}

function DataStrip() {
  return <section id="data" className="hb-landing-band" aria-labelledby="data-heading">
    <div className="hb-landing-inner hb-landing-data">
      <div className="hb-stack-xs">
        <h2 id="data-heading" className="hb-h2">{t("landing.data.privacy.heading")}</h2>
        <p>{t("landing.data.privacy.body")}</p>
        <p className="hb-meta">{t("landing.operator")}</p>
      </div>
      <div className="hb-site-foot-links">
        {privacyLinks.map(([href, label]) => (
          <Link key={href} href={href} className="hb-link">{t(`landing.data.privacy.${label}`)}</Link>
        ))}
        <StatusLink />
      </div>
    </div>
  </section>;
}

function FAQ({ limits, upload }: { limits?: Limits; upload: UploadLimits }) {
  const mcpUrl = t("landing.faq.mcp.url");
  const mcpClients = (["chatgpt", "claude"] as const).map((client) => ({
    name: t(`landing.faq.mcp.${client}`),
    steps: ([1, 2, 3] as const).map((step) => t(`landing.faq.mcp.${client}${step}`)),
  }));
  const can = t("landing.faq.mcp.can", { actions: joinNames(Object.values(mcpFaqCapabilities)) });
  const cannot = t("landing.faq.mcp.cannot");
  const mcpQuestion = t("landing.faq.mcp.question");
  const entries = [
    { question: t("landing.faq.free.question"), answer: limits
      ? t("landing.faq.free.withLimits", limits) : t("landing.faq.free.answer") },
    { question: t("landing.faq.account.question"), answer: t("landing.faq.account.answer") },
    { question: t("landing.faq.law.question"), answer: t("landing.faq.law.answer") },
    { question: t("landing.faq.files.question"), answer: t("landing.faq.files.answer", upload) },
    { question: t("landing.faq.signature.question"), answer: t("landing.faq.signature.answer") },
    { question: t("landing.faq.order.question"), answer: t("landing.faq.order.answer") },
    { question: t("landing.faq.closure.question"), answer: t("landing.faq.closure.answer") },
    { question: t("landing.faq.reader.question"), answer: t("landing.faq.reader.answer") },
  ];
  const schema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [...entries, {
      question: mcpQuestion,
      answer: [mcpUrl, ...mcpClients.flatMap(({ name, steps }) => [name, ...steps]), can, cannot].join(" "),
    }].map(({ question, answer }) => ({
      "@type": "Question", name: question,
      acceptedAnswer: { "@type": "Answer", text: answer },
    })),
  };
  return <section id="faq" className="hb-landing-band" aria-labelledby="faq-heading">
    <div className="hb-landing-inner hb-landing-section hb-landing-faq">
      <h2 id="faq-heading" className="hb-landing-title">{t("landing.faq.heading")}</h2>
      <div>
        {entries.map(({ question, answer }) => (
          <details key={question} className="hb-details">
            <summary><h3>{question}</h3><Icon name="chevronDown" /></summary>
            <p className="hb-details-body">{answer}</p>
          </details>
        ))}
        <details className="hb-details">
          <summary><h3>{mcpQuestion}</h3><Icon name="chevronDown" /></summary>
          <div className="hb-details-body hb-prose">
            <p><code>{mcpUrl}</code></p>
            {mcpClients.map(({ name, steps }) => <div key={name} className="hb-stack-xs">
              <p><strong>{name}</strong></p>
              <ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol>
            </div>)}
            <p>{can}</p>
            <p>{cannot}</p>
          </div>
        </details>
      </div>
    </div>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }} />
  </section>;
}

export function Landing({ daily, monthly, upload }: { daily?: number; monthly?: number; upload: UploadLimits }) {
  const limits = daily !== undefined && monthly !== undefined ? { daily, monthly } : undefined;
  return <PublicShell fullWidth>
    <PublicPageSchema path="/" name={t("landing.hero.title")} />
    <div className="hb-landing">
      <Hero limits={limits} />
      <SignerJourney />
      <Sending />
      <Proof />
      <Law />
      <Pricing limits={limits} />
      <DataStrip />
      <FAQ limits={limits} upload={upload} />
      <section id="start" className="hb-landing-band hb-landing-closing" aria-labelledby="start-heading">
        <div className="hb-landing-inner hb-landing-section">
          <h2 id="start-heading" className="hb-landing-title">{t("landing.closing.heading")}</h2>
          <div className="hb-row"><StartFree arrow /></div>
        </div>
      </section>
    </div>
  </PublicShell>;
}
