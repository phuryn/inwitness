import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { t } from "@/i18n";
import { type Guide, guidePath, guides, guidesIndex } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/public-metadata";

type GuidePageProps = PageProps<"/guides/[slug]">;

async function getGuide({ params }: GuidePageProps) {
  const { slug } = await params;
  return guides.find((guide) => guide.slug === slug) ?? notFound();
}

export async function generateMetadata(props: GuidePageProps) {
  const guide = await getGuide(props);
  return publicPageMetadata(
    guidePath(guide.slug), `${t(guide.title)} · ${t("app.name")}`, t(guide.summary),
  );
}

function GuideParagraph({ guide, text }: { guide: Guide; text: string }) {
  return <p>{text.split(/(\{\w+\})/u).map((part, index) => {
    if (!part.startsWith("{")) return part;
    const name = part.slice(1, -1);
    if (Object.hasOwn(guide.controls, name)) {
      return <strong key={index}>{t(guide.controls[name].label)}</strong>;
    }
    const link = guide.links?.[name];
    if (link) return <Link key={index} href={link.href} className="hb-link">{t(link.label)}</Link>;
    if (guide.text && Object.hasOwn(guide.text, name)) return guide.text[name];
    return Object.hasOwn(guide.numbers, name) ? guide.numbers[name].toLocaleString("en-US") : part;
  })}</p>;
}

export default async function GuidePage(props: GuidePageProps) {
  const guide = await getGuide(props);
  const title = t(guide.title);
  const path = guidePath(guide.slug);
  return (
    <PublicShell>
      <PublicPageSchema path={path} name={title} />
      <div className="hb-crumbs">
        <Link href={guidesIndex.path} className="hb-link">{t(guidesIndex.title)}</Link>
      </div>
      <article className="hb-prose" aria-labelledby="guide-title">
        <h1 className="hb-h1" id="guide-title">{title}</h1>
        {guide.steps.map((step) => (
          <section className="hb-stack-sm" key={step.title}>
            <h2>{t(step.title)}</h2>
            {step.paragraphs.map((paragraph) => (
              <GuideParagraph key={paragraph} guide={guide} text={t(paragraph)} />
            ))}
          </section>
        ))}
      </article>
    </PublicShell>
  );
}
