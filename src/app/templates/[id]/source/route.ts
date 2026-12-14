import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { verifySession } from "@/lib/auth/session";
import { fileDisposition } from "@/lib/data/real/documents";
import { requireWorkspaceTemplate } from "@/lib/data/real/templates";
import { McpError } from "@/lib/mcp/access";
import { readTemplateVersion } from "@/lib/mcp/markdown-templates";

const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifySession();
    if (auth.kind !== "active") throw createNotFoundAuthzError();
    const template = await requireWorkspaceTemplate(auth, (await params).id);
    if (template.format !== "markdown") throw createNotFoundAuthzError();
    const { name, source } = await readTemplateVersion(auth, template.id, template.revision);
    const safeTitle = name.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]+/gu, " ").trim().replace(/^[.\s]+|[.\s]+$/gu, "");
    const filename = ([...safeTitle.replace(/\.md$/iu, "")].slice(0, 100).join("").trimEnd() || "template") + ".md";
    return new Response(source, {
      headers: { ...headers, "content-type": "text/markdown; charset=utf-8",
        "content-disposition": fileDisposition("attachment", filename) },
    });
  } catch (error) {
    return new Response(null, { status: error instanceof AuthzError || error instanceof McpError ? error.status : 503, headers });
  }
}
