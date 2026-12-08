import { StateTag } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import type { Agreement } from "@/lib/data/types";

export function AgreementClosedTag({ agreement }: { agreement: Agreement }) {
  const { status, closure } = agreement;
  if (status === "declined") {
    return <StateTag state="bad" icon="close">{closure
      ? t("closure.statusDeclinedBy", { name: closure.name }) : t("closure.statusDeclined")}</StateTag>;
  }
  if (status === "voided") return <StateTag state="bad" icon="close">{t("closure.statusVoided")}</StateTag>;
  if (status === "expired") return <StateTag state="warn" icon="clock">{t("closure.statusExpired")}</StateTag>;
  return null;
}
