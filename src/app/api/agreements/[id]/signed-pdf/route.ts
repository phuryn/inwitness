import { t } from "@/i18n";
import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { verifySession } from "@/lib/auth/session";
import { completionFileKind } from "@/lib/data/completion-files";
import { visibleAgreementRow } from "@/lib/data/real/agreements";
import { completionFileResponse } from "@/lib/data/real/completion-proof";
import { originalDocumentResponse } from "@/lib/data/real/documents";
import { checkDb } from "@/lib/data/real/request";
import { getSupabaseAdmin } from "@/lib/supabase/server";

function missing() {
  return new Response(t("auth.notFound"), {
    status: 404, headers: { "cache-control": "private, no-store", "referrer-policy": "no-referrer" },
  });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await verifySession();
  if (session.kind !== "active") return missing();
  try {
    const row = await visibleAgreementRow((await params).id, session);
    const selection = new URL(request.url).searchParams.get("file");
    if (selection === "original" && row.status === "completed" && row.certificate_required) {
      const { data: document, error } = await getSupabaseAdmin().from("documents").select()
        .eq("workspace_id", row.workspace_id).eq("id", row.document_id).maybeSingle();
      checkDb(error);
      if (!document) throw createNotFoundAuthzError();
      return await originalDocumentResponse(document);
    }
    const file = completionFileKind(selection);
    if (!file) throw createNotFoundAuthzError();
    return await completionFileResponse(row, file);
  } catch (error) {
    if (error instanceof AuthzError) return missing();
    throw error;
  }
}
