import Link from "next/link";
import { LegalPage, LegalSection, legalMetadata } from "@/components/shell/LegalPage";
import { t } from "@/i18n";

export const metadata = legalMetadata("/terms", "terms.title", "terms.description");

export default function TermsPage() {
  return <LegalPage path="/terms" title="terms.title" updated="terms.lastUpdated">
    <LegalSection heading="terms.providerHeading" paragraphs={["terms.intro", "legal.company"]} />
    <LegalSection heading="terms.serviceHeading" paragraphs={["terms.service", "terms.delivery"]} />
    <LegalSection heading="terms.allowanceHeading" paragraphs={["terms.allowance", "terms.recipientAllowance", "terms.limits"]} />
    <LegalSection heading="terms.accountsHeading" paragraphs={["terms.accounts", "terms.roles", "terms.credentials"]} />
    <LegalSection heading="terms.senderHeading" paragraphs={["terms.senderRights", "terms.senderChecks", "terms.signerConsent"]} />
    <LegalSection heading="terms.signaturesHeading" paragraphs={["terms.signatures", "terms.legalEffect"]} />
    <LegalSection heading="terms.rulesHeading" paragraphs={["terms.rules", "terms.contentRules"]} />
    <LegalSection heading="terms.abuseHeading" paragraphs={["terms.reports", "terms.pause"]} />
    <LegalSection heading="terms.contentHeading" paragraphs={["terms.ownership", "terms.permission"]} />
    <LegalSection heading="terms.dataHeading" paragraphs={["terms.data"]} />
    <p><Link className="hb-link" href="/dpa">{t("public.footer.dpa")}</Link></p>
    <p><Link className="hb-link" href="/privacy">{t("public.footer.privacy")}</Link></p>
    <LegalSection heading="terms.availabilityHeading" paragraphs={["terms.availability"]} />
    <LegalSection heading="terms.liabilityHeading" paragraphs={["terms.liability", "terms.mandatoryRights"]} />
    <LegalSection heading="terms.recordsHeading" paragraphs={["terms.records", "terms.close", "terms.remainingCopies"]} />
    <LegalSection heading="terms.changesHeading" paragraphs={["terms.changes"]} />
    <LegalSection heading="terms.lawHeading" paragraphs={["terms.law"]} />
    <h2>{t("terms.contactHeading")}</h2>
    <p>{t("terms.contact")} <a className="hb-link" href={`mailto:${t("legal.contact")}`}>{t("legal.contact")}</a></p>
  </LegalPage>;
}
