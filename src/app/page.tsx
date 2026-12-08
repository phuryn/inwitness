import { t } from "@/i18n";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { publicPageMetadata } from "@/lib/public-metadata";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";
import { Landing } from "./Landing";

const title = `${t("app.name")} — ${t("landing.hero.title")}`;
const description = t("landing.meta.description");
export const metadata = publicPageMetadata("/", title, description);

const limitsTtlMs = 3 * 60_000;
const retryMs = 5_000;
type Limits = { daily: number; monthly: number };
let defaults: Limits | undefined;
let refreshAt = 0;
let inFlight: Promise<Limits | undefined> | undefined;

async function readLimits() {
  const { data, error } = await getSupabaseAdmin().from("agreement_limit_defaults")
    .select("daily_limit, monthly_limit").eq("singleton", true).single();
  if (error || !data) throw new Error("Missing agreement limit defaults.");
  return { daily: data.daily_limit, monthly: data.monthly_limit };
}

async function landingLimits() {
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

export default async function LandingPage() {
  const limits = await landingLimits();
  return <Landing daily={limits?.daily} monthly={limits?.monthly}
    upload={{ megabytes: MAX_UPLOAD_BYTES / 1_000_000, pages: MAX_PDF_PAGES }} />;
}
