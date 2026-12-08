import { AgreementClosedError, AuthzError } from "@/lib/auth/errors";
import { verifySession } from "@/lib/auth/session";
import { getSigningDocument, requireMemberSigner } from "@/lib/data/real/signing";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await verifySession();
  if (session.kind !== "active") return new Response("Not found.", { status: 404 });
  try {
    return await getSigningDocument(await requireMemberSigner((await params).id, session));
  } catch (error) {
    if (error instanceof AgreementClosedError && error.closure.status !== "completed") {
      return new Response(error.message, { status: 410, headers: { "cache-control": "private, no-store" } });
    }
    if (error instanceof AuthzError) return new Response("Not found.", { status: 404 });
    throw error;
  }
}
