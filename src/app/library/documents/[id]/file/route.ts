import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { verifySession } from "@/lib/auth/session";
import { libraryFileResponse } from "@/lib/data/real/library";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifySession();
    if (auth.kind !== "active") throw createNotFoundAuthzError();
    const { id } = await params;
    return await libraryFileResponse(auth, id, new URL(request.url).searchParams.has("download"));
  } catch (error) {
    return new Response(null, {
      status: error instanceof AuthzError ? error.status : 503,
      headers: { "cache-control": "private, no-store" },
    });
  }
}
