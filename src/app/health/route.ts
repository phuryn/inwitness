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
let lastOk = true;

async function checkDatabase(client: Client) {
  const { error, status } = await client.from("workspaces").select("id", { head: true }).limit(1);
  // The SDK turns an empty 404 into a 204 without an error, so only a 200 proves the table answered.
  return !error && status === 200;
}

async function checkEmail(client: Client, now: number) {
  const dueBy = new Date(now).toISOString();
  const [pending, expired, heldCompletion] = await Promise.all([
    client.from("deliverable_email_outbox").select("next_at").eq("status", "pending")
      .lte("next_at", dueBy).order("next_at").limit(1).maybeSingle(),
    client.from("deliverable_email_outbox").select("claimed_at").eq("status", "sending")
      .lte("claimed_at", new Date(now - emailLeaseMs).toISOString()).order("claimed_at").limit(1).maybeSingle(),
    // Completion receipts cannot be claimed until the required certificate is published.
    // A workspace pause holds only the copy recipients' completion mail.
    client.from("email_outbox").select(`next_at,
      agreements!email_outbox_agreement_fkey!inner(),
      paused:agreements!email_outbox_agreement_fkey(
        workspace_members!inner(workspaces!inner(workspace_agreement_limits!inner()))
      )`)
      .eq("kind", "completion").eq("status", "pending").lte("next_at", dueBy)
      .eq("agreements.certificate_required", true).is("agreements.certificate_sha256", null)
      .not("paused.workspace_members.workspaces.workspace_agreement_limits.pause_reason", "is", null)
      .or("copy_recipient_id.is.null,paused.is.null")
      .order("next_at").limit(1).maybeSingle(),
  ]);
  if (pending.error || expired.error || heldCompletion.error) return { ok: false, oldestDueAgeSeconds: null };
  const pendingDue = pending.data ? Date.parse(pending.data.next_at) : Infinity;
  const leaseDue = expired.data?.claimed_at ? Date.parse(expired.data.claimed_at) + emailLeaseMs : Infinity;
  const heldDue = heldCompletion.data ? Date.parse(heldCompletion.data.next_at) : Infinity;
  const oldestDue = Math.min(pendingDue, leaseDue, heldDue);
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
  const started = performance.now();
  const elapsedMs: Record<string, number> = {};
  const timed = <T>(name: string, work: Promise<T>) =>
    work.finally(() => { elapsedMs[name] = Math.round(performance.now() - started); });
  const signal = AbortSignal.timeout(probeTimeoutMs);
  const client = Promise.resolve().then(() => getSupabaseAdmin(signal));
  const [databaseOk, email, storageOk, conversionOk] = await Promise.all([
    timed("database", client.then(checkDatabase)).catch(() => false),
    timed("email", client.then((admin) => checkEmail(admin, now))).catch(() => ({ ok: false, oldestDueAgeSeconds: null })),
    timed("storage", client.then(checkStorage)).catch(() => false),
    timed("conversion", checkConversion(signal)).catch(() => false),
  ]);
  let sealOk = false;
  try {
    const material = getServerEnv().seal;
    sealOk = !!material && certificateCovers(material.certificate, now, 30);
  } catch {
    // A health probe can outlive the configuration that was valid at boot.
  }
  const ok = databaseOk && email.ok && sealOk && storageOk && conversionOk;
  if (!ok) {
    const flags = { database: databaseOk, email: email.ok, seal: sealOk, storage: storageOk, conversion: conversionOk };
    // Names and timings only, on one line so a log filter on the prefix keeps them.
    console.warn(`Health probe failed ${JSON.stringify({
      failed: Object.entries(flags).filter(([, passed]) => !passed).map(([name]) => name),
      elapsedMs, timedOut: signal.aborted,
    })}`);
  }
  return {
    ok, database: { ok: databaseOk }, email, seal: { ok: sealOk },
    storage: { ok: storageOk }, conversion: { ok: conversionOk },
  };
}

export async function GET() {
  const result = cached && cached.expires > Date.now() ? cached.result : await (inFlight ??= probe()
    .then((result) => {
      // The first failure after a pass is not reused, so a monitor's confirming re-check probes again;
      // a repeated failure is reused like a pass, keeping public callers to one probe set per window.
      if (result.ok || !lastOk) cached = { result, expires: Date.now() + probeTtlMs };
      lastOk = result.ok;
      return result;
    }).finally(() => { inFlight = undefined; }));
  return Response.json(result, {
    status: result.ok ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
