import type { ReactNode } from "react";
import { t, type TranslationKey } from "@/i18n";
import { publicPageMetadata, type PublicPath } from "@/lib/public-metadata";
import { PublicShell } from "./PublicShell";
import { PublicPageSchema } from "./PublicPageSchema";

export function legalMetadata(path: PublicPath, title: TranslationKey, description: TranslationKey) {
  return publicPageMetadata(path, `${t(title)} — ${t("app.name")}`, t(description));
}

export function LegalPage({ path, title, updated = "legal.lastUpdated", children }: {
  path: PublicPath; title: TranslationKey; updated?: TranslationKey; children: ReactNode;
}) {
  return <PublicShell>
    <PublicPageSchema path={path} name={t(title)} />
    <article className="hb-prose">
      <div className="hb-stack-xs">
        <h1 className="hb-h1">{t(title)}</h1>
        <p className="hb-meta">{t(updated)}</p>
      </div>
      {children}
    </article>
  </PublicShell>;
}

export function LegalSection({ heading, paragraphs, id }: { heading?: TranslationKey; paragraphs: readonly TranslationKey[]; id?: string }) {
  return <>
    {heading && <h2 id={id}>{t(heading)}</h2>}
    {paragraphs.map((key) => <p key={key}>{t(key)}</p>)}
  </>;
}
