import Link from "next/link";
import { LegalPage, LegalSection, legalMetadata } from "@/components/shell/LegalPage";
import { t } from "@/i18n";
import { providers } from "@/lib/legal/providers";

export const metadata = legalMetadata("/privacy", "privacy.title", "privacy.description");

export default function PrivacyPage() {
  return <LegalPage path="/privacy" title="privacy.title" updated="privacy.lastUpdated">
    <LegalSection paragraphs={["privacy.intro"]} />
    <LegalSection heading="privacy.companyHeading" paragraphs={["legal.company", "privacy.controller", "privacy.processor"]} />
    <p><Link className="hb-link" href="/dpa">{t("public.footer.dpa")}</Link></p>
    <LegalSection heading="privacy.membersHeading" paragraphs={["privacy.account", "privacy.workspace", "privacy.access"]} />
    <section id="agent-connections" aria-labelledby="agent-connections-heading">
      <h2 id="agent-connections-heading">{t("privacy.mcpHeading")}</h2>
      <LegalSection paragraphs={["privacy.mcpAccess", "privacy.mcpMetadata", "privacy.keepMcp", "privacy.mcpReplies"]} />
      <ul>
        <li data-agent-reply="list_recent_agreements"><code>list_recent_agreements</code> {t("privacy.mcpRecentFields")}</li>
        <li data-agent-reply="get_agreement"><code>get_agreement</code> {t("privacy.mcpProgressFields")}</li>
        <li data-agent-reply="list_templates"><code>list_templates</code> {t("privacy.mcpTemplateFields")}</li>
        <li data-agent-reply="send_from_template"><code>send_from_template</code> {t("privacy.mcpSendFields")}</li>
        <li data-agent-reply="tool_error">{t("privacy.mcpToolError")} <span>{t("privacy.mcpErrorFields")}</span></li>
        <li data-agent-reply="tool_envelope">{t("privacy.mcpToolEnvelope")} <span>{t("privacy.mcpEnvelopeFields")}</span></li>
        <li data-agent-reply="rpc_error">{t("privacy.mcpRpcError")} <span>{t("privacy.mcpRpcFields")}</span></li>
        <li data-agent-reply="http_error">{t("privacy.mcpHttpError")} <span>{t("privacy.mcpErrorFields")}</span></li>
      </ul>
      <p>{t("privacy.mcpControls")}</p>
    </section>
    <LegalSection heading="privacy.googleHeading" paragraphs={["privacy.googleScopes", "privacy.google", "privacy.ai"]} />
    <LegalSection heading="privacy.signersHeading" paragraphs={["privacy.invitation", "privacy.signing"]} />
    <LegalSection heading="privacy.copiesHeading" paragraphs={["privacy.copies", "privacy.copyDelivery"]} />
    <LegalSection heading="privacy.abuseHeading" paragraphs={["privacy.report", "privacy.abuse"]} />
    <LegalSection heading="privacy.visitorsHeading" paragraphs={["privacy.visitors", "privacy.support"]} />
    <LegalSection heading="privacy.basesHeading" paragraphs={[
      "privacy.contractBasis", "privacy.securityBasis", "privacy.evidenceBasis", "privacy.legalBasis",
    ]} />
    <LegalSection heading="privacy.requiredHeading" paragraphs={["privacy.requiredAccount", "privacy.requiredSigner"]} />
    <LegalSection heading="privacy.decisionsHeading" paragraphs={["privacy.decisions"]} />
    <LegalSection heading="privacy.emailHeading" paragraphs={["privacy.invitationEmail", "privacy.updateEmail", "privacy.mailDelivery"]} />
    <LegalSection heading="privacy.evidenceHeading" paragraphs={["privacy.files", "privacy.evidence", "privacy.seal"]} />
    <LegalSection heading="privacy.cookiesHeading" paragraphs={["privacy.themeCookie", "privacy.clerkCookies", "privacy.cloudflareCookies"]} />

    <h2 id="sub-processors">{t("public.footer.processors")}</h2>
    <p>{t("processors.intro")}</p>
    <div className="hb-table-wrap">
      <table className="hb-table" aria-labelledby="sub-processors">
        <thead>
          <tr><th scope="col">{t("processors.provider")}</th><th scope="col">{t("processors.role")}</th></tr>
        </thead>
        <tbody>
          {providers.filter((provider) => provider.role === "processor").map((provider) => <tr key={provider.id}>
            <td className="hb-strong">{provider.name}</td>
            <td>{t(provider.detail)}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
    <h2 id="other-providers">{t("processors.otherProviders")}</h2>
    <ul aria-labelledby="other-providers">
      {providers.filter((provider) => provider.role !== "processor").map((provider) => <li key={provider.id}>
        <strong>{provider.name}.</strong> {t(provider.detail)}
      </li>)}
    </ul>
    <p>{t("processors.other")}</p>
    <LegalSection heading="privacy.transfersHeading" paragraphs={["privacy.locations", "privacy.timestampTransfers", "privacy.safeguards"]} />
    <ul aria-label={t("privacy.transfersHeading")}>
      {providers.map((provider) => "transfer" in provider && <li key={provider.id}>
        <strong>{provider.name}.</strong> {t(provider.transfer)}
      </li>)}
    </ul>
    <p>{t("privacy.transferCopies")}</p>
    <LegalSection heading="privacy.keepHeading" paragraphs={[
      "privacy.keepAccount", "privacy.keepAgreements", "privacy.keepLinks", "privacy.keepOperations",
      "legal.mailRetention", "privacy.keepWorkspace", "privacy.backups",
    ]} />
    <LegalSection heading="privacy.securityHeading" paragraphs={["privacy.security", "privacy.secretLinks"]} />
    <LegalSection heading="privacy.rightsHeading" paragraphs={["privacy.rights", "privacy.requests"]} />
    <LegalSection heading="privacy.authorityHeading" paragraphs={["privacy.authority"]} />
    <LegalSection heading="privacy.childrenHeading" paragraphs={["privacy.children"]} />
    <LegalSection heading="privacy.changesHeading" paragraphs={["privacy.changes"]} />
    <h2>{t("privacy.contactHeading")}</h2>
    <p>{t("privacy.contact")} <a className="hb-link" href={`mailto:${t("legal.contact")}`}>{t("legal.contact")}</a></p>
  </LegalPage>;
}
