import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { finalizeDocumentUpload, uploadErrorResponse } from "@/lib/data/real/documents";
import { requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    requireMutationOrigin(request.headers);
    const auth = await requireCurrentWorkspace(request.headers.get("x-inwitness-workspace") ?? "", "documents:write");
    const ticket = request.headers.get("x-inwitness-ticket");
    if (ticket) return Response.json(await finalizeDocumentUpload(auth, ticket, request), { status: 201 });
    const control = await request.json().catch(() => null);
    if (typeof control?.ticket !== "string") throw createNotFoundAuthzError();
    return Response.json(await finalizeDocumentUpload(auth, control.ticket), { status: 201 });
  } catch (error) {
    return uploadErrorResponse(error);
  }
}
