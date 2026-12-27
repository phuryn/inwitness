import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusLink } from "@/components/shell/SiteFooter";
import { PublicShell } from "@/components/shell/PublicShell";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { Icon } from "@/components/ui/Icon";
import { joinNames, t } from "@/i18n";
import { mcpFaqCapabilities } from "@/i18n/en";
import { claudeDirectoryListingUrl, connectGuidePath } from "@/lib/guide-paths";
import type { AgreementLimits } from "@/lib/data/real/public-agreement-limits";
import { demoFilm } from "@/lib/public-metadata";
import { LandingPictureFigure, LawDetails, PricingPlan, SignerJourneyDetails, StartFree, StepHeading } from "./landing-content";
import { landingPictures } from "./landing-pictures";

const senderSteps = ["people", "fields", "review"] as const;
const capabilities = [
  { id: "library", icon: "library" },
  { id: "reminders", icon: "bell" },
  { id: "team", icon: "user" },
  { id: "company", icon: "building" },
] as const;
const proofPoints = ["seal", "fingerprint", "evidence"] as const;
const privacyLinks = [
  ["/privacy", "policy"],
  ["/dpa", "dpa"],
  ["/sub-processors", "processors"],
] as const;

type UploadLimits = { megabytes: number; pages: number };

function LandingSection({ id, heading, children }: { id: string; heading: string; children: ReactNode }) {
  return <section id={id} className="hb-landing-band" aria-labelledby={`${id}-heading`}>
    <div className="hb-landing-inner hb-landing-section">
      <h2 id={`${id}-heading`} className="hb-landing-title">{heading}</h2>
      {children}
    </div>
  </section>;
}

function Hero({ limits, signupHref }: { limits?: AgreementLimits; signupHref?: string }) {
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
            <StartFree arrow signupHref={signupHref} />
            {/* A document navigation applies the demo's own CSP. */}
            <a href="/try" className="hb-btn hb-btn-secondary">{t("landing.hero.secondaryCta")}</a>
          </div>
          <p className="hb-meta">{t("landing.hero.google")}</p>
        </div>
        <p className="hb-meta">
          {t("landing.hero.signer", { action: t("emails.signRequest.cta") })}{" "}
          <Link className="hb-link" href="/for-signers">{t("landing.hero.signerHelp")}</Link>
        </p>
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

function DemoFilm() {
  return <section id="demo-film" className="hb-landing-band" aria-labelledby="demo-film-heading">
    <div className="hb-landing-inner hb-landing-section hb-landing-film">
      <div className="hb-stack-sm">
        <h2 id="demo-film-heading" className="hb-landing-title">{t("landing.film.heading")}</h2>
        <p className="hb-landing-intro">{t("landing.film.intro")}</p>
      </div>
      <video className="hb-video-frame" aria-labelledby="demo-film-heading" controls preload="none" playsInline
        poster={demoFilm.poster}>
        <source src={demoFilm.src} type="video/mp4" />
        <track kind="captions" src={demoFilm.captions} srcLang="en" label={t("landing.film.captions")} />
      </video>
    </div>
  </section>;
}

function Sending({ signupHref }: { signupHref?: string }) {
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
    <div className="hb-row"><StartFree arrow signupHref={signupHref} /></div>
  </LandingSection>;
}

function Assistants() {
  return <LandingSection id="assistants" heading={t("landing.assistants.heading")}>
    <div className="hb-prose">
      <p>{t("landing.assistants.body")}</p>
      <p>{t("landing.assistants.limits")}</p>
      <p className="hb-meta">{t("landing.assistants.clients")}</p>
      <div className="hb-row">
        <a className="hb-link hb-tap-link" href={claudeDirectoryListingUrl}>{t("landing.assistants.claudeLink")}</a>
        <Link className="hb-link hb-tap-link" href={connectGuidePath}>{t("landing.assistants.guideLink")}</Link>
      </div>
    </div>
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

function Pricing({ limits, signupHref }: { limits?: AgreementLimits; signupHref?: string }) {
  const email = t("landing.contact.email");
  return <LandingSection id="pricing" heading={t("landing.pricing.heading")}>
    <PricingPlan limits={limits} signupHref={signupHref} />
    <div>
      <p>{t("landing.pricing.note")}</p>
      <div className="hb-row">
        <Link className="hb-link hb-tap-link" href="/pricing">{t("pricing.detailsLink")}</Link>
        <a className="hb-link hb-tap-link" href={`mailto:${email}`}>{t("landing.data.allowance.contact")}</a>
      </div>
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
          <Link key={href} href={href} className="hb-link hb-tap-link">{t(`landing.data.privacy.${label}`)}</Link>
        ))}
        <StatusLink />
      </div>
    </div>
  </section>;
}

function FAQ({ limits, upload }: { limits?: AgreementLimits; upload: UploadLimits }) {
  const mcpUrl = t("landing.faq.mcp.url");
  const mcpAnswer = t("landing.faq.mcp.answer", { actions: joinNames(Object.values(mcpFaqCapabilities)) });
  const mcpGuideTitle = t("guides.connect.title");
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
      answer: `${mcpAnswer} ${t("guides.connect.claudeDirectoryLabel")} ${mcpGuideTitle} ${mcpUrl}`,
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
          <div className="hb-details-body hb-stack-xs">
            <p>{mcpAnswer}</p>
            <p><a href={claudeDirectoryListingUrl} className="hb-link hb-tap-link">{t("guides.connect.claudeDirectoryLabel")}</a></p>
            <p><Link href={connectGuidePath} className="hb-link hb-tap-link">{mcpGuideTitle}</Link></p>
            <p><code>{mcpUrl}</code></p>
          </div>
        </details>
      </div>
    </div>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }} />
  </section>;
}

export function Landing({ daily, monthly, upload, signupHref }: { daily?: number; monthly?: number; upload: UploadLimits; signupHref?: string }) {
  const limits = daily !== undefined && monthly !== undefined ? { daily, monthly } : undefined;
  return <PublicShell fullWidth signupHref={signupHref}>
    <PublicPageSchema path="/" name={t("landing.hero.title")} />
    <div className="hb-landing">
      <Hero limits={limits} signupHref={signupHref} />
      <DemoFilm />
      <LandingSection id="signer-journey" heading={t("landing.signer.heading")}><SignerJourneyDetails /></LandingSection>
      <Sending signupHref={signupHref} />
      <Assistants />
      <Proof />
      <LandingSection id="law" heading={t("landing.law.heading")}><LawDetails /></LandingSection>
      <Pricing limits={limits} signupHref={signupHref} />
      <DataStrip />
      <FAQ limits={limits} upload={upload} />
      <section id="start" className="hb-landing-band hb-landing-closing" aria-labelledby="start-heading">
        <div className="hb-landing-inner hb-landing-section">
          <h2 id="start-heading" className="hb-landing-title">{t("landing.closing.heading")}</h2>
        <div className="hb-row"><StartFree arrow signupHref={signupHref} /></div>
        </div>
      </section>
    </div>
  </PublicShell>;
}
