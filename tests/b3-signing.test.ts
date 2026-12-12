import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AgreementField, AgreementSigner } from "@/lib/data/types";
import type { AgreementRow, ClaimedAgreementUpdate } from "@/lib/supabase/types";
import { validateFinish } from "@/lib/data/real/signing-validation";
import { completeAgreement, drainDueAgreementCompletions } from "@/lib/data/real/completion";
import { loadAgreementEmailContext, prepareUpdate, updateRecipient } from "@/lib/email/agreement-update";
import { drainDueSigningEmail } from "@/lib/email/signing-outbox";
import { buildSampleP1Emails } from "@/lib/email/sample-data";
import { renderAgreementClosureEmail, renderSigningReminderEmail } from "@/lib/email/templates";
import { drawAgreementPdf } from "@/lib/pdf/stamp";
import { readStoredSeal, sealAgreementPdf } from "@/lib/pdf/seal";
import { formatDateTime, workspaceCalendarDate } from "@/i18n";
import { makeSealTestIdentity } from "./fixtures/seal-test-ca.mjs";

const storage = vi.hoisted(() => ({ exists: vi.fn(), download: vi.fn(), upload: vi.fn() }));
const rpc = vi.hoisted(() => vi.fn());
const from = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({ storage: { from: () => storage }, rpc, from }),
}));
vi.mock("@/lib/pdf/stamp", () => ({ drawAgreementPdf: vi.fn() }));
vi.mock("@/lib/pdf/seal", () => ({ sealAgreementPdf: vi.fn(), readStoredSeal: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/data/real/agreement-evidence", () => ({
  readAgreementEvidence: vi.fn().mockResolvedValue({ files: { original: { sha256: "a".repeat(64) } }, signers: [] }),
}));

const rect = { page: 1, x: 75, y: 180, width: 220, height: 46 };
const signature: AgreementField = { id: "signature", type: "signature", signerId: "me", rect, required: true };
const date: AgreementField = { ...signature, id: "signed-date", type: "date_signed" };
const checkbox: AgreementField = { ...signature, id: "checkbox", type: "checkbox" };
const text: AgreementField = { ...signature, id: "text", type: "text" };
const signer = { name: "Zofia Łęcka-Źróbek", email: "signer@example.test", initials: "ZŁ", consentedAt: "2026-12-02T20:00:00Z" };
const at = new Date("2026-12-02T23:31:00Z");
const zone = "Europe/Warsaw";
const frozen = Uint8Array.of(1);
const waiting = {
  id: "agreement", workspace_id: "workspace", document_id: "document",
  status: "waiting", completion_event_id: "last-signature",
} as AgreementRow;

describe("B3 Finish", () => {
  it("builds values from the authorized signer and their draft", () => {
    expect(validateFinish([signature, date, checkbox, text], signer, { checkbox: true, text: "Approved", peer: "ignored" },
      "script", at, zone)).toEqual({ signature: signer.name, "signed-date": "2026-12-03", checkbox: true, text: "Approved" });
  });

  it("requires consent, adoption, required values and printable text", () => {
    expect(() => validateFinish([signature], { ...signer, consentedAt: undefined }, {}, "script", at, zone))
      .toThrow("Confirm that you agree");
    expect(() => validateFinish([signature], signer, {}, null, at, zone)).toThrow("Adopt a signature");
    expect(() => validateFinish([signature, checkbox], signer, { checkbox: false }, "script", at, zone))
      .toThrow("Fill all required fields");
    expect(() => validateFinish([signature, text], signer, { text: "山" }, "script", at, zone))
      .toThrow("characters we can't print");
  });

  it("publishes the canonical object's exact SHA-256 and size in one completion RPC", async () => {
    const bytes = Uint8Array.of(12, 24, 42);
    const row = {
      id: "agreement", workspace_id: "workspace", document_id: "document",
      status: "waiting", completion_event_id: "last-signature",
    } as AgreementRow;
    const completed = { ...row, status: "completed" };
    const path = "workspace/document/signed-agreement.pdf";
    storage.exists.mockResolvedValue({ data: true, error: null });
    storage.download.mockResolvedValue({ data: { arrayBuffer: async () => bytes.buffer }, error: null });
    rpc.mockResolvedValue({ data: completed, error: null });
    await expect(completeAgreement(row)).resolves.toEqual(completed);
    expect(storage.exists).toHaveBeenCalledWith(path);
    expect(storage.download).toHaveBeenCalledWith(path);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledExactlyOnceWith("finalize_agreement", {
      p_workspace_id: "workspace", p_agreement_id: "agreement",
      p_sha256: createHash("sha256").update(bytes).digest("hex"), p_byte_size: 3,
      p_seal_time_source: null, p_sealed_at: null, p_with_certificate: true,
    });
  });

  it("publishes a newly stamped canonical object over 20 MB", async () => {
    const { env } = await makeSealTestIdentity();
    for (const [name, value] of Object.entries({
      APP_BASE_URL: "http://localhost:3000", CLERK_SECRET_KEY: "sk_test_example",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
      SUPABASE_URL: "https://storage.example.test", SUPABASE_SECRET_KEY: "example-placeholder", ...env,
    })) vi.stubEnv(name, value);
    const bytes = new Uint8Array(20_391_678);
    const completed = { ...waiting, status: "completed", signed_pdf_byte_size: bytes.byteLength };
    const query = { select: () => query, eq: () => query, not: () => query, order: () => ({ data: [], error: null }) };
    from.mockReturnValue(query);
    storage.exists.mockClear();
    storage.download.mockResolvedValueOnce({ data: new Blob([frozen]), error: null });
    const proof = await import("@/lib/data/real/agreement-evidence");
    vi.mocked(proof.readAgreementEvidence).mockResolvedValueOnce({
      files: { original: { sha256: createHash("sha256").update(frozen).digest("hex") } }, signers: [],
    } as unknown as Awaited<ReturnType<typeof proof.readAgreementEvidence>>);
    storage.upload.mockResolvedValueOnce({ data: {}, error: null });
    rpc.mockResolvedValueOnce({ data: completed, error: null });
    try {
      vi.mocked(drawAgreementPdf).mockResolvedValueOnce({} as Awaited<ReturnType<typeof drawAgreementPdf>>);
      vi.mocked(sealAgreementPdf).mockResolvedValueOnce({ bytes, seal: { source: "clock", at: at.toISOString() } });
      await expect(completeAgreement(waiting, { fresh: true })).resolves.toEqual(completed);
      expect(storage.exists).not.toHaveBeenCalled();
      expect(storage.download).toHaveBeenLastCalledWith("workspace/document/frozen.pdf");
      const [path, uploaded, options] = storage.upload.mock.lastCall ?? [];
      expect(path).toBe("workspace/document/signed-agreement.pdf");
      expect(uploaded).toBe(bytes);
      expect(options).toEqual({ contentType: "application/pdf", upsert: false });
      expect(rpc).toHaveBeenLastCalledWith("finalize_agreement", expect.objectContaining({
        p_byte_size: bytes.byteLength, p_seal_time_source: "clock", p_sealed_at: at.toISOString(),
      }));
    } finally { vi.unstubAllEnvs(); }
  });

  it("does not stamp, seal or publish a frozen PDF whose bytes differ from the fingerprint", async () => {
    const { env } = await makeSealTestIdentity();
    for (const [name, value] of Object.entries({
      APP_BASE_URL: "http://localhost:3000", CLERK_SECRET_KEY: "sk_test_example",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example", SUPABASE_URL: "https://storage.example.test",
      SUPABASE_SECRET_KEY: "example-placeholder", ...env,
    })) vi.stubEnv(name, value);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      vi.mocked(drawAgreementPdf).mockClear();
      vi.mocked(sealAgreementPdf).mockClear();
      storage.upload.mockClear();
      rpc.mockClear();
      storage.download.mockResolvedValueOnce({ data: new Blob([frozen]), error: null });
      await expect(completeAgreement(waiting, { fresh: true })).rejects.toThrow("The document couldn't be loaded.");
      expect(drawAgreementPdf).not.toHaveBeenCalled();
      expect(sealAgreementPdf).not.toHaveBeenCalled();
      expect(storage.upload).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining("fingerprint"), expect.objectContaining({ agreementId: waiting.id }));
    } finally { log.mockRestore(); vi.unstubAllEnvs(); }
  });

  it("moves a failed publication behind untried work without changing when completion started", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const orders = vi.fn();
    const update = vi.fn();
    const failing = { ...waiting, completion_started_at: at.toISOString() };
    const query = {
      select: () => query, eq: () => query, lt: () => query, or: () => query,
      order: (...args: unknown[]) => { orders(...args); return query; },
      update: (values: unknown) => { update(values); return query; },
      limit: () => ({ data: [failing], error: null }),
    };
    from.mockReturnValue(query);
    storage.exists.mockRejectedValueOnce(new Error("Fixture storage unavailable"));
    try {
      await drainDueAgreementCompletions(Date.now() + 10_000);
      expect(orders.mock.calls[0]).toEqual(["completion_retry_at", { nullsFirst: true }]);
      expect(update).toHaveBeenCalledWith({ completion_retry_at: expect.any(String) });
      expect(log).toHaveBeenCalledWith(expect.stringContaining("retry"), expect.objectContaining({ agreementId: waiting.id }));
    } finally { log.mockRestore(); }
  });

  it("refuses a new completion with a plain error when development has no seal", async () => {
    const env = {
      APP_BASE_URL: "http://localhost:3000", CLERK_SECRET_KEY: "sk_test_example",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example", SUPABASE_URL: "https://storage.example.test",
      SUPABASE_SECRET_KEY: "example-placeholder", SEAL_CERTIFICATE: undefined, SEAL_PRIVATE_KEY: undefined,
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    storage.upload.mockClear();
    rpc.mockClear();
    const query = { select: () => query, eq: () => query, not: () => query, order: () => ({ data: [], error: null }) };
    from.mockReturnValue(query);
    try {
      await expect(completeAgreement(waiting, { fresh: true })).rejects.toThrow("Your signature has been saved.");
      expect(storage.upload).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it("recovers a stored seal in the drain without restamping, resealing or needing a mail transport", async () => {
    const env = {
      APP_BASE_URL: "https://dev.example.test",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example", CLERK_SECRET_KEY: "sk_test_example",
      SUPABASE_URL: "https://storage.example.test", SUPABASE_SECRET_KEY: "example-placeholder",
      EMAIL_TRANSPORT: undefined, DEV_PREVIEW_ORIGIN: undefined,
      POSTMARK_SERVER_TOKEN: undefined, POSTMARK_FROM_EMAIL: undefined, CRON_SECRET: undefined,
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const bytes = Uint8Array.of(12, 24, 42);
    const completed = { ...waiting, status: "completed" };
    from.mockClear();
    rpc.mockClear();
    const query = {
      select: () => query, eq: () => query, lt: () => query, is: () => query, order: () => query,
      limit: () => ({ data: [waiting], error: null }),
    };
    from.mockReturnValue(query);
    storage.exists.mockResolvedValueOnce({ data: true, error: null });
    storage.download.mockResolvedValueOnce({ data: { arrayBuffer: async () => bytes.buffer }, error: null });
    vi.mocked(readStoredSeal).mockResolvedValueOnce({ source: "tsa", at: at.toISOString() });
    rpc.mockResolvedValueOnce({ data: completed, error: null });
    storage.upload.mockClear();
    vi.mocked(sealAgreementPdf).mockClear();
    try {
      expect(await drainDueSigningEmail()).toBe(0);
      expect(from.mock.calls).toEqual([["agreements"], ["agreements"]]);
      expect(storage.upload).not.toHaveBeenCalled();
      expect(sealAgreementPdf).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledExactlyOnceWith("finalize_agreement", expect.objectContaining({
        p_agreement_id: waiting.id, p_byte_size: bytes.byteLength,
        p_seal_time_source: "tsa", p_sealed_at: at.toISOString(),
      }));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it("names the workspace's winter and summer zones and rolls the date over at local midnight", () => {
  expect(formatDateTime("2026-12-03T04:31:00Z", zone)).toBe("3 Dec 2026, 05:31 CET");
  expect(formatDateTime("2026-07-03T04:31:00Z", zone)).toBe("3 Jul 2026, 06:31 CEST");
  expect(formatDateTime("2026-12-03T04:31:00Z", "America/New_York")).toBe("2 Dec 2026, 23:31 EST");
  expect(formatDateTime(at.toISOString(), zone)).toBe("3 Dec 2026, 00:31 CET");
  expect(workspaceCalendarDate(at, zone)).toBe("2026-12-03");
});

it("includes the privacy notice and keeps agreement mail free of offers and sign-up links", async () => {
  const app = "http://localhost:3000";
  const claimedAt = "2026-12-03T04:31:00Z";
  const row = {
    id: "agreement", title: "Agreement", reference: "AGR-7K2M-94QX", completed_at: claimedAt,
    signed_pdf_byte_size: 2000, certificate_byte_size: 1000, certificate_required: true,
    certificate_sha256: "a".repeat(64),
  } as AgreementRow;
  const receipt = { kind: "completion", claimed_at: claimedAt } as ClaimedAgreementUpdate;
  const outside: AgreementSigner = {
    ...signer, id: "outside", isOrgMember: false, status: "signed", signedAt: claimedAt, colorSlot: 1,
  };
  const colleague: AgreementSigner = {
    ...outside, id: "colleague", name: "Colleague", email: "colleague@example.test", memberId: "member", isOrgMember: true,
  };
  const copy = { id: "copy", name: "Copy recipient", email: "copy@example.test", requested_by_member_id: null };
  const member = {
    id: "sender", name: "Sender", firstName: "Sender", email: "sender@example.test", initials: "S",
    orgId: "workspace", savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
  };
  const context: Awaited<ReturnType<typeof loadAgreementEmailContext>> = {
    profile: { member, organization: { id: "workspace", name: "Example", initials: "E", logoKind: "monogram", timezone: zone } },
    signers: [outside, colleague], copies: [copy], document: { file_name: "agreement.pdf", page_count: 1 },
  };
  const attached = (await prepareUpdate(row, { ...receipt, signer_id: outside.id }, context, outside, app)).message;
  const linked = (await prepareUpdate({ ...row, signed_pdf_byte_size: 10_000_001 },
    { ...receipt, signer_id: outside.id }, context, outside, app)).message;
  expect(attached.certificate_attachment_name).toBe("Certificate_AGR-7K2M-94QX.pdf");
  expect(linked.attachment_name).toBeUndefined();
  const reminder = renderSigningReminderEmail({
    appBaseUrl: app, agreementTitle: row.title, orgName: "Example", orgLogoKind: "monogram",
    senderName: member.name, senderEmail: member.email, at: claimedAt, recipientEmail: outside.email,
    expiresAt: "2026-12-30T00:00:00Z", signingUrl: "/sign/fixture", pages: 1,
    memberSigner: false, lastInOrder: false, signers: [],
  });
  const closure = {
    appBaseUrl: app, agreementTitle: row.title, orgName: "Example", orgLogoKind: "monogram" as const,
    senderName: member.name, senderEmail: member.email, actorName: member.name, at: claimedAt,
    reason: "The document is being corrected.", recipientEmail: outside.email,
  };
  const voidNotice = renderAgreementClosureEmail({ ...closure, kind: "agreement-voided" });
  const declineNotice = renderAgreementClosureEmail({
    ...closure, kind: "agreement-declined", agreementUrl: "/agreements/agreement",
  });
  for (const mail of [
    buildSampleP1Emails(app).signRequestBrightline, reminder, voidNotice, declineNotice, attached, linked,
    (await prepareUpdate(row, { ...receipt, member_id: member.id }, context, member, app)).message,
    (await prepareUpdate(row, { ...receipt, signer_id: colleague.id }, context, colleague, app)).message,
    (await prepareUpdate(row, { ...receipt, copy_recipient_id: copy.id }, context, copy, app)).message,
  ]) {
    expect.soft(mail.html.match(/href="http:\/\/localhost:3000\/privacy"[^>]*>Privacy<\/a>/gu)).toHaveLength(1);
    expect.soft(mail.text.split("\n").filter((line) => line === `Privacy: ${app}/privacy`)).toHaveLength(1);
    for (const body of [mail.html, mail.text]) {
      expect.soft(body).not.toMatch(/\/sign-up\b/iu);
      expect.soft(body).not.toMatch(/Need signatures yourself\?|free for your whole organization/iu);
    }
  }
});

it.each(["http://localhost:3000", "https://preview-test.trycloudflare.com"])(
  "attaches eligible PDFs and uses %s for agreement and copy links",
  async (app) => {
  const row = {
    id: "agreement", title: "Agreement", completed_at: "2026-12-03T04:31:00Z", signed_pdf_byte_size: 10_000_000,
  } as AgreementRow;
  const receipt = {
    kind: "completion", claimed_at: "2026-12-03T04:31:00Z", member_id: "sender",
  } as ClaimedAgreementUpdate;
  const context: Awaited<ReturnType<typeof loadAgreementEmailContext>> = {
    profile: {
      member: {
        id: "sender", name: "Sender", firstName: "Sender", email: "sender@example.test", initials: "S",
        orgId: "workspace", savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
      },
      organization: { id: "workspace", name: "Sender", initials: "S", logoKind: "monogram", timezone: zone },
    },
    signers: [], copies: [], document: { file_name: "agreement.pdf", page_count: 1 },
  };
  const recipient = { name: "Sender", email: "sender@example.test" };
  const mailbox = await prepareUpdate(row, receipt, context, recipient, app);
  expect(mailbox.message.attachment_name).toBe("agreement_signed.pdf");
  expect(new URL(mailbox.message.download_url!).origin).toBe(app);
  expect(mailbox.message.agreement_url).toBe(app + "/agreements/agreement");
  expect(mailbox.message.html).toContain(mailbox.message.download_url!);

  const formerSender = {
    ...signer, id: "original-sender-signature", memberId: "original-sender", isOrgMember: true,
    status: "signed", signedAt: row.completed_at!, colorSlot: 1, deliveryEmail: "current@example.test",
  } satisfies AgreementSigner & { deliveryEmail: string };
  const signerReceipt = { ...receipt, member_id: null, signer_id: formerSender.id };
  const takeoverContext = { ...context, signers: [formerSender] };
  const signerRecipient = updateRecipient(signerReceipt, takeoverContext);
  expect(signerRecipient).toMatchObject({ name: signer.name, email: formerSender.deliveryEmail });
  const signerMailbox = await prepareUpdate(row, signerReceipt, takeoverContext, signerRecipient!, app);
  expect(signerMailbox.message.recipient_email).toBe(formerSender.deliveryEmail);

  const large = await prepareUpdate({ ...row, signed_pdf_byte_size: 10_000_001 }, receipt, context, recipient, app);
  const encoded = await prepareUpdate(row, receipt, context, recipient, app, "");
  for (const update of [large, encoded]) {
    expect(update.message.attachment_name).toBeUndefined();
    expect(update.message.text).toContain(update.message.download_url!);
    expect(update.message.text).toContain("Link works until 3 Mar 2027.");
    expect(update.message.text).toContain("05:31 CET");
  }
});
