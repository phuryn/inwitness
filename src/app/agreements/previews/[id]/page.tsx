import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { PreviewPages } from "@/components/pdf/PreviewPages";
import { AppShell } from "@/components/shell/AppShell";
import { Card } from "@/components/ui/Primitives";
import { formatDateTime, t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { readOwnedRender, renderIsUnavailable, renderPreviewPath, validPreviewProof } from "@/lib/mcp/render-preview";

export const metadata: Metadata = {
  title: `${t("mcpPreview.title")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function RenderPreviewPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ preview?: string | string[] }>;
}) {
  const { id } = await params;
  const { preview } = await searchParams;
  const path = renderPreviewPath(id);
  const returnPath = typeof preview === "string" && /^[a-f0-9]{64}$/.test(preview) ? `${path}?preview=${preview}` : path;
  const ctx = await requireMemberPage(returnPath);
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  if (!z.uuid().safeParse(id).success) notFound();

  const render = await readOwnedRender(ctx.auth, id);
  if (!render && !validPreviewProof(ctx.auth, id, preview)) notFound();
  const visible = render && !await renderIsUnavailable(render) ? render : null;
  return (
    <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
      <AppShell hideRail>
        <div className="hb-stack">
          {visible ? (
            <>
              <header className="hb-stack-sm">
                <h1 className="hb-h1">{visible.title}</h1>
                <p className="hb-meta">{t("mcpPreview.expires", {
                  date: formatDateTime(visible.expires_at, ctx.organization.timezone),
                })}</p>
              </header>
              <div className="hb-cols-main">
                <PreviewPages key={visible.id} pdfUrl={path + "/pdf"} pageCount={visible.page_count}
                  roles={visible.roles} fields={visible.fields} />
                <div className="hb-stack">
                  <Card labelledBy="preview-roles">
                    <div className="hb-stack-sm">
                      <h2 className="hb-h2" id="preview-roles">{t("mcpPreview.roles")}</h2>
                      <ul className="hb-stack-sm">
                        {visible.roles.map((role) => (
                          <li className="hb-stack-xs" key={role.id}>
                            <h3 className="hb-strong">{role.label}</h3>
                            {role.kind === "copy" ? <p className="hb-meta">{t("mcpPreview.copy")}</p> : (
                              <ul className="hb-stack-xs">
                                {visible.fields.filter(({ signerId }) => signerId === role.id).map((field) => {
                                  const type = t(`editor.fieldType.${field.type}`);
                                  const details = {
                                    type, page: field.rect.page,
                                    requirement: t(field.required ? "mcpPreview.required" : "mcpPreview.optional"),
                                  };
                                  return (
                                    <li className="hb-meta" key={field.id}>
                                      {field.label === type ? t("mcpPreview.fieldTypePage", details)
                                        : t("mcpPreview.fieldPage", { ...details, field: field.label })}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Card>
                  {visible.warnings.length > 0 && (
                    <Card labelledBy="preview-warnings">
                      <div className="hb-stack-sm">
                        <h2 className="hb-h2" id="preview-warnings">{t("mcpPreview.warnings")}</h2>
                        <ul className="hb-stack-sm">
                          {visible.warnings.map(({ code, message, line, text }, index) => {
                            const warning = code === "BRACKET_PLACEHOLDER" && text
                              ? t("mcpPreview.bracketPlaceholder", { text }) : message;
                            return (
                              <li key={`${code}-${index}`}>
                                {line === undefined ? warning : t("mcpPreview.warningLine", { line, message: warning })}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    </Card>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <h1 className="hb-h1">{t("mcpPreview.title")}</h1>
              <p>{t("mcpPreview.unavailable")}</p>
            </>
          )}
        </div>
      </AppShell>
    </MemberDataBridge>
  );
}
