// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { Agreement, AgreementSigner } from "@/lib/data/types";
import { hashSignerToken } from "@/lib/auth/signer-token";
import { signingClosure, signingClosureCopy } from "@/lib/domain/agreement-closure";
import { renderScheduleSenderEmail, renderSigningReminderEmail } from "@/lib/email/templates";

const { rpc, scheduleUpdates, drainErasure, sweepUploads, sweepRenders } = vi.hoisted(() => ({
  rpc: vi.fn(), scheduleUpdates: vi.fn(), drainErasure: vi.fn(), sweepUploads: vi.fn(), sweepRenders: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: () => ({ rpc }) }));
vi.mock("@/lib/email/signing-outbox", () => ({ scheduleAgreementUpdates: scheduleUpdates }));
vi.mock("@/lib/data/real/erasure", () => ({
  drainErasureJobs: drainErasure, sweepAbandonedUploads: sweepUploads, sweepExpiredDocumentRenders: sweepRenders,
}));

const invited = "2026-12-01T10:00:00Z";
const first: AgreementSigner = {
  id: "first", name: "First Signer", email: "first@example.test", initials: "FS",
  colorSlot: 1, isOrgMember: false, status: "waiting", invitedAt: invited,
};
const second: AgreementSigner = { ...first, id: "second", invitedAt: undefined };
const agreement = {
  status: "waiting", signInOrder: true, expiresAt: "2026-12-31T10:00:00Z",
  signers: [first, second], reminderDays: 3,
} satisfies Pick<Agreement, "status" | "signInOrder" | "signers" | "expiresAt" | "reminderDays">;
const now = Date.parse("2026-12-04T10:00:00Z");

afterEach(() => {
  rpc.mockReset();
  scheduleUpdates.mockReset();
  drainErasure.mockReset();
  sweepUploads.mockReset();
  sweepRenders.mockReset();
  vi.unstubAllEnvs();
});

it("starts from each invitation and measures the repeat interval from the latest reminder", async () => {
  const { reminderTiming } = await import("@/lib/domain/agreement-schedule");
  expect(reminderTiming(agreement, first, now)?.automaticAt).toBe("2026-12-04T10:00:00.000Z");
  const reminded = { ...first, lastReminderAt: "2026-12-04T11:00:00Z" };
  expect(reminderTiming(agreement, reminded, now)?.automaticAt).toBe("2026-12-07T11:00:00.000Z");
  const signed = { ...first, status: "signed" as const };
  const later = { ...second, invitedAt: "2026-12-04T12:00:00Z" };
  expect(reminderTiming({ ...agreement, signers: [signed, later] }, later, now)?.automaticAt)
    .toBe("2026-12-07T12:00:00.000Z");
});

it("excludes held, signed, bounced, completed and expired cases and can turn automatic reminders off", async () => {
  const { reminderTiming } = await import("@/lib/domain/agreement-schedule");
  expect(reminderTiming(agreement, second, now)).toBeNull();
  const invitedEarly = { ...second, invitedAt: invited };
  expect(reminderTiming(agreement, invitedEarly, now)).toBeNull();
  expect(reminderTiming({ ...agreement, signInOrder: false }, invitedEarly, now)?.automaticAt).toBeDefined();
  expect(reminderTiming(agreement, { ...first, status: "signed" }, now)).toBeNull();
  expect(reminderTiming(agreement, { ...first, bouncedAt: invited }, now)).toBeNull();
  expect(reminderTiming({ ...agreement, completionPending: true }, first, now)).toBeNull();
  expect(reminderTiming({ ...agreement, status: "voided" }, first, now)).toBeNull();
  expect(reminderTiming({ ...agreement, expiresAt: new Date(now).toISOString() }, first, now)).toBeNull();
  expect(reminderTiming({ ...agreement, reminderDays: 0 }, first, now)).toEqual({
    automaticAt: undefined, manualAt: "2026-12-02T10:00:00.000Z", canRemind: true,
  });
});

it("allows a manual reminder again exactly 24 hours after the last one", async () => {
  const { reminderTiming } = await import("@/lib/domain/agreement-schedule");
  const reminded = { ...first, lastManualReminderAt: "2026-12-03T10:00:00Z" };
  expect(reminderTiming(agreement, reminded, now - 1)).toMatchObject({
    manualAt: "2026-12-04T10:00:00.000Z", canRemind: false,
  });
  expect(reminderTiming(agreement, reminded, now)?.canRemind).toBe(true);
});

it("waits 24 hours from the invitation before allowing the first manual reminder", async () => {
  const { reminderTiming } = await import("@/lib/domain/agreement-schedule");
  const firstReminderAt = Date.parse("2026-12-02T10:00:00Z");
  expect(reminderTiming(agreement, first, firstReminderAt - 1)).toMatchObject({
    manualAt: "2026-12-02T10:00:00.000Z", canRemind: false,
  });
  expect(reminderTiming(agreement, first, firstReminderAt)?.canRemind).toBe(true);
});

it("offers only a manual retry for an unconfirmed invitation on the current ordered turn", async () => {
  const { reminderTiming } = await import("@/lib/domain/agreement-schedule");
  const unconfirmed = { ...first, invitedAt: undefined, invitationUnconfirmed: true };
  expect(reminderTiming(agreement, unconfirmed, now)).toEqual({
    automaticAt: undefined, manualAt: undefined, canRemind: true,
  });
  expect(reminderTiming(agreement, { ...second, invitationUnconfirmed: true }, now)).toBeNull();
  expect(reminderTiming({ ...agreement, signInOrder: false }, unconfirmed, now)).toBeNull();
});

it("defaults to 30 days and accepts only integer deadlines from 1 to 365", async () => {
  const { defaultSigningSchedule, signingScheduleSchema, deadlineWithinWeek } = await import("@/lib/domain/agreement-schedule");
  expect(defaultSigningSchedule).toEqual({ deadlineDays: 30, reminderDays: 3 });
  for (const days of [1, 30, 365]) expect(signingScheduleSchema.safeParse({ deadlineDays: days, reminderDays: 0 }).success).toBe(true);
  for (const days of [-1, 0, 1.5, 366, "30"]) expect(signingScheduleSchema.safeParse({ deadlineDays: days, reminderDays: 3 }).success).toBe(false);
  expect(deadlineWithinWeek("2026-12-11T10:00:00Z", now)).toBe(true);
  expect(deadlineWithinWeek("2026-12-11T10:00:01Z", now)).toBe(false);
  expect(signingClosureCopy(signingClosure("expired", "Agreement", null, invited)!).title)
    .toBe("This agreement expired on 1 Dec 2026, 11:00 CET");
});

it("renders the same deadline instant in the signer and mail time zones", () => {
  const expiresAt = "2026-12-04T23:30:00Z";
  const closure = signingClosure("expired", "Agreement", null, expiresAt)!;
  expect(signingClosureCopy({ ...closure, timeZone: "America/Los_Angeles" }).title)
    .toBe("This agreement expired on 4 Dec 2026, 15:30 PST");
  const mail = {
    appBaseUrl: "https://inwitness.app", agreementTitle: "Agreement", orgName: "Example", orgLogoKind: "monogram" as const,
    senderName: "Sender", senderEmail: "sender@example.test", at: invited,
    recipientEmail: first.email, expiresAt, timezone: "Europe/Warsaw", signers: [],
  };
  const reminder = renderSigningReminderEmail({
    ...mail, signingUrl: "https://inwitness.app/sign/preview", pages: 1, memberSigner: false, lastInOrder: false,
  });
  expect(reminder.text).toContain("Signing closes on 5 Dec 2026, 00:30 CET.");
  const expired = renderScheduleSenderEmail({ ...mail, kind: "agreement-expired", agreementUrl: "https://inwitness.app/agreements/preview" });
  expect(expired.subject).toContain("by 5 Dec 2026");
  expect(expired.text).toContain("5 Dec 2026, 00:30 CET");
});
it("permits correction of an unsigned person including a held signer", async () => {
  const { correctionEligibility } = await import("@/lib/domain/agreement-schedule");
  const { signerCorrectionInput } = await import("@/lib/data/real/draft-validation");
  expect(correctionEligibility(agreement, second, now)).toBe("eligible");
  expect(correctionEligibility(agreement, { ...first, status: "signed" }, now)).toBe("signed");
  expect(correctionEligibility({ ...agreement, status: "expired" }, first, now)).toBe("closed");
  expect(signerCorrectionInput.safeParse({ name: "  Ada Example ", email: "ada@example.test", identityVersion: 0 }).data?.name)
    .toBe("Ada Example");
  expect(signerCorrectionInput.safeParse({ name: "Ada", email: "bad address", identityVersion: 0 }).success).toBe(false);
});

it("derives the exact same bearer for a reminder and changes it with a new seed", async () => {
  const { deriveSigningToken } = await import("@/lib/auth/signer-token");
  const seed = randomUUID();
  const token = deriveSigningToken(seed, "fixture only");
  expect(hashSignerToken(deriveSigningToken(seed, "fixture only"))).toBe(hashSignerToken(token));
  expect(deriveSigningToken(randomUUID(), "fixture only")).not.toBe(token);
});

it("classifies hard bounces and spam complaints, leaving soft or irrelevant events alone", async () => {
  const { bouncedInvitationId } = await import("@/lib/domain/agreement-schedule");
  const id = randomUUID();
  expect(bouncedInvitationId({ RecordType: "Bounce", Type: "HardBounce", MessageID: id })).toBe(id);
  expect(bouncedInvitationId({ RecordType: "Bounce", TypeCode: 1, MessageID: id })).toBe(id);
  expect(bouncedInvitationId({ RecordType: "SpamComplaint", MessageID: id })).toBe(id);
  expect(bouncedInvitationId({ RecordType: "Bounce", Type: "SoftBounce", TypeCode: 4096, Inactive: true, MessageID: id })).toBeNull();
  expect(bouncedInvitationId({ RecordType: "Delivery", MessageID: id })).toBeNull();
});

it("authorizes the schedule independently of the mail bearer and returns bounded counts", async () => {
  const { POST: schedule } = await import("@/app/api/internal/agreement-schedule/route");
  vi.stubEnv("REMINDERS_CRON_SECRET", "s".repeat(32));
  vi.stubEnv("CRON_SECRET", "m".repeat(32));
  for (const headers of [new Headers(), new Headers({ authorization: `Bearer ${"m".repeat(32)}` })]) {
    expect((await schedule(new Request("http://local/api/internal/agreement-schedule", { headers }))).status).toBe(404);
  }
  expect(rpc).not.toHaveBeenCalled();
  expect(sweepUploads).not.toHaveBeenCalled();
  expect(sweepRenders).not.toHaveBeenCalled();
  rpc.mockResolvedValue({ data: { expired: 1, reminders: 2 }, error: null });
  const response = await schedule(new Request("http://local/api/internal/agreement-schedule", {
    headers: { authorization: `Bearer ${"s".repeat(32)}` },
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ expired: 1, reminders: 2 });
  expect(rpc.mock.calls).toEqual([["run_agreement_schedule"], ["prune_mcp_records"]]);
  expect(drainErasure).toHaveBeenCalledOnce();
  expect(sweepUploads).toHaveBeenCalledOnce();
  expect(sweepRenders).toHaveBeenCalledOnce();
});

it("acknowledges handled and unknown provider IDs the same way", async () => {
  const { POST: webhook } = await import("@/app/api/webhooks/postmark/route");
  const secret = "w".repeat(32);
  vi.stubEnv("POSTMARK_WEBHOOK_SECRET", secret);
  const send = (MessageID: string, value: string) => webhook(new Request("http://local/api/webhooks/postmark", {
    method: "POST", headers: { "x-postmark-webhook-secret": value },
    body: JSON.stringify({ RecordType: "Bounce", Type: "HardBounce", MessageID }),
  }));
  expect((await send(randomUUID(), "z".repeat(32))).status).toBe(404);
  expect(rpc).not.toHaveBeenCalled();
  const bounced = { id: randomUUID(), workspace_id: randomUUID() };
  rpc.mockResolvedValueOnce({ data: bounced, error: null });
  rpc.mockResolvedValue({ data: null, error: null });
  for (const id of [randomUUID(), randomUUID()]) {
    const response = await send(id, secret);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(rpc).toHaveBeenLastCalledWith("record_postmark_bounce", { p_provider_message_id: id });
  }
  expect(scheduleUpdates).toHaveBeenCalledExactlyOnceWith(bounced);
});
