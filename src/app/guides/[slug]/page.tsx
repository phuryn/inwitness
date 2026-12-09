import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicPageSchema } from "@/components/shell/PublicPageSchema";
import { PublicShell } from "@/components/shell/PublicShell";
import { Icon } from "@/components/ui/Icon";
import { StateTag } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import { type Guide, guidePath, guides, guidesIndex } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/public-metadata";
import { GuideIllustration } from "../GuideIllustration";

type GuidePageProps = PageProps<"/guides/[slug]">;
const overviewLabels = ["guides.overview.need", "guides.overview.steps", "guides.overview.result"] as const;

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
      <article className="hb-prose hb-guide-article" aria-labelledby="guide-title">
        <h1 className="hb-h1" id="guide-title">{title}</h1>
        <section className="hb-guide-overview" aria-labelledby="guide-overview">
          <h2 id="guide-overview">{t("guides.overview")}</h2>
          <dl>
            {overviewLabels.map((label, index) => <div key={label}>
              <dt>{t(label)}</dt>
              <dd>{t(guide.atGlance[index])}</dd>
            </div>)}
          </dl>
        </section>
        {guide.steps.map((step, index) => (
          <section className="hb-stack-sm hb-guide-step" key={step.title}>
            <h2><span className="hb-guide-step-number" aria-hidden="true">{index + 1}</span>{t(step.title)}</h2>
            {step.paragraphs.map((paragraph) => (
              <GuideParagraph key={paragraph} guide={guide} text={t(paragraph)} />
            ))}
            {step.flow && <ol className="hb-guide-flow" role="list">
              {step.flow.map((label) => <li key={label}>{t(label)}</li>)}
            </ol>}
            {step.legend && <dl className="hb-guide-legend">
              {step.legend.map(({ label, name, state, icon, description }) => <div key={label}>
                <dt><StateTag state={state} icon={icon}>{t(label, name ? { name } : undefined)}</StateTag></dt>
                <dd>{t(description)}</dd>
              </div>)}
            </dl>}
            {guide.pictures.filter(({ step: key }) => key === step.title).map((picture) => (
              <GuideIllustration key={picture.id} picture={picture} eager={picture === guide.pictures[0]} />
            ))}
            {step.note && <aside className="hb-guide-note" data-tone={step.note.tone}>
              <Icon name={step.note.tone === "tip" ? "info" : "alertCircle"} />
              <div className="hb-stack-xs">
                <span className="hb-label">{t(step.note.tone === "tip" ? "guides.tip" : "guides.caution")}</span>
                <p>{t(step.note.text)}</p>
              </div>
            </aside>}
          </section>
        ))}
      </article>
    </PublicShell>
  );
}
