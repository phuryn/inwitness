import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { uploadErrorResponse } from "@/lib/data/real/documents";
import { finalizeLibraryUpload, issueLibraryUpload } from "@/lib/data/real/library";
import { requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";
import { postsPdf } from "@/lib/data/real/upload-client";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    requireMutationOrigin(request.headers);
    const auth = await requireCurrentWorkspace(request.headers.get("x-inwitness-workspace") ?? "", "documents:write");
    const headers = { "cache-control": "private, no-store" };
    const ticket = request.headers.get("x-inwitness-ticket");
    if (ticket) return Response.json({ id: await finalizeLibraryUpload(auth, ticket, request) }, { status: 201, headers });
    const input = await request.json().catch(() => null);
    if (typeof input?.ticket === "string") {
      return Response.json({ id: await finalizeLibraryUpload(auth, input.ticket) }, { status: 201, headers });
    }
    if (typeof input?.fileName !== "string") throw createNotFoundAuthzError();
    return Response.json(await issueLibraryUpload(
      auth, input.fileName, input.size, input.target, postsPdf(request.headers),
    ), { status: 201, headers });
  } catch (error) {
    return uploadErrorResponse(error);
  }
}
