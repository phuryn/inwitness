import { LegalPage, LegalSection, legalMetadata } from "@/components/shell/LegalPage";
import Link from "next/link";
import { t } from "@/i18n";

export const metadata = legalMetadata("/dpa", "dpa.title", "dpa.description");

export default function DataProcessingAgreement() {
  return <LegalPage path="/dpa" title="dpa.title" updated="dpa.lastUpdated">
    <LegalSection paragraphs={["dpa.intro"]} />
    <LegalSection heading="dpa.scopeHeading" paragraphs={["dpa.scope", "dpa.duration"]} />
    <LegalSection heading="dpa.dataHeading" paragraphs={["dpa.people", "dpa.data"]} />
    <LegalSection heading="dpa.controllerHeading" paragraphs={["dpa.controller"]} />
    <LegalSection heading="dpa.instructionsHeading" paragraphs={["dpa.instructions", "dpa.requiredProcessing"]} />
    <LegalSection heading="dpa.confidentialityHeading" paragraphs={["dpa.confidentiality"]} />
    <LegalSection heading="dpa.securityHeading" paragraphs={["dpa.safety", "dpa.integrity", "dpa.resilience"]} />
    <LegalSection heading="dpa.subprocessorsHeading" paragraphs={["dpa.subprocessors", "dpa.subprocessorObligations", "dpa.transfers"]} />
    <p><Link className="hb-link" href="/privacy#sub-processors">{t("public.footer.processors")}</Link></p>
    <LegalSection heading="dpa.rightsHeading" paragraphs={["dpa.rights"]} />
    <LegalSection heading="dpa.helpHeading" paragraphs={["dpa.help", "dpa.breaches"]} />
    <LegalSection heading="dpa.endHeading" paragraphs={["dpa.end", "dpa.export", "dpa.backups", "legal.mailRetention"]} />
    <p><Link className="hb-link" href="/privacy">{t("public.footer.privacy")}</Link></p>
    <LegalSection heading="dpa.auditHeading" paragraphs={["dpa.audit"]} />
    <LegalSection heading="dpa.contactHeading" paragraphs={["dpa.contact"]} />
  </LegalPage>;
}
