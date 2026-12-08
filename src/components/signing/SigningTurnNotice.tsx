import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { joinNames, t } from "@/i18n";
import type { SigningTurnDetails } from "@/lib/data/types";
import { SignerFooter, SignerFrame } from "./SignerFrame";

export function SigningTurnNotice({ predecessors, member, fullPage = false, ...header }: SigningTurnDetails & {
  member?: boolean; fullPage?: boolean;
}) {
  return (
    <SignerFrame {...header}>
      <main className="hb-done">
        <span className="hb-sign-status-icon" data-state="wait" aria-hidden="true">
          <Icon name="hourglass" size="lg" />
        </span>
        <h1 className="hb-h1">{t("order.notYourTurn")}</h1>
        {predecessors.length > 0 && (
          <p className="hb-sub">{t(predecessors.length === 1 ? "order.beforeYouOne" : "order.beforeYouMany", {
            names: joinNames(predecessors),
          })}</p>
        )}
        <p className="hb-meta">{t("order.emailWhenReady")}</p>
        {member && <p>{fullPage
          // eslint-disable-next-line @next/next/no-html-link-for-pages -- A document navigation applies the destination page's CSP.
          ? <a href="/agreements" className="hb-link hb-tap-link">{t("sign.backToAgreements")}</a>
          : <Link href="/agreements" className="hb-link hb-tap-link">{t("sign.backToAgreements")}</Link>}</p>}
      </main>
      <SignerFooter fullPage={fullPage} />
    </SignerFrame>
  );
}
