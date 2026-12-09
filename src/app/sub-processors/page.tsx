import Link from "next/link";
import { LegalPage, legalMetadata } from "@/components/shell/LegalPage";
import { t } from "@/i18n";
import { ProcessorDetails } from "../privacy/ProcessorDetails";

const path = "/sub-processors";
const title = "public.footer.processors";

export const metadata = legalMetadata(path, title, "processors.intro");

export default function SubProcessorsPage() {
  return <LegalPage path={path} title={title} updated="privacy.lastUpdated">
    <ProcessorDetails />
    <p><Link href="/privacy" className="hb-link">{t("public.footer.privacy")}</Link></p>
  </LegalPage>;
}
