import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { publicPageMetadata } from "@/lib/public-metadata";
import { LawDetails } from "../landing-content";

const path = "/the-law";
const title = t("landing.nav.law");

export const metadata = publicPageMetadata(path, `${title} · ${t("app.name")}`, t("landing.law.heading"));

export default function TheLawPage() {
  return <PublicShell>
    <PublicPageSchema path={path} name={title} />
    <article className="hb-stack">
      <h1 className="hb-h1">{t("landing.law.heading")}</h1>
      <LawDetails standalone />
    </article>
  </PublicShell>;
}
