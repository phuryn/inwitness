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
    <p>{t("processors.morePrivacy")}</p>
    <ul>
      {/* Plain links: native fragment navigation moves keyboard focus to the section. */}
      <li><a href="/privacy#retention" className="hb-link">{t("privacy.keepHeading")}</a></li>
      <li><a href="/privacy#transfers" className="hb-link">{t("privacy.transfersHeading")}</a></li>
      <li><Link href="/privacy" className="hb-link">{t("public.footer.privacy")}</Link></li>
    </ul>
  </LegalPage>;
}
