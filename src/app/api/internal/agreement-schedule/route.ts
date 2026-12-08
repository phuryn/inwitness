import { matchesSecret } from "@/lib/auth/internal-secret";
import { getInternalSecret } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { drainErasureJobs, sweepAbandonedUploads } from "@/lib/data/real/erasure";

export const runtime = "nodejs";
const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const secret = getInternalSecret("REMINDERS_CRON_SECRET");
  if (!matchesSecret(request.headers.get("authorization"), secret && `Bearer ${secret}`)) {
    return new Response(null, { status: 404, headers });
  }
  try {
    const { data, error } = await getSupabaseAdmin().rpc("run_agreement_schedule");
    if (error) return new Response(null, { status: 503, headers });
    await Promise.all([drainErasureJobs(), sweepAbandonedUploads()]);
    return Response.json(data, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
