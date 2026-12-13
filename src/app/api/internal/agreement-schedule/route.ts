import { matchesSecret } from "@/lib/auth/internal-secret";
import { getInternalSecret } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { drainErasureJobs, sweepAbandonedUploads, sweepExpiredDocumentRenders } from "@/lib/data/real/erasure";

export const runtime = "nodejs";
const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  const secret = getInternalSecret("REMINDERS_CRON_SECRET");
  if (!matchesSecret(request.headers.get("authorization"), secret && `Bearer ${secret}`)) {
    return new Response(null, { status: 404, headers });
  }
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db.rpc("run_agreement_schedule");
    if (error) return new Response(null, { status: 503, headers });
    await Promise.all([drainErasureJobs(), sweepAbandonedUploads(), sweepExpiredDocumentRenders(), db.rpc("prune_mcp_records").then(({ error }) => {
      if (error) console.error("mcp_retention_failed");
    })]);
    return Response.json(data, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
