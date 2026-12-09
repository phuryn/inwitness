import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { publicPageMetadata } from "@/lib/public-metadata";

const path = "/support";
const title = t("support.title");
const contact = t("legal.contact");
const security = t("support.securityEmail");

export const metadata = publicPageMetadata(path, `${title} · ${t("app.name")}`, t("support.summary"));

export default function SupportPage() {
  return (
    <PublicShell>
      <PublicPageSchema path={path} name={title} />
      <article className="hb-prose" aria-labelledby="support-title">
        <h1 className="hb-h1" id="support-title">{title}</h1>
        <section className="hb-stack-sm">
          <h2>{t("support.help")}</h2>
          <p>{t("support.contact")} <a href={`mailto:${contact}`} className="hb-link">{contact}</a> {t("support.contactContext")}</p>
          <p>{t("support.issues")} <a href="https://github.com/phuryn/inwitness/issues" target="_blank"
            rel="noopener noreferrer" className="hb-link">{t("support.issuesLink")}</a>.</p>
        </section>
        <section className="hb-stack-sm">
          <h2>{t("support.security")}</h2>
          <p>{t("support.securityIntro")} <a href={`mailto:${security}`} className="hb-link">{security}</a>{" "}
            {t("support.securityFollow")} <a href="https://github.com/phuryn/inwitness/blob/main/SECURITY.md" target="_blank"
              rel="noopener noreferrer" className="hb-link">{t("support.securityPolicy")}</a>.</p>
        </section>
        <section className="hb-stack-sm">
          <h2>{t("support.signing")}</h2>
          <p>{t("support.signerHelp")}</p>
        </section>
      </article>
    </PublicShell>
  );
}
