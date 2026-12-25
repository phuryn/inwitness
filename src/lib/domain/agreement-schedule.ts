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

type SigningWindow = Pick<Agreement, "status" | "completionPending" | "expiresAt" | "signInOrder" | "signers">;

function canFollowUp(agreement: SigningWindow, signer: AgreementSigner, now: number) {
  return signingWindowOpen(agreement, now) && signer.status !== "signed" && !signer.bouncedAt &&
    !signingTurn(agreement.signInOrder, agreement.signers, signer.id).length;
}

export function signingLinkState(agreement: SigningWindow, signer: AgreementSigner, now: number) {
  if (!canFollowUp(agreement, signer, now)) return;
  if (signer.openedAt) return "opened" as const;
  if (signer.invitedAt && now - Date.parse(signer.invitedAt) >= DAY_MS) return "unopened" as const;
}

export function reminderTiming(
  agreement: SigningWindow & Pick<Agreement, "reminderDays">,
  signer: AgreementSigner,
  now: number,
) {
  if (!canFollowUp(agreement, signer, now) ||
      (!signer.invitedAt && !(agreement.signInOrder && signer.invitationUnconfirmed))) return null;
  const days = agreement.reminderDays ?? defaultSigningSchedule.reminderDays;
  const automaticAt = days > 0 && signer.invitedAt ? new Date(Math.max(Date.parse(signer.invitedAt),
    Date.parse(signer.lastReminderAt ?? signer.invitedAt)) + days * DAY_MS).toISOString() : undefined;
  const latestManual = Math.max(Date.parse(signer.lastManualReminderAt ?? "") || 0, Date.parse(signer.invitedAt ?? "") || 0);
  const manualAt = latestManual ? new Date(latestManual + DAY_MS).toISOString() : undefined;
  return { automaticAt, manualAt, canRemind: !manualAt || Date.parse(manualAt) <= now };
}

// Eligibility mirrors run_agreement_schedule. The scheduler and outbox determine actual delivery.
export function nextAutomaticReminder(
  agreement: SigningWindow & Pick<Agreement, "reminderDays" | "reminderState">, now: number,
) {
  const { reminderState, expiresAt } = agreement;
  if (!reminderState || reminderState.paused || !expiresAt) return;
  const deadline = Date.parse(expiresAt);
  const pending = new Set(reminderState.pendingSignerIds);
  const candidates = agreement.signers.flatMap((signer) => {
    if (pending.has(signer.id)) return [];
    const at = reminderTiming(agreement, signer, now)?.automaticAt;
    return at && Date.parse(at) < deadline ? [{ at, name: signer.name }] : [];
  });
  const at = candidates.reduce<string | undefined>((first, candidate) =>
    !first || candidate.at < first ? candidate.at : first, undefined);
  // An overdue reminder is already eligible, with no known future queue time.
  if (!at || Date.parse(at) < now) return;
  const names = candidates.length > 1 && candidates.some((candidate) => candidate.at !== at)
    ? candidates.filter((candidate) => candidate.at === at).map((candidate) => candidate.name) : [];
  return { at, names };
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
