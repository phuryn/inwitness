// @vitest-environment node
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { drainDueSigningEmail } from "@/lib/email/signing-outbox";
import { abuseLinkSecret, reportSigningEmail } from "@/lib/data/real/abuse";
import { reportEmailLink } from "@/lib/email/abuse-links";
import { getServerEnv } from "@/lib/env";
import { drainDueAgreementCompletions } from "@/lib/data/real/completion";
import { drainDueCompletionCertificates, ensureCompletionCertificate } from "@/lib/data/real/completion-proof";
import type { loadAgreementEmailContext } from "@/lib/email/agreement-update";
import { postmarkFixtureSecrets } from "./fixtures/postmark-env";
import { makeSealTestIdentity } from "./fixtures/seal-test-ca.mjs";

const { rpc, admit, from, loadContext, readFinalObject, readProofObject, getOrganization, findMembers } = vi.hoisted(() => ({
  rpc: vi.fn(), admit: vi.fn(), from: vi.fn(), loadContext: vi.fn(), readFinalObject: vi.fn(), readProofObject: vi.fn(),
  getOrganization: vi.fn(), findMembers: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({ rpc: (name: string, args: unknown) =>
    (name === "admit_external_email" ? admit : rpc)(name, args), from }),
}));
vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/session")>(), getClerkOrganization: getOrganization,
  findWorkspaceMembersByEmail: findMembers,
}));
vi.mock("@/lib/data/real/completion", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/completion")>(),
  drainDueAgreementCompletions: vi.fn(),
  readFinalObject,
}));
vi.mock("@/lib/data/real/completion-proof", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/completion-proof")>(),
  readProofObject, drainDueCompletionCertificates: vi.fn(), ensureCompletionCertificate: vi.fn(async (row) => row),
}));
vi.mock("@/lib/email/agreement-update", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/email/agreement-update")>(),
  loadAgreementEmailContext: loadContext,
}));

const site = "https://dev.example.test";
const now = Date.parse("2026-12-03T12:30:00Z");
const ids = { workspace_id: "workspace", agreement_id: "agreement" };
const agreement = {
  id: ids.agreement_id, workspace_id: ids.workspace_id, sender_id: "sender",
  title: "Test agreement", status: "completed", completed_at: new Date(now).toISOString(),
  reference: "AGR-7K2M-94QX", certificate_required: true, certificate_sha256: "a".repeat(64), certificate_byte_size: 100_000,
};
const recipient = "signer@example.test";
const message = {
  subject: "Review the agreement", text: "Open the link.", html: "<p>Open the link.</p>",
  signing_url: site + "/sign/fixture-placeholder",
  reply_to: "sender@example.test",
};
const proofMessage = {
  ...message, signed_url: site + "/download/fixture?file=signed",
  certificate_url: site + "/download/fixture?file=certificate",
};
const context: Awaited<ReturnType<typeof loadAgreementEmailContext>> = {
  profile: {
    member: {
      id: "sender", name: "Sender", firstName: "Sender", email: "sender@example.test", initials: "S",
      orgId: "workspace", savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
    },
    organization: { id: "workspace", name: "Studio Ł", initials: "S", logoKind: "monogram", timezone: "Europe/Warsaw" },
  },
  signers: [], copies: [], document: { file_name: "agreement.pdf", page_count: 1 },
};
const request = vi.fn<typeof fetch>();
let seal: Awaited<ReturnType<typeof makeSealTestIdentity>>;
beforeAll(async () => { seal = await makeSealTestIdentity({ now }); });
const success = <T,>(data: T) => ({ data, error: null });

const updateOutbox = vi.fn();

function outboxRows(row = agreement, candidates: { workspace_id: string; agreement_id: string | null }[] = [ids], deliverable = true) {
  from.mockImplementation((table: string) => {
    if (table === "deliverable_email_outbox") {
      const query = {
        or: () => ({ order: () => ({ limit: () => success(candidates) }) }),
        eq: () => query,
        maybeSingle: () => success(deliverable ? { id: "receipt" } : null),
      };
      return { select: () => query };
    }
    if (table === "email_outbox") {
      const query = {
        eq: () => query,
        maybeSingle: () => success({ id: "receipt" }),
      };
      return { select: () => query, update: updateOutbox };
    }
    if (table === "agreements") {
      return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => success(row) }) }) }) };
    }
    if (table === "workspaces") {
      return { select: () => ({ eq: () => ({ maybeSingle: () => success({ clerk_org_id: "org_fixture" }) }) }) };
    }
    throw new Error(`Unexpected table ${table}`);
  });
}

beforeEach(() => {
  const env = {
    ...seal.env,
    ...postmarkFixtureSecrets,
    APP_BASE_URL: site,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
    CLERK_SECRET_KEY: "sk_test_example",
    SUPABASE_URL: "https://fake.example.test",
    SUPABASE_SECRET_KEY: "example-placeholder",
    DEV_PREVIEW_ORIGIN: undefined,
    EMAIL_TRANSPORT: "postmark",
    POSTMARK_SERVER_TOKEN: "test-placeholder",
    POSTMARK_FROM_EMAIL: "sender@example.test",
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", request);
  loadContext.mockResolvedValue(context);
  findMembers.mockResolvedValue(new Map());
  admit.mockResolvedValue(success("allowed"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const receipt = {
  id: "receipt", claim_token: "lease", claimed_at: new Date(now).toISOString(),
  attempts: 1, unanswered: false, message, recipient_email: recipient, member_id: "sender",
};

it.each(["signing_request", "completion"])("keeps a capped external %s queued without handing it to Postmark", async (kind) => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.spyOn(console, "info").mockImplementation(() => {});
  outboxRows();
  loadContext.mockResolvedValue({
    ...context, copies: [{ id: "copy", email: recipient, name: "Copy recipient", requested_by_member_id: "sender" }],
  });
  const claim = kind === "signing_request" ? "claim_signing_email" : "claim_agreement_email";
  let claimed = false;
  admit.mockResolvedValue(success("held"));
  rpc.mockImplementation((name: string) => {
    if (name !== claim || claimed) return success([]);
    claimed = true;
    return success([{
      ...receipt, kind, member_id: null, message: kind === "completion" ? proofMessage : message,
      copy_recipient_id: kind === "completion" ? "copy" : null,
    }]);
  });
  request.mockResolvedValue(Response.json({ MessageID: "fixture" }));
  expect(await drainDueSigningEmail()).toBe(1);
  expect(admit).toHaveBeenCalledWith("admit_external_email", expect.objectContaining({
    p_receipt_id: "receipt", p_address_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
  }));
  expect(request).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalledWith("finish_signing_email", expect.anything());
  expect(console.info).toHaveBeenCalledWith("external_email_held", "receipt");
});

it("hands off a retained operator alert without reading the closed workspace", async () => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  outboxRows(undefined, [{ workspace_id: ids.workspace_id, agreement_id: null }]);
  const retained = { agreement_id: "13d89c22-1a35-43ea-89b3-f3490c47acc9", reason: "phishing" };
  rpc.mockResolvedValueOnce(success([{ ...receipt, kind: "abuse_report", message: retained }])).mockResolvedValue(success([]));
  request.mockResolvedValueOnce(Response.json({ MessageID: "alert-id" }));
  expect(await drainDueSigningEmail()).toBe(1);
  expect(from).not.toHaveBeenCalledWith("workspaces");
  expect(getOrganization).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith("finish_signing_email", expect.objectContaining({
    p_receipt_id: "receipt", p_result: "sent", p_provider_message_id: "alert-id",
  }));
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).TextBody).toContain(retained.agreement_id);
});

it.each(["signing_request", "completion"])("releases an unattempted %s lease and sends after the pause", async (kind) => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  const claim = kind === "signing_request" ? "claim_signing_email" : "claim_agreement_email";
  const pausedReceipt = {
    ...receipt, kind, message: kind === "completion" ? proofMessage : { ...message, ordered_turn: true },
    member_id: null, copy_recipient_id: kind === "completion" ? "copy" : null,
  };
  loadContext.mockResolvedValue({
    ...context, copies: [{ id: "copy", email: recipient, name: "Copy recipient", requested_by_member_id: "sender" }],
  });
  let state: "due" | "leased" | "released" = "due";
  let paused = true;
  rpc.mockImplementation((name: string) => {
    if (name !== claim) return success([]);
    if (state === "due") {
      state = "leased";
      return success([pausedReceipt]);
    }
    if (paused) return success([]);
    const unanswered = state === "leased";
    paused = true; // One claim in this drain pass.
    return success([{ ...pausedReceipt, claim_token: "new-lease", unanswered }]);
  });
  const match = vi.fn(() => {
    state = "released";
    return success(null);
  });
  updateOutbox.mockReturnValue({ match });
  const row = { ...agreement, status: kind === "signing_request" ? "waiting" : "completed" };
  outboxRows(row, [ids], false);

  expect(await drainDueSigningEmail()).toBe(1);
  expect(request).not.toHaveBeenCalled();
  expect(updateOutbox).toHaveBeenCalledWith({ status: "pending", claim_token: null, claimed_at: null, attempts: 0 });
  expect(match).toHaveBeenCalledWith({ ...ids, id: "receipt", status: "sending", claim_token: "lease" });

  paused = false;
  outboxRows(row);
  request.mockResolvedValueOnce(Response.json({ MessageID: "delivered" }));
  expect(await drainDueSigningEmail()).toBe(1);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.method).toBe("POST");
  expect(rpc).toHaveBeenCalledWith("finish_signing_email", expect.objectContaining({
    p_receipt_id: "receipt", p_claim_token: "new-lease", p_result: "sent", p_provider_message_id: "delivered",
  }));
});

it.each(["signing_reminder", "agreement_voided", "completion"])(
  "stops a leased %s to a copy recipient or signer when the workspace is paused before dispatch",
  async (kind) => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    updateOutbox.mockReturnValue({ match: () => success(null) });
    outboxRows({ ...agreement, status: kind === "agreement_voided" ? "voided" : agreement.status }, [ids], false);
    loadContext.mockResolvedValue({
      ...context, copies: [{ id: "copy", email: recipient, name: "Copy recipient", requested_by_member_id: "sender" }],
    });
    rpc.mockResolvedValueOnce(success([])).mockResolvedValueOnce(success([{
      ...receipt, kind, message: kind === "completion" ? proofMessage : message, member_id: null, copy_recipient_id: "copy",
    }])).mockResolvedValue(success([]));
    expect(await drainDueSigningEmail()).toBe(1);
    expect(request).not.toHaveBeenCalled();
  },
);

it("reconciles an unanswered ordered invitation without sending a second message", async () => {
  const ordered = { ...receipt, message: { ...message, ordered_turn: true } };
  let claims = [ordered];
  rpc.mockImplementation((name: string) => success(name === "claim_signing_email" ? claims.splice(0, 1) : []));
  outboxRows();
  vi.spyOn(Date, "now").mockReturnValue(now);
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));

  expect(await drainDueSigningEmail()).toBe(1);
  expect(rpc.mock.calls.filter(([name]) => name === "finish_signing_email")).toEqual([]);
  expect(String(request.mock.calls[0][0])).toBe("https://api.postmarkapp.com/email");

  claims = [{ ...ordered, unanswered: true }];
  request.mockResolvedValueOnce(Response.json({ TotalCount: 0, Messages: [] }));
  expect(await drainDueSigningEmail()).toBe(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(String(request.mock.calls[1][0])).toContain("/messages/outbound?");
  expect(rpc.mock.calls.filter(([name]) => name === "finish_signing_email")).toEqual([
    ["finish_signing_email", expect.objectContaining({ p_result: "failed", p_failure: "delivery_unconfirmed" })],
  ]);
});

function queue(kinds: ("signing_request" | "signer_signed" | "completion")[], unanswered = false) {
  const invitations = kinds.filter((kind) => kind === "signing_request");
  const updates = kinds.filter((kind) => kind !== "signing_request");
  rpc.mockImplementation((name: string) => {
    const kind = name === "claim_signing_email" ? invitations.shift() :
      name === "claim_agreement_email" ? updates.shift() : undefined;
    return success(kind ? [{ ...receipt, message: kind === "completion" ? proofMessage : message, kind, unanswered }] : []);
  });
  outboxRows();
  vi.spyOn(Date, "now").mockReturnValue(now);
  request.mockImplementation(async () => Response.json({ MessageID: "fake-id" }));
}

it.each([
  "notifications@inwitness.app",
  "Inwitness <notifications@inwitness.app>",
])("uses Inwitness over the configured address %j for a previously queued invitation", async (from) => {
  vi.stubEnv("POSTMARK_FROM_EMAIL", from);
  queue(["signing_request"]);
  expect(await drainDueSigningEmail()).toBe(1);
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
    From: '"Inwitness" <notifications@inwitness.app>',
    ReplyTo: "sender@example.test",
  });
});

it("delivers to the deployed mailbox with both Postmark variables still set", async () => {
  vi.stubEnv("SUPABASE_URL", "https://dev-project.supabase.co");
  vi.stubEnv("DEV_SUPABASE_HOST", "dev-project.supabase.co");
  vi.stubEnv("EMAIL_TRANSPORT", "mailbox");
  queue(["signing_request", "signer_signed", "completion"]);

  expect(await drainDueSigningEmail()).toBe(3);
  expect(request).not.toHaveBeenCalled();
  const marks = rpc.mock.calls.filter(([name]) => name === "finish_signing_email");
  expect(marks.map(([, args]) => args.p_result)).toEqual(["mailbox", "mailbox", "mailbox"]);
});

it("delivers an ambiguous invitation and prepared completion to the mailbox", async () => {
  vi.stubEnv("SUPABASE_URL", "https://dev-project.supabase.co");
  vi.stubEnv("DEV_SUPABASE_HOST", "dev-project.supabase.co");
  vi.stubEnv("EMAIL_TRANSPORT", "mailbox");
  queue(["signing_request", "completion"], true);
  expect(await drainDueSigningEmail()).toBe(2);
  expect(request).not.toHaveBeenCalled();
  const marks = rpc.mock.calls.filter(([name]) => name === "finish_signing_email");
  expect(marks.map(([, args]) => args.p_result)).toEqual(["mailbox", "mailbox"]);
});

it("drains due email before stalled completion recovery spends the budget", async () => {
  queue(["signing_request"]);
  vi.mocked(drainDueAgreementCompletions).mockImplementationOnce(async () => {
    vi.mocked(Date.now).mockReturnValue(now + 16_000);
  });
  expect(await drainDueSigningEmail()).toBe(1);
  expect(request).toHaveBeenCalledTimes(1);
  expect(drainDueAgreementCompletions).toHaveBeenCalledTimes(1);
});

it("keeps draining email when too little time is left for in-loop certificate recovery", async () => {
  queue(["signer_signed"]);
  const claim = rpc.getMockImplementation()!;
  rpc.mockImplementation((name: string, args: unknown) => {
    if (name === "claim_signing_email") vi.mocked(Date.now).mockReturnValue(now + 4_001);
    return claim(name, args);
  });
  vi.mocked(ensureCompletionCertificate).mockImplementationOnce(async (row) => {
    vi.mocked(Date.now).mockReturnValue(now + 15_001);
    return row;
  });
  expect(await drainDueSigningEmail()).toBe(1);
  expect(ensureCompletionCertificate).not.toHaveBeenCalled();
  expect(drainDueCompletionCertificates).toHaveBeenCalledWith(now + 15_000);
});

it.each([
  { key: "sk_test_example", mode: "postmark", prefix: "[Dev] " },
  { key: "sk_live_example", mode: undefined, prefix: "" },
])("applies the proper Postmark subject for every message with $key and $mode", async ({ key, mode, prefix }) => {
  vi.stubEnv("CLERK_SECRET_KEY", key);
  vi.stubEnv("EMAIL_TRANSPORT", mode);
  vi.stubEnv("CLIENT_IP_SOURCE", "cloudflare-tunnel");
  queue(["signing_request", "signer_signed", "completion"]);

  expect(await drainDueSigningEmail()).toBe(3);
  const subjects = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).Subject);
  expect(subjects).toEqual(Array(3).fill(prefix + message.subject));
});

it.each([
  { kind: "signing_request", claim: "claim_signing_email" },
  { kind: "completion", claim: "claim_agreement_email" },
])("reconciles an accepted $kind whose response timed out before resending", async ({ kind, claim }) => {
  let time = now;
  vi.spyOn(Date, "now").mockImplementation(() => time);
  vi.stubEnv("SUPABASE_URL", "https://dev-project.supabase.co");
  vi.stubEnv("EMAIL_TRANSPORT", "postmark");
  outboxRows();
  let pass = 0;
  let claims = 0;
  rpc.mockImplementation((name: string) => {
    if (name === claim && claims === pass) {
      claims += 1;
      return success([{
        id: "receipt", claim_token: `lease-${claims}`, claimed_at: new Date(time).toISOString(),
        unanswered: pass > 0, message: kind === "completion" ? proofMessage : message, kind, recipient_email: recipient, member_id: "sender",
      }]);
    }
    return success([]);
  });
  let accepted = false;
  request.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "POST") {
      expect(url.pathname).toBe("/email");
      expect(JSON.parse(String(init.body)).Metadata).toEqual({ receipt: "receipt" });
      accepted = true;
      throw new DOMException("Test timeout after acceptance", "TimeoutError");
    }
    expect(accepted).toBe(true);
    expect(url.pathname).toBe("/messages/outbound");
    expect(url.searchParams.get("metadata_receipt")).toBe("receipt");
    if (pass === 1) return Response.json({}, { status: 503 });
    return Response.json({ TotalCount: 1, Messages: [{ MessageID: "accepted-message" }] });
  });

  expect(await drainDueSigningEmail()).toBe(1);
  expect(rpc.mock.calls.filter(([name]) => name === "finish_signing_email")).toEqual([]);
  for (pass = 1; pass <= 2; pass += 1) {
    time += 5 * 60_000;
    expect(await drainDueSigningEmail()).toBe(1);
  }
  expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(["POST", "GET", "GET"]);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).Subject).toBe("[Dev] " + message.subject);
  expect(rpc.mock.calls.filter(([name]) => name === "finish_signing_email")).toEqual([
    ["finish_signing_email", expect.objectContaining({
      p_receipt_id: "receipt", p_claim_token: "lease-3", p_result: "sent", p_provider_message_id: "accepted-message",
    })],
  ]);
});

it("attaches both completion PDFs or sends both links when their encoded size exceeds the cap", async () => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  let sentSize: number;
  let claimCount: number;
  async function sendCompletion(size: number) {
    sentSize = size;
    claimCount = 0;
    outboxRows({ ...agreement, signed_pdf_byte_size: size } as typeof agreement);
    expect(await drainDueSigningEmail()).toBe(1);
    return JSON.parse(String(request.mock.lastCall?.[1]?.body));
  }
  rpc.mockImplementation((name: string) => {
    if (name === "prepare_agreement_update_email") return success(true);
    if (name === "claim_agreement_email" && claimCount++ === 0) {
      return success([{
        id: "receipt", claim_token: "lease", claimed_at: new Date(now).toISOString(),
        unanswered: false, message: null, kind: "completion", member_id: "sender",
      }]);
    }
    return success([]);
  });
  readFinalObject.mockImplementation(async () => Buffer.alloc(sentSize));
  request.mockImplementation(async () => Response.json({ MessageID: "fake-id" }));

  readProofObject.mockImplementation(async () => Buffer.alloc(agreement.certificate_byte_size));
  const fits = await sendCompletion(7_190_000);
  expect(fits.Attachments.map((file: { Name: string }) => file.Name)).toEqual([
    "Test agreement_signed.pdf", "Certificate_AGR-7K2M-94QX.pdf",
  ]);
  expect(Buffer.from(fits.Attachments[0].Content, "base64")).toHaveLength(7_190_000);
  expect(Buffer.from(fits.Attachments[1].Content, "base64")).toHaveLength(agreement.certificate_byte_size);
  readFinalObject.mockClear();
  readProofObject.mockClear();

  const linkOnly = await sendCompletion(7_300_000);
  expect(linkOnly).not.toHaveProperty("Attachments");
  expect(linkOnly.TextBody).toMatch(/Download the signed PDF: .*\?file=signed/);
  expect(linkOnly.TextBody).toMatch(/Download the certificate: .*\?file=certificate/);
  expect(readFinalObject).not.toHaveBeenCalled();
  expect(readProofObject).not.toHaveBeenCalled();
});

it.each([
  { appBaseUrl: "https://inwitness.app", override: "security@inwitness.app", expected: "security@inwitness.app" },
  { appBaseUrl: "https://sign.acme.org", override: undefined, expected: "abuse@sign.acme.org" },
  { appBaseUrl: "https://sign.acme.org", override: "security@acme.org", expected: "security@acme.org" },
])("routes abuse_report outbox delivery to $expected for $appBaseUrl (override=$override)", async ({
  appBaseUrl,
  override,
  expected,
}) => {
  vi.stubEnv("APP_BASE_URL", appBaseUrl);
  vi.stubEnv("ABUSE_REPORT_EMAIL", override);
  vi.spyOn(Date, "now").mockReturnValue(now);
  outboxRows(undefined, [{ workspace_id: ids.workspace_id, agreement_id: null }]);
  let claimed = false;
  rpc.mockImplementation((name: string) => {
    if (name === "claim_agreement_email" && !claimed) {
      claimed = true;
      return success([{
        id: "abuse-receipt", claim_token: "lease", claimed_at: new Date(now).toISOString(),
        unanswered: false, kind: "abuse_report", member_id: null,
        message: { subject: "Abuse report", text: "Agreement reported", html: "<p>Agreement reported</p>" },
      }]);
    }
    return success([]);
  });
  request.mockResolvedValueOnce(Response.json({ MessageID: "abuse-msg-id" }));

  expect(await drainDueSigningEmail()).toBe(1);
  expect(from).not.toHaveBeenCalledWith("agreements");
  expect(rpc).toHaveBeenCalledWith("finish_signing_email", expect.objectContaining({
    p_workspace_id: ids.workspace_id, p_agreement_id: null, p_member_id: null, p_result: "sent",
  }));
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
    To: expected,
    Subject: "[Dev] Abuse report",
  });

  rpc.mockReset().mockResolvedValueOnce(success(true));
  const agreementId = "13d89c22-1a35-43ea-89b3-f3490c47acc9";
  const token = new URL(reportEmailLink(appBaseUrl, agreementId, abuseLinkSecret(getServerEnv()))).pathname.split("/").at(-1)!;
  expect(await reportSigningEmail(token, "phishing")).toBe(true);
  expect(rpc).toHaveBeenCalledWith("record_abuse_report", expect.objectContaining({
    p_agreement_id: agreementId,
    p_reason: "phishing",
    p_message: expect.objectContaining({ recipient_email: expected }),
  }));
});
