import { t } from "@/i18n";
import { AgreementClosedError, AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { completionFileKind } from "@/lib/data/completion-files";
import { completionFileResponse } from "@/lib/data/real/completion-proof";
import { resolveDownloadGrant } from "@/lib/data/real/download-grant";

const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const selection = new URL(request.url).searchParams.get("file");
    const file = completionFileKind(selection);
    const { row, expiresAt } = await resolveDownloadGrant(token);
    if (!file) throw createNotFoundAuthzError();
    if (selection === null && (row.certificate_required || request.headers.get("accept")?.includes("text/html"))) {
      return new Response(null, {
        status: 302, headers: { ...privateHeaders, location: `/download/${encodeURIComponent(token)}/files` },
      });
    }
    return await completionFileResponse(row, file, expiresAt);
  } catch (error) {
    if (error instanceof AgreementClosedError) return new Response(error.message, { status: 410, headers: privateHeaders });
    if (error instanceof AuthzError) return new Response(t("auth.notFound"), {
      status: 404, headers: privateHeaders,
    });
    throw error;
  }
}
