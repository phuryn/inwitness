import { t } from "@/i18n";
import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { verifySession } from "@/lib/auth/session";
import { stagedPath, storedPdfResponse } from "@/lib/data/real/documents";
import { checkedId } from "@/lib/data/real/library";
import { isPdfTemplate, requireWorkspaceTemplate, templateFileResponse } from "@/lib/data/real/templates";
import { readTemplatePreview } from "@/lib/mcp/document-render";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifySession();
    if (auth.kind !== "active") throw createNotFoundAuthzError();
    const template = await requireWorkspaceTemplate(auth, (await params).id);
    if (isPdfTemplate(template)) return await templateFileResponse(template);
    const renderId = checkedId(new URL(request.url).searchParams.get("render"));
    const render = await readTemplatePreview(auth, template, renderId);
    if (!render) throw createNotFoundAuthzError();
    return await storedPdfResponse({
      path: stagedPath(render.workspace_id, render.id, "pdf"), fileName: `${render.title}.pdf`,
      byteSize: render.byte_size, expectedSha256: render.pdf_sha256,
      disposition: "inline", errorMessage: t("templates.pagesUnavailable"),
    });
  } catch (error) {
    return new Response(null, {
      status: error instanceof AuthzError ? error.status : 503,
      headers: { "cache-control": "private, no-store" },
    });
  }
}
