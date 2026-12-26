"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AppShell } from "@/components/shell/AppShell";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { DocThumb, EmptyState, Tag } from "@/components/ui/Primitives";
import { formatDate, t } from "@/i18n";
import type { Organization } from "@/lib/data/types";
import type { TemplateCard } from "@/lib/data/real/templates";
import { folderDestinations, libraryHref, type Folder } from "@/lib/domain/library";
import { readTemplatesMine, selectListFilters } from "@/lib/domain/list-filters";

export function TemplatesWorkspace({ folders, organization, templates }: {
  folders: Folder[]; organization: Organization; templates: TemplateCard[];
}) {
  const mine = readTemplatesMine(useSearchParams());
  const router = useRouter();
  const visible = mine ? templates.filter((template) => template.mine) : templates;
  const paths = new Map(folderDestinations(folders).map(({ id, path }) => [id, path]));
  const create = <ButtonLink href="/templates/new" variant="primary"><Icon name="plus" />{t("templates.new")}</ButtonLink>;

  return <AppShell activeTemplates folders={folders}>
    <div className="hb-stack">
      <div className="hb-head hb-head-flush">
        <div className="hb-head-text">
          <h1 className="hb-h1">{t("templates.title")}</h1>
          <p className="hb-sub">{t("templates.intro", { organization: organization.name })}</p>
        </div>
        <div className="hb-row">
          <div className="hb-seg" role="group" aria-label={t("templates.whose")}>
            <button type="button" className="hb-seg-item" aria-pressed={mine} onClick={() => selectListFilters({ owner: "mine" })}>{t("templates.mine")}</button>
            <button type="button" className="hb-seg-item" aria-pressed={!mine} onClick={() => selectListFilters({ owner: null })}>{t("shell.nav.all")}</button>
          </div>
          {create}
        </div>
      </div>
      {visible.length ? <div className="hb-cols-2 hb-cols-stretch">
        {visible.map((row) => <article key={row.id} className="hb-card hb-card-actions">
          <div className="hb-doc"><DocThumb size="md" /><div className="hb-doc-text">
            <h2 className="hb-h2">{row.format === "markdown"
              ? <Link className="hb-row-title" href={`/templates/${row.id}`} prefetch={false}>{row.name}</Link> : row.name}</h2>
            {row.format === "markdown" ? <div className="hb-inline">
              <Tag>{t("templates.markdown")}</Tag><span className="hb-meta">{t("templates.savedByAgent")}</span>
            </div> : <span className="hb-meta">{t("templates.documentLanguage", { language: row.language ?? "" })}</span>}
          </div></div>
          <p className="hb-meta">{t("templates.rolesSummary", {
            roles: row.roles.map(({ kind, label }) => kind === "copy" ? t("templates.copyLabel", { role: label }) : label).join(", "),
          })}</p>
          <div className="hb-inline hb-meta">
            <Link className="hb-link hb-inline" href={libraryHref(row.folderId)}>
              <Icon name="folder" size="sm" />{paths.get(row.folderId ?? "") ?? t("library.top")}
            </Link>
            <span aria-hidden="true">·</span><span className="hb-inline"><Icon name="user" size="sm" />{row.authorName}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={row.lastUsedAt ?? row.createdAt}>
              {t(row.lastUsedAt ? "templates.lastUsed" : "templates.added", {
                date: formatDate(row.lastUsedAt ?? row.createdAt, organization.timezone),
              })}
            </time>
            <span aria-hidden="true">·</span><span>
              {t(row.usedCount === 0 ? "templates.usedNone" : row.usedCount === 1 ? "templates.usedOnce" : "templates.usedTimes", { count: row.usedCount })}
            </span>
            {row.needsReview && <p className="hb-row hb-meta">
              <Icon name="info" size="sm" />{t("templates.edited", { date: formatDate(row.updatedAt, organization.timezone), name: row.editorName })}
            </p>}
          </div>
          <div className="hb-row-actions">
            {row.format === "pdf" && row.editable && <Button variant="icon" aria-label={t("templates.edit", { name: row.name })}
              onClick={() => router.push(`/templates/${row.id}`)}><Icon name="pen" /></Button>}
            <ButtonLink href={`/templates/${row.id}/use`}><Icon name="arrowRight" />{t("templates.use")}</ButtonLink>
          </div>
        </article>)}
      </div> : <EmptyState icon="copy" title={t(mine && templates.length ? "templates.emptyMine" : "templates.empty")}
        body={t("templates.emptyHelp")} />}
    </div>
  </AppShell>;
}
