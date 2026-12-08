import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { verifySession } from "@/lib/auth/session";
import { requireTemplate, templateFileResponse } from "@/lib/data/real/templates";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifySession();
    if (auth.kind !== "active") throw createNotFoundAuthzError();
    const { id } = await params;
    return await templateFileResponse(await requireTemplate(auth, id));
  } catch (error) {
    return new Response(null, {
      status: error instanceof AuthzError ? error.status : 503,
      headers: { "cache-control": "private, no-store" },
    });
  }
}
