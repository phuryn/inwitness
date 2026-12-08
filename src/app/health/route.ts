import { emailLeaseMs } from "@/lib/email/outbox-timing";
import { DOCUMENT_BUCKET } from "@/lib/domain/library-files";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { getServerEnv } from "@/lib/env";
import { certificateCovers } from "@/lib/pdf/seal-material";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const maxOverdueSeconds = 15 * 60;
const probeTimeoutMs = 2_000;
const probeTtlMs = 5_000;
type Client = ReturnType<typeof getSupabaseAdmin>;
let cached: { result: Awaited<ReturnType<typeof probe>>; expires: number } | undefined;
let inFlight: ReturnType<typeof probe> | undefined;

async function checkDatabase(client: Client) {
  const { error } = await client.from("workspaces").select("id", { head: true }).limit(1);
  return !error;
}

async function checkEmail(client: Client, now: number) {
  const [pending, expired] = await Promise.all([
    client.from("deliverable_email_outbox").select("next_at").eq("status", "pending")
      .lte("next_at", new Date(now).toISOString()).order("next_at").limit(1).maybeSingle(),
    client.from("deliverable_email_outbox").select("claimed_at").eq("status", "sending")
      .lte("claimed_at", new Date(now - emailLeaseMs).toISOString()).order("claimed_at").limit(1).maybeSingle(),
  ]);
  if (pending.error || expired.error) return { ok: false, oldestDueAgeSeconds: null };
  const pendingDue = pending.data ? Date.parse(pending.data.next_at) : Infinity;
  const leaseDue = expired.data?.claimed_at ? Date.parse(expired.data.claimed_at) + emailLeaseMs : Infinity;
  const oldestDue = Math.min(pendingDue, leaseDue);
  const oldestDueAgeSeconds = oldestDue === Infinity ? null : (now - oldestDue) / 1000;
  return { ok: oldestDueAgeSeconds === null || oldestDueAgeSeconds <= maxOverdueSeconds, oldestDueAgeSeconds };
}

async function checkStorage(client: Client) {
  const { data, error } = await client.storage.getBucket(DOCUMENT_BUCKET);
  return !error && data?.public === false;
}

async function checkConversion(signal: AbortSignal) {
  const base = getServerEnv().GOTENBERG_URL;
  if (!base) return false;
  // Gotenberg 8's private health route answers HEAD without Basic auth.
  const url = new URL("health", base.replace(/\/?$/, "/"));
  const response = await fetch(url, { method: "HEAD", cache: "no-store", redirect: "error", signal });
  return response.status === 200;
}

async function probe() {
  const now = Date.now();
  const signal = AbortSignal.timeout(probeTimeoutMs);
  const client = Promise.resolve().then(() => getSupabaseAdmin(signal));
  const [databaseOk, email, storageOk, conversionOk] = await Promise.all([
    client.then(checkDatabase).catch(() => false),
    client.then((admin) => checkEmail(admin, now)).catch(() => ({ ok: false, oldestDueAgeSeconds: null })),
    client.then(checkStorage).catch(() => false),
    checkConversion(signal).catch(() => false),
  ]);
  let sealOk = false;
  try {
    const material = getServerEnv().seal;
    sealOk = !!material && certificateCovers(material.certificate, now, 30);
  } catch {
    // A health probe can outlive the configuration that was valid at boot.
  }
  const ok = databaseOk && email.ok && sealOk && storageOk && conversionOk;
  return {
    ok, database: { ok: databaseOk }, email, seal: { ok: sealOk },
    storage: { ok: storageOk }, conversion: { ok: conversionOk },
  };
}

export async function GET() {
  const result = cached && cached.expires > Date.now() ? cached.result : await (inFlight ??= probe()
    .then((result) => {
      cached = { result, expires: Date.now() + probeTtlMs };
      return result;
    }).finally(() => { inFlight = undefined; }));
  return Response.json(result, {
    status: result.ok ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
