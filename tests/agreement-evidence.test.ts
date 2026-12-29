import { describe, expect, it, vi } from "vitest";
import { collapseEvidenceActivity, evidenceEventText, evidenceTimezoneLabel } from "@/lib/data/agreement-evidence";
import { createWithAgreementReference, generateAgreementReference } from "@/lib/data/real/agreement-reference";
import { evidenceDevice } from "@/lib/data/real/evidence-device";
import { certificateContent } from "@/lib/pdf/certificate-content";

it("uses plain Safari when the major version exceeds four digits", () => {
  const agent = (version: string) => `Mozilla/5.0 (Macintosh) Version/${version} Safari/605.1.15`;
  expect(evidenceDevice(agent("1234.1"))).toBe("Safari 1234 on macOS");
  expect(evidenceDevice(agent("12345.1"))).toBe("Safari on macOS");
});
import { projectAgreementEvidence } from "@/lib/data/real/evidence-projection";
import { sealSignerList } from "@/lib/data/real/completion";
import type { Member } from "@/lib/data/types";
import type { AgreementRow, CopyRecipientRow, EventRow, SignerRow } from "@/lib/supabase/types";

it("distinguishes a bounce notice sent to the sender from the invitation that bounced", () => {
  expect(evidenceEventText({
    id: "notice", kind: "emailed", at: "2026-12-01T10:00:00Z", signerId: null, ip: null, device: "",
    actor: { id: null, name: "Inwitness", email: null, identification: "system" },
    email: { receiptId: "receipt", kind: "invitation_bounced", providerMessageId: null,
      recipient: { id: "sender", name: "Alex Sender", email: "sender@example.test", role: "member" } },
  })).toBe("Email sent to Alex Sender about a bounced signing invitation");
});

const referencePattern = /^AGR-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;

it.each([
  ["updates their profile", { id: "colleague", name: "Alex After", email: "after@example.test" }],
  ["leaves the organization", undefined],
])("keeps the signed identity in the evidence and certificate after a member %s", (_change, liveProfile) => {
  const identity = { id: "colleague", name: "Alex Before", email: "before@example.test" };
  const at = "2026-12-07T18:00:00Z";
  const evidence = projectAgreementEvidence({
    row: { id: "agreement", completed_at: "2026-12-08T10:00:00Z" } as AgreementRow,
    files: {
      original: { id: "doc", fileName: "agreement.pdf", pageCount: 1, fileSizeLabel: "1 KB", sha256: "a".repeat(64) },
      signed: { fileName: "agreement_signed.pdf", byteSize: 1024, sha256: "b".repeat(64) },
    },
    organization: { id: "workspace", name: "Workspace" },
    sender: { id: "sender", name: "Sender", email: "sender@example.test" } as Member,
    signers: [{
      id: "slot", position: 1, member_id: identity.id, name: null, display_email: null, email: null,
      signed_at: at, adopted_style: "script", identity_version: 2, signed_member_identity: identity,
    }] as SignerRow[],
    copies: [], members: new Map(liveProfile ? [[liveProfile.id, liveProfile]] : []),
    events: [{
      id: "signed", signer_id: "slot", kind: "signed", at, identity_version: 2,
      actor_method: "member", actor_member_id: identity.id,
    }] as EventRow[],
  });
  expect.soft(evidence.signers[0]).toMatchObject({ name: identity.name, email: identity.email });
  expect.soft(evidence.events[0].actor).toMatchObject(identity);
  const certificate = certificateContent(evidence, "https://example.test");
  expect.soft(certificate).toContainEqual({ kind: "heading", text: "Signer 1 of 1 · Alex Before" });
  expect.soft(certificate).toContainEqual({ kind: "pair", label: "Email", text: "before@example.test" });
});

it("uses the name captured in the drawn Finish event for both completion PDFs", () => {
  const row = { id: "agreement" } as AgreementRow;
  const evidence = projectAgreementEvidence({
    row, files: { original: { sha256: "a".repeat(64) }, signed: null } as Parameters<typeof projectAgreementEvidence>[0]["files"],
    organization: { id: "workspace", name: "Workspace" },
    sender: { id: "member", name: "Name after Finish", email: "member@example.test" } as Member,
    signers: [{ id: "self", member_id: "member", signed_at: "2026-12-07T18:00:00Z", identity_version: 0 }] as SignerRow[],
    copies: [], members: new Map(),
    events: [{
      id: "signed", signer_id: "self", kind: "signed", at: "2026-12-07T18:00:00Z", identity_version: 0,
      actor_method: "member", signer_name: "Name at Finish",
      signature_adoption: { kind: "drawn", signature: { pointerType: "mouse", sha256: "a".repeat(64) } },
    }] as EventRow[],
  });
  expect(evidence.signers[0].name).toBe("Name at Finish");
  expect(sealSignerList(evidence.signers)).toContain("Name at Finish");
});

it("names a drawn member signer by their Finish name in every event they acted in, keeping the member id", () => {
  const evidence = projectAgreementEvidence({
    row: { id: "agreement" } as AgreementRow,
    files: { original: { sha256: "a".repeat(64) }, signed: null } as Parameters<typeof projectAgreementEvidence>[0]["files"],
    organization: { id: "workspace", name: "Workspace" },
    sender: { id: "sender", name: "Sender", email: "sender@example.test" } as Member,
    signers: [{ id: "colleague", member_id: "member", signed_at: "2026-12-07T18:00:00Z", identity_version: 0 }] as SignerRow[],
    copies: [], members: new Map([["member", { id: "member", name: "Name after Finish", email: "member@example.test" } as Member]]),
    events: [{
      id: "opened", signer_id: "colleague", kind: "opened", at: "2026-12-07T17:59:00Z", identity_version: 0,
      actor_method: "member", actor_member_id: "member",
    }, {
      id: "signed", signer_id: "colleague", kind: "signed", at: "2026-12-07T18:00:00Z", identity_version: 0,
      actor_method: "member", actor_member_id: "member", signer_name: "Name at Finish",
      signature_adoption: { kind: "drawn", signature: { pointerType: "mouse", sha256: "a".repeat(64) } },
    }] as EventRow[],
  });
  expect(evidence.signers[0].name).toBe("Name at Finish");
  for (const event of evidence.events) {
    expect(event.actor).toMatchObject({ id: "member", name: "Name at Finish", email: "member@example.test" });
    expect(evidenceEventText(event)).not.toContain("Name after Finish");
  }
});

it("credits a sender's corrections to the sender after they take the slot and finish with a drawing", () => {
  const drawn = { kind: "drawn", signature: { pointerType: "mouse", sha256: "a".repeat(64) } };
  const evidence = projectAgreementEvidence({
    row: { id: "agreement" } as AgreementRow,
    files: { original: { sha256: "a".repeat(64) }, signed: null } as Parameters<typeof projectAgreementEvidence>[0]["files"],
    organization: { id: "workspace", name: "Workspace" },
    sender: { id: "alice", name: "Alice Now", email: "alice@example.test" } as Member,
    signers: [{ id: "slot", member_id: "alice", signed_at: "2026-12-07T18:00:00Z", identity_version: 2 }] as SignerRow[],
    copies: [], members: new Map([["carol", { id: "carol", name: "Carol", email: "carol@example.test" } as Member]]),
    events: [{
      id: "to-carol", signer_id: "slot", kind: "corrected", at: "2026-12-07T17:00:00Z", identity_version: 1,
      actor_method: "member", actor_member_id: "alice", signer_name: "Carol", previous_name: "Bob",
    }, {
      id: "to-alice", signer_id: "slot", kind: "corrected", at: "2026-12-07T17:30:00Z", identity_version: 2,
      actor_method: "member", actor_member_id: "alice", signer_name: "Alice Now", previous_name: "Carol",
    }, {
      id: "signed", signer_id: "slot", kind: "signed", at: "2026-12-07T18:00:00Z", identity_version: 2,
      actor_method: "member", actor_member_id: "alice", signer_name: "Alice at Finish", signature_adoption: drawn,
    }] as EventRow[],
  });
  const actor = (id: string) => evidence.events.find((event) => event.id === id)!.actor;
  expect(actor("to-carol")).toMatchObject({ id: "alice", name: "Alice Now" });
  expect(actor("to-alice")).toMatchObject({ id: "alice", name: "Alice Now" });
  expect(actor("signed")).toMatchObject({ id: "alice", name: "Alice at Finish" });
});

describe("agreement references", () => {
  it("uses eight Crockford characters and the visible AGR format", () => {
    const references = Array.from({ length: 64 }, generateAgreementReference);
    for (const reference of references) expect(reference).toMatch(referencePattern);
    expect(references.some((reference) => /[G-HJKMNP-TV-Z]/.test(reference.slice(4)))).toBe(true);
  });

  it("retries the reference collision with a fresh candidate and leaves other errors to the caller", async () => {
    const collision = { error: { code: "23505", message: 'duplicate key violates unique constraint "agreements_reference_idx"' } };
    const differentError = { error: { code: "23505", message: 'duplicate key violates unique constraint "agreements_pkey"' } };
    const create = vi.fn<(reference: string) => Promise<{ error: (typeof collision)["error"] | null }>>()
      .mockResolvedValueOnce(collision).mockResolvedValueOnce({ error: null }).mockResolvedValue(differentError);
    await expect(createWithAgreementReference(create)).resolves.toEqual({ error: null });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0]).not.toBe(create.mock.calls[1][0]);
    await expect(createWithAgreementReference(create)).resolves.toEqual(differentError);
    expect(create).toHaveBeenCalledTimes(3);
    create.mockReset().mockResolvedValue(collision);
    await expect(createWithAgreementReference(create)).resolves.toEqual(collision);
    expect(create).toHaveBeenCalledTimes(8);
  });
});

it.each([
  ["iPhone Safari", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", "Safari 18 on iPhone"],
  ["Android Chrome", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36", "Chrome on Android"],
  ["Windows Edge", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36 Edg/133.0.0.0", "Edge on Windows"],
  ["Windows Chrome", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36", "Chrome on Windows"],
  ["macOS Safari", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15", "Safari 18 on macOS"],
  ["macOS Firefox", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:135.0) Gecko/20100101 Firefox/135.0", "Firefox on macOS"],
  ["an unknown agent", "curl/8.9.1", "Unknown device"],
  ["a missing agent", null, "Unknown device"],
])("labels %s", (_name, agent, expected) => {
  expect(evidenceDevice(agent)).toBe(expected);
});

it("names Warsaw once and uses the offsets in effect on the recorded dates", () => {
  expect(evidenceTimezoneLabel(["2026-12-03T08:00:00Z"])).toBe("All times Europe/Warsaw (UTC+01:00)");
  expect(evidenceTimezoneLabel(["2026-12-03T08:00:00Z", "2026-07-03T08:00:00Z"]))
    .toBe("All times Europe/Warsaw (UTC+01:00 / UTC+02:00)");
});

it("projects ordered people and their actual identification, and groups field activity without values", () => {
  const iso = (second: number) => `2026-12-03T08:00:${String(second).padStart(2, "0")}Z`;
  const row = { id: "agreement", reference: "AGR-7K2M-94QX", title: "Proof", created_at: iso(0), sent_at: iso(1),
    completed_at: iso(22) } as AgreementRow;
  const sender = { id: "sender", name: "Alex Sender", email: "sender@example.test" } as Member;
  const signer = { workspace_id: "workspace", agreement_id: row.id, color_slot: 1, adopted_style: "script",
    drawn_adoption: null } as const;
  const signers: Omit<SignerRow, "token_hash">[] = [
    { ...signer, id: "guest", position: 2, member_id: null, name: "Sofia Lindqvist",
      email: "sofia@example.test", display_email: "Sofia@Example.test", signed_at: iso(19) },
    { ...signer, id: "self", position: 1, member_id: sender.id, name: null,
      email: null, display_email: null, signed_at: iso(21) },
  ];
  const copy: CopyRecipientRow = { workspace_id: "workspace", agreement_id: row.id, id: "copy", position: 1,
    name: "Copy Recipient", email: "copy@example.test", display_email: null };
  const defaults = {
    workspace_id: "workspace", agreement_id: row.id, actor_method: "email_link", signer_id: "guest",
    actor_member_id: null, ip: "192.0.2.10", user_agent: null, consent_version: null,
    field_id: null, field_label: null, field_type: null, field_page: null, field_source: null,
    signature_adoption: null,
    provider_message_id: null, email_kind: null, email_receipt_id: null, email_member_id: null, email_copy_recipient_id: null,
  } as const;
  const secret = "Field contents must never enter evidence";
  const field = { kind: "field_filled", field_type: "text", field_page: 2, field_source: "save", value: secret } as const;
  const events: EventRow[] = [
    { ...defaults, kind: "signed", id: "signed", at: iso(19), actor_method: "member", actor_member_id: "clerk-member" },
    { ...defaults, ...field, id: "field-1", at: iso(12), field_id: "f1", field_label: "Position" },
    { ...defaults, ...field, id: "field-2", at: iso(14), field_id: "f2" },
    { ...defaults, kind: "emailed", id: "invite", at: iso(2), actor_method: "system",
      email_kind: "signing_request", email_receipt_id: "message1", provider_message_id: "postmark-id" },
    { ...defaults, kind: "emailed", id: "copy", signer_id: null, at: iso(23), actor_method: "system",
      email_kind: "completion", email_receipt_id: "message2", email_copy_recipient_id: copy.id },
    { ...defaults, kind: "consented", id: "consent", at: iso(11), consent_version: 1 },
    { ...defaults, kind: "opened", id: "opened", at: iso(10) },
  ];
  const files = {
    original: { id: "doc", fileName: "agreement.pdf", pageCount: 2, fileSizeLabel: "1 KB", sha256: "1".repeat(64) },
    signed: { fileName: "agreement_signed.pdf", byteSize: 1024, sha256: "2".repeat(64) },
  };
  const evidence = projectAgreementEvidence({
    row, files, organization: { id: "workspace", name: "Brightline" }, sender,
    signers, copies: [copy], events,
    members: new Map([["clerk-member", { id: "clerk-member", name: "Sofia Member", email: "member@example.test" }]]),
  });
  expect(evidence).toMatchObject({ reference: row.reference, files, copyRecipients: [{ sentAt: iso(23) }] });
  expect(evidence.signers.map((person) => person.id)).toEqual(["self", "guest"]);
  expect(evidence.signers[0]).toMatchObject({ sentAt: iso(1), identification: "member" });
  expect(evidence.signers[0].representedOrganization).toBeUndefined();
  expect(evidence.signers[1]).toMatchObject({
    name: "Sofia Lindqvist", email: "Sofia@Example.test", identification: "member",
    openedAt: iso(10), consentedAt: iso(11), sentAt: iso(2), signedAt: iso(19), consentVersion: 1, ip: defaults.ip,
  });
  expect(evidence.events.map((event) => event.id)).toEqual(["copy", "signed", "field-2", "field-1", "consent", "opened", "invite"]);
  expect(evidence.events[1].actor).toMatchObject({ name: "Sofia Member", identification: "member" });
  expect(evidence.events[2].actor).toMatchObject({ name: "Sofia Lindqvist", identification: "email_link" });
  expect(evidence.events[3].field).toEqual({ id: "f1", type: "text", label: "Position", page: 2, source: "save" });
  expect(evidence.events[6].email).toMatchObject({
    providerMessageId: "postmark-id", recipient: { role: "signer", name: "Sofia Lindqvist" },
  });
  expect(collapseEvidenceActivity(evidence.events).map(({ event, fieldCount }) => [event.id, fieldCount]))
    .toEqual([["copy", 0], ["signed", 0], ["field-2", 2], ["consent", 0], ["opened", 0], ["invite", 0]]);
  expect(JSON.stringify(evidence)).not.toContain(secret);
  expect(JSON.stringify(evidence)).not.toContain('"value"');

  const takeover = projectAgreementEvidence({
    row, files, organization: evidence.organization, sender, signers, copies: [copy],
    members: new Map([["previous", { id: "previous", name: "Previous Sender", email: "prior@example.test" }]]),
    events: [{ ...defaults, kind: "sender_taken_over", id: "transfer", at: iso(18), signer_id: null,
      actor_method: "member", actor_member_id: sender.id, previous_sender_member_id: "previous" }],
  }).events[0];
  expect(takeover.previousSender).toMatchObject({ id: "previous", name: "Previous Sender" });
  expect(evidenceEventText(takeover)).toBe("Alex Sender took over from Previous Sender");
});
