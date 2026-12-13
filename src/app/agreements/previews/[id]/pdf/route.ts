import { z } from "zod";
import { hasPermission } from "@/lib/auth/permissions";
import { verifySession } from "@/lib/auth/session";
import { readOwnedRender, readRenderPdf, renderIsUnavailable } from "@/lib/mcp/render-preview";

const headers = { "cache-control": "private, no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await verifySession();
  const { id } = await params;
  if (auth.kind !== "active" || !hasPermission(auth.orgRole, "agreements:read") || !z.uuid().safeParse(id).success) {
    return new Response(null, { status: 404, headers });
  }
  const render = await readOwnedRender(auth, id);
  if (!render) return new Response(null, { status: 404, headers });
  if (await renderIsUnavailable(render)) return new Response(null, { status: 410, headers });
  return new Response(await readRenderPdf(render), {
    headers: { ...headers, "content-type": "application/pdf", "x-content-type-options": "nosniff" },
  });
}
