import Link from "next/link";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { guidePath, guides, guidesIndex } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/public-metadata";
import { GuideIllustration } from "./GuideIllustration";

const title = t(guidesIndex.title);
export const metadata = publicPageMetadata(
  guidesIndex.path, `${title} · ${t("app.name")}`, t(guidesIndex.summary),
);

export default function GuidesPage() {
  return (
    <PublicShell>
      <PublicPageSchema path={guidesIndex.path} name={title} />
      <section className="hb-prose" aria-labelledby="guides-title">
        <h1 className="hb-h1" id="guides-title">{title}</h1>
        <p className="hb-sub">{t(guidesIndex.summary)}</p>
        <ul className="hb-prose-index hb-guide-index" role="list">
          {guides.map((guide, index) => (
            <li key={guide.slug}>
              <GuideIllustration picture={guide.pictures[0]} thumbnail={guide.thumbnail ?? guide.pictures[0]} eager={index === 0} />
              <div>
                <h2><Link href={guidePath(guide.slug)} className="hb-link hb-prose-link">{t(guide.title)}</Link></h2>
                <p className="hb-sub">{t(guide.summary)}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </PublicShell>
  );
}
