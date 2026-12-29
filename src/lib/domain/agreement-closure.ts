import { formatDateTime, t } from "@/i18n";
import { EVIDENCE_TIME_ZONE } from "@/lib/data/agreement-evidence";
import type { AgreementStatus, DraftFieldInput, SigningHeaderDetails } from "@/lib/data/types";
import type { PdfPageSize } from "@/lib/pdf/geometry";

export const MAX_CLOSURE_REASON_LENGTH = 500;
export const copyableAgreementStatuses: readonly AgreementStatus[] = ["declined", "voided", "completed", "expired"];

export function closureReason(value: unknown) {
  if (typeof value !== "string") return null;
  const reason = value.trim().replace(/\r\n?/g, "\n");
  return reason.length > 0 && reason.length <= MAX_CLOSURE_REASON_LENGTH && !reason.includes("\0")
    ? reason : null;
}

export type ClosedAgreementStatus = "completed" | "declined" | "voided" | "expired";
export type SigningClosure = Partial<SigningHeaderDetails> & {
  status: ClosedAgreementStatus | "replaced";
  closedByName?: string;
  expiredAt?: string;
  timeZone?: string;
};

export function signingClosure(
  status: AgreementStatus, title?: string, closedByName?: string | null,
  expiresAt?: string | null, completionPending = false,
): SigningClosure | null {
  if (status === "expired" || (status === "waiting" && !completionPending && expiresAt && Date.parse(expiresAt) <= Date.now())) {
    return { status: "expired", title, expiredAt: expiresAt ?? undefined };
  }
  if (status === "draft" || status === "waiting") return null;
  return { status, title, closedByName: closedByName ?? undefined };
}

export function signingClosureCopy({ status, closedByName, expiredAt, timeZone = EVIDENCE_TIME_ZONE }: SigningClosure) {
  switch (status) {
    case "declined": return {
      title: closedByName ? t("closure.declinedBy", { name: closedByName }) : t("closure.declined"),
      body: t("closure.signingClosed"),
    };
    case "voided": return { title: t("closure.voided"), body: t("closure.signingClosed") };
    case "expired": return {
      title: expiredAt ? t("schedule.expiredOn", { date: formatDateTime(expiredAt, timeZone) }) : t("closure.expired"),
      body: t("closure.signingClosed"),
    };
    case "replaced": return { title: t("schedule.linkReplaced"), body: t("schedule.linkReplacedBody") };
    case "completed": return { title: t("sign.completedLinkTitle"), body: t("sign.completedLinkBody") };
  }
}

export function fieldsThatFitReplacement<T extends Pick<DraftFieldInput, "rect">>(fields: readonly T[], pages: readonly PdfPageSize[]) {
  return fields.filter(({ rect }) => {
    const page = pages[rect.page - 1];
    return page && rect.x >= 0 && rect.y >= 0 &&
      rect.width <= page.width - rect.x && rect.height <= page.height - rect.y;
  });
}
