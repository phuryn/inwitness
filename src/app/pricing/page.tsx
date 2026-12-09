import Link from "next/link";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { getPublicAgreementLimits } from "@/lib/data/real/public-agreement-limits";
import { publicPageMetadata } from "@/lib/public-metadata";
import { PricingPlan } from "../landing-content";

const path = "/pricing";
const title = t("landing.nav.pricing");

export const metadata = publicPageMetadata(path, `${title} · ${t("app.name")}`, t("pricing.description"));

export default async function PricingPage() {
  const limits = await getPublicAgreementLimits();

  return <PublicShell>
    <PublicPageSchema path={path} name={title} />
    <article className="hb-stack">
      <div className="hb-stack-xs">
        <h1 className="hb-h1">{title}</h1>
        <p className="hb-sub">{t("landing.pricing.heading")}</p>
      </div>
      <PricingPlan limits={limits} />
      <p>{t("landing.pricing.note")}</p>
      <section className="hb-stack-xs">
        <h2 className="hb-h2">{t("pricing.questions")}</h2>
        <div><Link href="/support" className="hb-link hb-tap-link">{t("pricing.contact")}</Link></div>
      </section>
    </article>
  </PublicShell>;
}
