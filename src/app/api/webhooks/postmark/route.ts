import { matchesSecret } from "@/lib/auth/internal-secret";
import { bouncedInvitationId } from "@/lib/domain/agreement-schedule";
import { getInternalSecret } from "@/lib/env";
import { scheduleAgreementUpdates } from "@/lib/email/signing-outbox";
import { getSupabaseAdmin } from "@/lib/supabase/server";

export const runtime = "nodejs";
const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  if (!matchesSecret(request.headers.get("x-postmark-webhook-secret"), getInternalSecret("POSTMARK_WEBHOOK_SECRET"))) {
    return new Response(null, { status: 404, headers });
  }
  try {
    const id = bouncedInvitationId(await request.json().catch(() => null));
    if (id) {
      const { data, error } = await getSupabaseAdmin().rpc("record_postmark_bounce", { p_provider_message_id: id });
      if (error) return new Response(null, { status: 503, headers });
      if (data?.id) scheduleAgreementUpdates(data);
    }
    return new Response(null, { status: 200, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
