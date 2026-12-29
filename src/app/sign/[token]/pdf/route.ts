import { AgreementClosedError, AuthzError } from "@/lib/auth/errors";
import { requireSigner } from "@/lib/auth/guards";
import { getSigningDocument } from "@/lib/data/real/signing";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    return await getSigningDocument(await requireSigner((await params).token));
  } catch (error) {
    if (error instanceof AgreementClosedError && error.closure.status !== "completed") {
      return new Response(error.message, { status: 410, headers: { "cache-control": "private, no-store" } });
    }
    if (error instanceof AuthzError) return new Response("Not found.", { status: 404, headers: { "cache-control": "private, no-store" } });
    throw error;
  }
}
