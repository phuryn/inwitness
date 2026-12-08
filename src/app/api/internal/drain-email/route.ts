import { matchesSecret } from "@/lib/auth/internal-secret";
import { drainDueSigningEmail } from "@/lib/email/signing-outbox";
import { getCronSecret } from "@/lib/env";

export const runtime = "nodejs";

const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const secret = getCronSecret();
  const authorization = request.headers.get("authorization") ?? "";
  if (!matchesSecret(authorization, secret && `Bearer ${secret}`)) {
    return new Response(null, { status: 404, headers });
  }
  try {
    return Response.json({ count: await drainDueSigningEmail() }, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
