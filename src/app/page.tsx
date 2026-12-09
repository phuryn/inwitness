import { t } from "@/i18n";
import { getPublicAgreementLimits } from "@/lib/data/real/public-agreement-limits";
import { publicPageMetadata } from "@/lib/public-metadata";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";
import { Landing } from "./Landing";

const title = `${t("app.name")} — ${t("landing.hero.title")}`;
const description = t("landing.meta.description");
export const metadata = publicPageMetadata("/", title, description);

export default async function LandingPage() {
  const limits = await getPublicAgreementLimits();
  return <Landing daily={limits?.daily} monthly={limits?.monthly}
    upload={{ megabytes: MAX_UPLOAD_BYTES / 1_000_000, pages: MAX_PDF_PAGES }} />;
}
