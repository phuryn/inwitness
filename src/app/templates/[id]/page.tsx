import { notFound } from "next/navigation";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PreviewPages } from "@/components/pdf/PreviewPages";
import { AppShell } from "@/components/shell/AppShell";
import { TemplateDeleteButton } from "@/components/templates/TemplateDeleteDialog";
import { TemplateSettingsForm } from "@/components/templates/TemplateSettingsForm";
import { ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Avatar, Card } from "@/components/ui/Primitives";
import { formatDate, t } from "@/i18n";
import { canEditTemplate } from "@/lib/auth/permissions";
import { requireMemberPage } from "@/lib/auth/require-member";
import { listFolders } from "@/lib/data/real/library";
import { isPdfTemplate, requireWorkspaceTemplate } from "@/lib/data/real/templates";
import { getInitials } from "@/lib/domain/rules";
import { markdownTemplateDefinitionSchema, templateDefinitionSchema, templateSignerSlot } from "@/lib/domain/templates";
import { McpError } from "@/lib/mcp/access";
import { renderTemplatePreview } from "@/lib/mcp/document-render";
import { readTemplateVersion } from "@/lib/mcp/markdown-templates";
import { templatePageError } from "../template-page";

export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const href = `/templates/${encodeURIComponent(id)}`;
  const ctx = await requireMemberPage(href, "documents:read", { hideFromNonMembers: true });
  if (ctx.state !== "ready") notFound();
  const row = await requireWorkspaceTemplate(ctx.auth, id).catch(templatePageError);
  const editable = canEditTemplate(ctx.auth, row);
  if (isPdfTemplate(row)) {
    if (!editable) notFound();
    const folders = await listFolders(ctx.auth);
    return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
      <TemplateSettingsForm key={`${row.id}:${row.revision}`} workspace={ctx.auth.workspaceId} folders={folders} backHref="/templates"
        existing={{ id: row.id, revision: row.revision }} document={{ name: row.file_name, url: `${href}/file` }}
        initial={{ name: row.name, language: row.language, folderId: row.folder_id, saveFolderId: row.save_folder_id,
          definition: templateDefinitionSchema.parse(row.definition) }} />
    </MemberDataBridge>;
  }

  const { roles, variables } = markdownTemplateDefinitionSchema.parse(row.definition);
  const slots = new Map(roles.filter(({ kind }) => kind === "signer")
    .map(({ id }, index) => [id, templateSignerSlot(index)]));
  const preview = await (async () => {
    try {
      const { source } = await readTemplateVersion(ctx.auth, row.id, row.revision);
      const values = Object.fromEntries(variables.map(({ id, label, default: defaultValue }) => [
        id, defaultValue ?? `[${[...label].slice(0, 253).join("")}]`,
      ]));
      const result = await renderTemplatePreview(ctx.auth, row, { source, values });
      return "row" in result ? { render: result.row } : {};
    } catch (error) {
      return { retryAfter: error instanceof McpError ? error.retryAfter : undefined };
    }
  })();

  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
    <AppShell hideRail>
      <div className="hb-stack">
        <div className="hb-head hb-head-flush">
          <div className="hb-head-text">
            <h1 className="hb-h1">{row.name}</h1>
            <p className="hb-sub">{t("templates.markdownByAgent")}</p>
            <div className="hb-inline hb-meta">
              <span>{t("templates.markdownAuthor", { author: row.author_name })}</span>
              <span aria-hidden="true">·</span><span>{t("templates.markdownVersion", { version: row.revision })}</span>
              <span aria-hidden="true">·</span><time dateTime={row.updated_at}>
                {t("templates.markdownUpdated", { date: formatDate(row.updated_at, ctx.organization.timezone) })}
              </time>
            </div>
          </div>
          <div className="hb-row">
            <ButtonLink href={`${href}/use`} variant="primary">{t("templates.use")}</ButtonLink>
            <ButtonLink href={`${href}/source`} download prefetch={false}><Icon name="download" />{t("templates.downloadMarkdown")}</ButtonLink>
          </div>
        </div>
        <div className="hb-cols-main">
          {preview.render ? <PreviewPages key={preview.render.id} pdfUrl={`${href}/file?render=${preview.render.id}`}
            pageCount={preview.render.page_count} roles={preview.render.roles} fields={preview.render.fields}
            loadError={t("templates.pagesUnavailable")} /> : <Card>
            <p>{t("templates.pagesUnavailable")}</p>
            {preview.retryAfter && <p className="hb-meta">{t("templates.renderRetry", { seconds: preview.retryAfter })}</p>}
          </Card>}
          <div className="hb-stack">
            <Card labelledBy="template-roles">
              <h2 className="hb-h2" id="template-roles">{t("templates.roles")}</h2>
              <ul className="hb-stack-sm">
                {roles.map(({ id, label, kind }) => <li className="hb-row" key={id}>
                  <Avatar initials={getInitials(label)} signerSlot={slots.get(id)} />
                  <span>{label}</span>
                  {kind === "copy" && <span className="hb-meta">{t("mcpPreview.copy")}</span>}
                </li>)}
              </ul>
            </Card>
            {variables.length > 0 && <Card labelledBy="template-variables">
              <h2 className="hb-h2" id="template-variables">{t("templates.askedWhenSending")}</h2>
              <ul className="hb-stack-xs">{variables.map(({ id, label, required, default: defaultValue }) =>
                <li key={id}>
                  <div className="hb-inline">{label}
                    {required && <span className="hb-meta">{t("mcpPreview.required")}</span>}
                  </div>
                  {defaultValue !== undefined && <p className="hb-meta hb-reason">{defaultValue === ""
                    ? t("templates.variableDefaultEmpty") : `${t("templates.variableDefault")} · ${defaultValue}`}</p>}
                </li>)}</ul>
            </Card>}
            <p className="hb-help">{t("templates.markdownHelp")}</p>
          </div>
        </div>
        <div className="hb-foot">
          <ButtonLink href="/templates"><Icon name="arrowLeft" />{t("wizard.back")}</ButtonLink>
          {editable && <TemplateDeleteButton workspace={ctx.auth.workspaceId} id={row.id} revision={row.revision} name={row.name} />}
        </div>
      </div>
    </AppShell>
  </MemberDataBridge>;
}
