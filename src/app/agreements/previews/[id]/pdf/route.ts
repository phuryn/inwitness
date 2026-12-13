import { z } from "zod";
import { t } from "@/i18n";
import { hasPermission } from "@/lib/auth/permissions";
import { verifySession } from "@/lib/auth/session";
import { stagedPath, storedPdfResponse } from "@/lib/data/real/documents";
import { readOwnedRender, renderIsUnavailable } from "@/lib/mcp/render-preview";

const headers = { "cache-control": "private, no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await verifySession();
  const { id } = await params;
  if (auth.kind !== "active" || !hasPermission(auth.orgRole, "agreements:read") || !z.uuid().safeParse(id).success) {
    return new Response(null, { status: 404, headers });
  }
  const render = await readOwnedRender(auth, id);
  if (!render) return new Response(null, { status: 404, headers });
  try {
    if (await renderIsUnavailable(render)) return new Response(null, { status: 410, headers });
    return await storedPdfResponse({
      path: stagedPath(render.workspace_id, render.id, "pdf"), fileName: `${render.title}.pdf`,
      byteSize: render.byte_size, expectedSha256: render.pdf_sha256,
      disposition: "inline", errorMessage: t("b2.documentReadFailed"),
    });
  } catch {
    const unavailable = await renderIsUnavailable(render).catch(() => false);
    return new Response(null, { status: unavailable ? 410 : 503, headers });
  }
}
