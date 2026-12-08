import { StateTag } from "@/components/ui/Primitives";
import { formatShortDate, t } from "@/i18n";
import type { Agreement, Member } from "@/lib/data";
import { summarizeAgreementState } from "@/lib/domain/rules";
import { AgreementClosedTag } from "./AgreementClosedTag";

export function AgreementStatusTag({ agreement, member, timezone }: {
  agreement: Agreement; member: Member; timezone: string;
}) {
  const summary = summarizeAgreementState(agreement, member.email, member.id);
  if (summary.badgeTone === "draft") return <StateTag state="draft">{t("agreements.row.status.draft")}</StateTag>;
  if (summary.bucket === "all") return <AgreementClosedTag agreement={agreement} />;
  if (summary.bucket === "completed") {
    return <StateTag state="good" icon="check">{t("agreements.row.status.completedOn", {
      date: formatShortDate(agreement.completedAt ?? agreement.sentAt ?? agreement.createdAt, timezone),
    })}</StateTag>;
  }
  return summary.needsCurrentMemberSignature
    ? <StateTag state="wait" icon="pen">{t("agreements.row.status.needsSignature")}</StateTag>
    : <StateTag state="wait" icon="hourglass">{t("agreements.row.status.waitingForOthers")}</StateTag>;
}
