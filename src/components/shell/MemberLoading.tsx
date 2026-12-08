import { t } from "@/i18n";

export function MemberLoading() {
  return <p className="hb-meta" role="status">{t("common.loading")}</p>;
}

export function MemberLoadingShell() {
  return (
    <div className="hb-app">
      <header className="hb-topbar"><span className="hb-product">{t("app.name")}</span></header>
      <div className="hb-body hb-body-norail">
        <main className="hb-main">
          <div className="hb-main-inner"><MemberLoading /></div>
        </main>
      </div>
    </div>
  );
}
