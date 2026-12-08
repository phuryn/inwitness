import { t } from "@/i18n";
import { AuthzError } from "@/lib/auth/errors";
import { frozenPdfResponse, requireMemberDocument } from "@/lib/data/real/documents";
import { requireCurrentWorkspace } from "@/lib/data/real/request";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const workspace = request.headers.get("x-inwitness-workspace") ?? "";
    const auth = await requireCurrentWorkspace(workspace, "documents:read");
    const document = await requireMemberDocument(id, auth);
    return await frozenPdfResponse(document);
  } catch (error) {
    const status = error instanceof AuthzError ? error.status : 500;
    return Response.json({ error: status === 404 ? t("detail.notFoundTitle") : t("b2.documentReadFailed") }, { status });
  }
}
