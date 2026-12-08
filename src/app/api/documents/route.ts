import { t } from "@/i18n";
import { issueDocumentUpload, readUpload, saveUploadedDocument, uploadErrorResponse } from "@/lib/data/real/documents";
import { requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    requireMutationOrigin(request.headers);
    const workspace = request.headers.get("x-inwitness-workspace") ?? "";
    const auth = await requireCurrentWorkspace(workspace, "documents:write");
    let fileName: string;
    try {
      fileName = decodeURIComponent(request.headers.get("x-inwitness-filename") ?? "");
    } catch {
      return Response.json({ error: t("b2.uploadFileType") }, { status: 400 });
    }
    if (request.headers.get("content-type")?.split(";")[0] === "application/json") {
      const control = await request.json().catch(() => null);
      return Response.json(await issueDocumentUpload(auth, fileName, control?.size), {
        status: 201, headers: { "cache-control": "no-store" },
      });
    }
    const document = await saveUploadedDocument(auth, fileName, await readUpload(request));
    return Response.json(document, { status: 201 });
  } catch (error) {
    return uploadErrorResponse(error);
  }
}
