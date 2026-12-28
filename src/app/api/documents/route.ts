import { t } from "@/i18n";
import { issueDocumentUpload, saveUploadedDocument, startDocumentUpload, uploadErrorResponse } from "@/lib/data/real/documents";
import { requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";
import { checkDeclaredUploadSize, readUpload } from "@/lib/data/real/upload-body";
import { postsPdf } from "@/lib/data/real/upload-client";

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
      return Response.json(await issueDocumentUpload(auth, fileName, control?.size, postsPdf(request.headers)), {
        status: 201, headers: { "cache-control": "no-store" },
      });
    }
    await checkDeclaredUploadSize(request);
    const upload = await startDocumentUpload(auth, fileName);
    const document = await saveUploadedDocument(auth, fileName, () => readUpload(request), { id: upload.id, staged: false });
    return Response.json(document, { status: 201 });
  } catch (error) {
    return uploadErrorResponse(error);
  }
}
