import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/server";

const limitsTtlMs = 3 * 60_000;
const retryMs = 5_000;
export type AgreementLimits = { daily: number; monthly: number };
let defaults: AgreementLimits | undefined;
let refreshAt = 0;
let inFlight: Promise<AgreementLimits | undefined> | undefined;

async function readLimits() {
  const { data, error } = await getSupabaseAdmin().from("agreement_limit_defaults")
    .select("daily_limit, monthly_limit").eq("singleton", true).single();
  if (error || !data) throw new Error("Missing agreement limit defaults.");
  return { daily: data.daily_limit, monthly: data.monthly_limit };
}

export async function getPublicAgreementLimits() {
  return refreshAt > Date.now() ? defaults : await (inFlight ??= readLimits()
    .then((latest) => {
      defaults = latest;
      refreshAt = Date.now() + limitsTtlMs;
      return latest;
    }).catch(() => {
      refreshAt = Date.now() + retryMs;
      return defaults;
    }).finally(() => { inFlight = undefined; }));
}
