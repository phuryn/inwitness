import { z } from "zod";
import type { Agreement, AgreementSigner } from "@/lib/data/types";
import { signingTurn } from "./rules";

export const DAY_MS = 86_400_000;
export const MAX_SCHEDULE_DAYS = 365;
export const defaultSigningSchedule = { deadlineDays: 30, reminderDays: 3 };
export const signingScheduleSchema = z.object({
  deadlineDays: z.number().int().min(1).max(MAX_SCHEDULE_DAYS),
  reminderDays: z.number().int().min(0).max(MAX_SCHEDULE_DAYS),
});
export type SigningSchedule = z.infer<typeof signingScheduleSchema>;

export function signingWindowOpen(agreement: Pick<Agreement, "status" | "completionPending" | "expiresAt">, now = Date.now()) {
  return agreement.status === "waiting" && !agreement.completionPending &&
    (!agreement.expiresAt || Date.parse(agreement.expiresAt) > now);
}

export function deadlineWithinWeek(expiresAt: string | undefined, now = Date.now()) {
  const remaining = Date.parse(expiresAt ?? "") - now;
  return remaining > 0 && remaining <= 7 * DAY_MS;
}

export function reminderTiming(
  agreement: Pick<Agreement, "status" | "completionPending" | "expiresAt" | "signInOrder" | "signers" | "reminderDays">,
  signer: AgreementSigner,
  now: number,
) {
  if (!signingWindowOpen(agreement, now) || signer.status === "signed" || signer.bouncedAt ||
      (!signer.invitedAt && !(agreement.signInOrder && signer.invitationUnconfirmed)) ||
      signingTurn(Boolean(agreement.signInOrder), agreement.signers, signer.id).length) return null;
  const days = agreement.reminderDays ?? defaultSigningSchedule.reminderDays;
  const automaticAt = days > 0 && signer.invitedAt ? new Date(Math.max(Date.parse(signer.invitedAt),
    Date.parse(signer.lastReminderAt ?? signer.invitedAt)) + days * DAY_MS).toISOString() : undefined;
  const latestManual = Math.max(Date.parse(signer.lastManualReminderAt ?? "") || 0, Date.parse(signer.invitedAt ?? "") || 0);
  const manualAt = latestManual ? new Date(latestManual + DAY_MS).toISOString() : undefined;
  return { automaticAt, manualAt, canRemind: !manualAt || Date.parse(manualAt) <= now };
}

export function correctionEligibility(
  agreement: Pick<Agreement, "status" | "completionPending" | "expiresAt">, signer: AgreementSigner, now = Date.now(),
) {
  if (!signingWindowOpen(agreement, now)) return "closed";
  if (signer.status === "signed") return "signed";
  return "eligible";
}

const postmarkEvent = z.object({
  RecordType: z.string(),
  MessageID: z.uuid(),
  Type: z.string().optional(),
  TypeCode: z.number().optional(),
});

export function bouncedInvitationId(payload: unknown) {
  const result = postmarkEvent.safeParse(payload);
  if (!result.success) return null;
  const { RecordType, MessageID, Type, TypeCode } = result.data;
  return RecordType === "SpamComplaint" ||
    (RecordType === "Bounce" && (Type === "HardBounce" || TypeCode === 1)) ? MessageID.toLowerCase() : null;
}
