import { t } from "@/i18n";
import { providers } from "@/lib/legal/providers";

export function ProcessorDetails() {
  return <>
    <p>{t("processors.intro")}</p>
    <div className="hb-table-wrap">
      <table className="hb-table" aria-label={t("public.footer.processors")}>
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
  </>;
}
