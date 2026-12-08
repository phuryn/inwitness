import Link from "next/link";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { guidePath, guides, guidesIndex } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/public-metadata";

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
        <ul className="hb-prose-index" role="list">
          {guides.map((guide) => (
            <li key={guide.slug}>
              <h2><Link href={guidePath(guide.slug)} className="hb-link hb-prose-link">{t(guide.title)}</Link></h2>
              <p className="hb-sub">{t(guide.summary)}</p>
            </li>
          ))}
        </ul>
      </section>
    </PublicShell>
  );
}
