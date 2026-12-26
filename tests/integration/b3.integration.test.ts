import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Client } from "pg";
import { expect, it, vi } from "vitest";
import { declineInvitationAction, declineMemberSigningAction, openInvitationAction, openMemberSigningAction, recordInvitationOpenedAction, updateInvitationAction, updateMemberSigningAction } from "@/app/actions/signing";
import { GET as memberSigningPdf } from "@/app/api/agreements/[id]/signing-pdf/route";
import { GET as invitationPdf } from "@/app/sign/[token]/pdf/route";
import { copyAgreementDraftAction, correctSignerAction, remindSignerAction, sendCompletedCopyAction, voidAgreementAction } from "@/app/actions/agreements";
import AgreementDetailPage from "@/app/agreements/[id]/page";
import { POST as scheduleAgreements } from "@/app/api/internal/agreement-schedule/route";
import { POST as postmarkWebhook } from "@/app/api/webhooks/postmark/route";
import { GET as memberDownload } from "@/app/api/agreements/[id]/signed-pdf/route";
import { ensureCompletionCertificate, readProofObject } from "@/lib/data/real/completion-proof";
import { GET as download } from "@/app/download/[token]/route";
import { requireSigner } from "@/lib/auth/guards";
import { getMemberProfile, setSessionVerifierForTesting, type SessionResult, type VerifiedMemberAuth } from "@/lib/auth/session";
import * as sessions from "@/lib/auth/session";
import { deriveSigningToken, generateSignerToken, hashSignerToken } from "@/lib/auth/signer-token";
import { readAgreementEvidence } from "@/lib/data/real/agreement-evidence";
import { listMemberAgreements, memberViewCounts, readAgreement } from "@/lib/data/real/agreements";
import { completeAgreement, drainDueAgreementCompletions, readAgreementRow, signedPdfResponse } from "@/lib/data/real/completion";
import { DOCUMENT_BUCKET, requireMemberDocument, sha256 } from "@/lib/data/real/documents";
import { readDevelopmentMailbox } from "@/lib/data/real/mailbox";
import { finishSigning, markSigningOpened, requireMemberSigner } from "@/lib/data/real/signing";
import { deliverAgreementUpdates, developmentMailboxEnabled } from "@/lib/email/signing-outbox";
import { DRAWN_FIELD_VALUE, type DrawnAdoption } from "@/lib/domain/drawn-signature";
import { summarizeAgreementState } from "@/lib/domain/rules";
import { getServerEnv } from "@/lib/env";
import { readStoredSeal, sealAgreementPdf } from "@/lib/pdf/seal";
import { certificateContent } from "@/lib/pdf/certificate-content";
import { readSealMaterial } from "@/lib/pdf/seal-material";
import { makeSealTestIdentity, startSealTestTsa } from "../fixtures/seal-test-ca.mjs";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";
import { reminderFixtureTimes, reminderScheduleCases } from "../fixtures/reminder-schedule";

const { afterJobs, request } = vi.hoisted(() => ({
  afterJobs: [] as Array<() => unknown>,
  request: { ip: "192.0.2.3", agent: "B3 integration" },
}));
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (job: () => unknown) => afterJobs.push(job),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    host: "localhost:3000", "sec-fetch-site": "same-origin", "x-real-ip": request.ip, "user-agent": request.agent,
  }),
}));

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const activity = ["192.0.2.3", "B3 integration"] as const;
const signers = [
  { id: "sender", self: true, name: "Alex Sender", color_slot: 1 },
  { id: "first", self: false, name: "Ada Example", email: "ada@example.test", color_slot: 2 },
  { id: "last", self: false, name: "Bela Example", email: "bela@example.test", color_slot: 3 },
];

async function createSentAgreement(
  db: Client, workspace: string, member: string, includeText = false, ordered = false, colleagueId?: string,
  documentBytes?: Uint8Array, identityFields = false, initialsField = false, outsideOnly = false,
) {
  const document = randomUUID();
  await db.query(`insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
    values ($1,$2,$3,'integration.pdf',1,$4,$5)`, [
    document, workspace, member, documentBytes?.byteLength ?? 1,
    documentBytes ? sha256(documentBytes) : sha("frozen PDF fixture"),
  ]);

  const participants = outsideOnly ? signers.slice(1) : signers;
  const draft = {
    document_id: document, title: "B3 integration agreement", subject: "Sign the agreement", message: "",
    sign_in_order: ordered,
    signers: ordered && !outsideOnly ? [signers[1], signers[2], signers[0]] : participants,
    copy_recipients: [{ id: "copy", email: "copy@example.test", name: "Copy Example" }],
    fields: [...participants.map(({ id }) => ({
      id: `${id}-signature`, signer_id: id, type: "signature", required: true,
      page: 1, x: 10, y: 10, width: 120, height: 30,
    })), ...includeText ? [{
      id: "first-text", signer_id: "first", type: "text", label: "Contract role", required: true,
      page: 1, x: 10, y: 60, width: 140, height: 28,
    }] : [], ...identityFields ? ["full_name", "email"].map((type, index) => ({
      id: type, signer_id: "first", type, required: true,
      page: 1, x: 10, y: 120 + 40 * index, width: 110, height: 24,
    })) : [], ...initialsField ? [{
      id: "first-initials", signer_id: "first", type: "initials", required: true,
      page: 1, x: 150, y: 10, width: 40, height: 30,
    }] : []],
  };
  const created = await db.query<{ id: string; revision: number }>(
    "select id, revision from public.save_agreement_draft($1,$2,null,null,$3,$4,$5)",
    [workspace, member, JSON.stringify(draft), ...activity],
  );
  const { id, revision } = created.rows[0];
  const tokens = signers.map(() => generateSignerToken());
  const deliveries = signers.map((signer, index) => ({
    signer_id: signer.id, token_hash: hashSignerToken(tokens[index]),
    signer_name: signer.name, member_id: signer.id === "first" ? colleagueId : undefined,
    message: signer.self && !ordered ? null : {
      subject: draft.subject, text: "Integration fixture", html: "<p>Integration fixture</p>",
      signing_url: `http://localhost:3000/sign/${tokens[index]}`,
      ...(signer.self ? { recipient_email: "sender@example.test" } : {}),
    },
  })).filter((delivery) => participants.some((signer) => signer.id === delivery.signer_id));
  await db.query("select public.send_agreement($1,$2,$3,$4,$5,$6,$7)",
    [workspace, member, id, revision, JSON.stringify(deliveries), ...activity]);
  return { id, document, invitation: tokens[1], laterInvitation: tokens[2] };
}

async function prepareSigner(db: Client, workspace: string, agreement: string, signer: (typeof signers)[number]) {
  const scope = [workspace, agreement, signer.id];
  for (const kind of ["opened", "consented"]) {
    await db.query("select public.record_signer_activity($1,$2,$3,$4,$5,$6)", [...scope, kind, ...activity]);
  }
  const draft = await db.query<{ revision: number }>(
    "select revision from public.save_signing_draft($1,$2,$3,0,'{}'::jsonb,'script')", scope,
  );
  return draft.rows[0].revision;
}

async function finishSigner(db: Client, workspace: string, agreement: string, signer: (typeof signers)[number],
  revision: number, grant = generateSignerToken()) {
  const result = await db.query<{ signed_at: Date; needs_completion: boolean }>(
    "select * from public.finish_signing($1,$2,$3,$4,$5,$6,$7,$8)",
    [workspace, agreement, signer.id, revision, JSON.stringify({ [`${signer.id}-signature`]: signer.name }),
      hashSignerToken(grant), ...activity],
  );
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0].signed_at).toBeInstanceOf(Date);
  return result.rows[0].needs_completion;
}

async function updateReceipts(db: Client, workspace: string, agreement: string) {
  const { rows } = await db.query(`select m.kind, e.kind as event_kind, e.signer_id as signed_by,
    m.member_id, m.signer_id, m.copy_recipient_id
    from public.email_outbox m join public.agreement_events e
      on e.workspace_id = m.workspace_id and e.agreement_id = m.agreement_id and e.id = m.event_id
    where m.workspace_id = $1 and m.agreement_id = $2 and m.kind <> 'signing_request'`, [workspace, agreement]);
  return rows;
}

async function withAgreement(test: (fixture: {
  db: Client; workspace: string; member: string; agreement: string; document: string;
  owner: VerifiedMemberAuth; invitation: string; laterInvitation: string; colleague?: VerifiedMemberAuth;
}) => Promise<void>, includeText = false, options: {
  ordered?: boolean; bindColleague?: boolean; documentBytes?: Uint8Array; identityFields?: boolean;
  deliverFirstInvitation?: boolean; initialsField?: boolean; outsideOnly?: boolean;
} = {}) {
  const db = await connectDevDb();
  const organizationId = `org_${randomUUID().replaceAll("-", "")}`;
  let workspace: string | undefined;
  try {
    await db.query("set role service_role");
    const organization = await db.query<{ id: string }>("select id from public.ensure_workspace($1)", [organizationId]);
    workspace = organization.rows[0].id;
    const clerkUserId = `user_${randomUUID().replaceAll("-", "")}`;
    const user = await db.query<{ id: string }>("select id from public.ensure_workspace_member($1,$2)", [workspace, clerkUserId]);
    const member = user.rows[0].id;
    const owner: VerifiedMemberAuth = {
      kind: "active", clerkUserId, clerkOrgId: organizationId, orgRole: "org:admin",
      workspaceId: workspace, workspaceTimezone: "UTC", memberId: member,
    };
    let colleague: VerifiedMemberAuth | undefined;
    if (options.bindColleague) {
      const clerkUserId = `user_${randomUUID().replaceAll("-", "")}`;
      const { rows } = await db.query<{ id: string }>("select id from public.ensure_workspace_member($1,$2)", [workspace, clerkUserId]);
      colleague = { ...owner, orgRole: "org:member", clerkUserId, memberId: rows[0].id };
    }
    // Let tests that need a handed-off invitation finish it before the shared drain can claim it.
    await db.query("begin");
    let created: Awaited<ReturnType<typeof createSentAgreement>>;
    try {
      created = await createSentAgreement(db, workspace, member, includeText, options.ordered, colleague?.memberId,
        options.documentBytes, options.identityFields, options.initialsField, options.outsideOnly);
      if (options.deliverFirstInvitation) await deliverNextInvitation(db, workspace, member, created.id);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    await test({ db, workspace, member, agreement: created.id, document: created.document, owner,
      invitation: created.invitation, laterInvitation: created.laterInvitation, colleague });
  } finally {
    setSessionVerifierForTesting(null);
    afterJobs.length = 0;
    try {
      if (workspace) {
        // Test-owned teardown uses the operator connection so runtime grants stay restricted.
        await db.query("reset role");
        await db.query("delete from public.agreements where workspace_id = $1", [workspace]);
        await db.query("delete from public.workspaces where id = $1", [workspace]);
      }
    } finally {
      await db.end();
    }
  }
}

function fixtureProfiles(owner: VerifiedMemberAuth, session: () => SessionResult, verified = () => true,
  senderName = () => "Alex Sender", senderEmail = () => "sender@example.test",
) {
  setSessionVerifierForTesting({
    verifySession: async () => session(),
    getMemberProfile: async (auth) => {
      const isSender = auth.memberId === owner.memberId;
      return {
        member: { id: auth.memberId, orgId: auth.workspaceId, name: isSender ? senderName() : "Ada Example",
          firstName: isSender ? "Alex" : "Ada", initials: isSender ? "AS" : "AE",
          email: isSender ? senderEmail() : "Ada@Example.Test", emailVerified: isSender || verified(),
          savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true },
        organization: { id: auth.workspaceId, name: "Fixture", initials: "F", logoKind: "monogram", timezone: "UTC" },
      };
    },
  });
}

it.each(["typed", "drawn"])("keeps the self-signer's identity from a %s Finish after a profile change", (adoption) =>
  withAgreement(async ({ db, workspace, agreement, owner }) => {
    let name = "Alex Before";
    let email = "before@example.test";
    fixtureProfiles(owner, () => owner, () => true, () => name, () => email);
    await expect(openMemberSigningAction(agreement)).resolves.toMatchObject({ ok: true, data: { state: "active" } });
    await expect(updateMemberSigningAction(agreement, { kind: "consent" })).resolves.toMatchObject({ ok: true });
    const signature = { strokes: [[[16, 20], [220, 100], [810, 250]]], pointerType: "pen" };
    await expect(updateMemberSigningAction(agreement, adoption === "drawn"
      ? { kind: "drawn", revision: 0, signature } : { kind: "style", revision: 0, style: "script" }))
      .resolves.toMatchObject({ ok: true, data: { revision: 1 } });
    await expect(updateMemberSigningAction(agreement, { kind: "finish", revision: 1 }))
      .resolves.toMatchObject({ ok: true, data: { signer: { status: "signed" } } });
    name = "Alex After";
    email = "after@example.test";
    const { rows } = await db.query(`select signed_member_identity, display_email from public.agreement_signers
      where workspace_id = $1 and agreement_id = $2 and id = 'sender'`, [workspace, agreement]);
    expect(rows).toEqual([{
      signed_member_identity: { id: owner.memberId, name: "Alex Before", email: "before@example.test" },
      display_email: null,
    }]);
    if (adoption === "drawn") {
      const { rows } = await db.query(`select signer_name from public.agreement_events
        where workspace_id = $1 and agreement_id = $2 and signer_id = 'sender' and kind = 'signed'`, [workspace, agreement]);
      expect(rows).toEqual([{ signer_name: "Alex Before" }]);
    }
    expect((await readAgreementEvidence(await readAgreementRow(workspace, agreement))).signers)
      .toContainEqual(expect.objectContaining({ id: "sender", name: "Alex Before", email: "before@example.test" }));
  }));

it("keeps a held colleague out of the list, detail and PDF until handover, and cuts access at expiry", () =>
  withAgreement(async ({ db, workspace, agreement, document, colleague, owner }) => {
    if (!colleague) throw new Error("Missing colleague fixture.");
    await db.query(`update public.agreement_signers set member_id = null,
      email = 'first-outside@example.test', display_email = 'first-outside@example.test'
      where workspace_id = $1 and agreement_id = $2 and id = 'first'`, [workspace, agreement]);
    await db.query(`update public.agreement_signers set member_id = $3
      where workspace_id = $1 and agreement_id = $2 and id = 'last'`, [workspace, agreement, colleague.memberId]);
    fixtureProfiles(owner, () => colleague);
    const invited = colleague;
    const profile = await getMemberProfile(invited);
    async function hidden() {
      await expect(listMemberAgreements(invited, profile)).resolves.toEqual([]);
      await expect(memberViewCounts(invited, profile)).resolves.toEqual({
        all: 0, drafts: 0, completed: 0, waiting: 0, "needs-signature": 0,
      });
      await expect(readAgreement(agreement, invited, profile)).rejects.toMatchObject({ status: 404 });
      await expect(requireMemberDocument(document, invited)).rejects.toMatchObject({ status: 404 });
    }
    await hidden();
    const revision = await prepareSigner(db, workspace, agreement, signers[1]);
    await finishSigner(db, workspace, agreement, signers[1], revision);
    await expect(listMemberAgreements(colleague, profile)).resolves.toEqual([expect.objectContaining({ id: agreement })]);
    await expect(memberViewCounts(colleague, profile)).resolves.toEqual({
      all: 1, drafts: 0, completed: 0, waiting: 0, "needs-signature": 1,
    });
    const identity = vi.spyOn(sessions, "getClerkMemberIdentity").mockResolvedValue({
      name: profile.member.name, email: profile.member.email,
    });
    try {
      await expect(readAgreement(agreement, colleague, profile)).resolves.toMatchObject({ id: agreement });
    } finally { identity.mockRestore(); }
    await expect(requireMemberDocument(document, colleague)).resolves.toMatchObject({ id: document });
    await db.query("update public.agreements set expires_at = clock_timestamp() - interval '1 minute' where id = $1", [agreement]);
    await hidden();
    await expect(requireMemberDocument(document, owner)).resolves.toMatchObject({ id: document });
  }, false, { ordered: true, bindColleague: true }));

it("shares only committed drawings across the ordered two-signer handover", () =>
  withAgreement(async ({ agreement, owner, invitation, laterInvitation }) => {
    fixtureProfiles(owner, () => owner);
    const signature = { strokes: [[[16, 20], [220, 100], [810, 250]]], pointerType: "pen" };
    const initials = { strokes: [[[10, 15], [90, 50], [140, 180]]], pointerType: "touch" };
    await expect(openInvitationAction(invitation)).resolves.toMatchObject({ ok: true, data: { state: "active" } });
    await expect(updateInvitationAction(invitation, { kind: "consent" })).resolves.toMatchObject({ ok: true });
    await expect(updateInvitationAction(invitation, { kind: "drawn", revision: 0, signature, initials }))
      .resolves.toMatchObject({ ok: true, data: { revision: 1 } });
    const profile = await getMemberProfile(owner);
    const draftView = await readAgreement(agreement, owner, profile);
    expect(draftView.fields.every((field) => field.value === undefined && !("committedStrokes" in field))).toBe(true);
    expect(await openInvitationAction(laterInvitation)).toMatchObject({ ok: true, data: { state: "waiting-turn" } });

    await expect(updateInvitationAction(invitation, { kind: "finish", revision: 1 }))
      .resolves.toMatchObject({ ok: true, data: { signer: { status: "signed" } } });
    const second = await openInvitationAction(laterInvitation);
    expect(second).toMatchObject({ ok: true, data: { state: "active" } });
    if (!second.ok || second.data.state !== "active") throw new Error("Missing second signer session.");
    const { otherCommittedFields, myFields, drawnAdoption, revision } = second.data.session;
    expect.soft(otherCommittedFields).toHaveLength(2);
    expect.soft(otherCommittedFields).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "first-signature", value: DRAWN_FIELD_VALUE, committedStrokes: signature.strokes }),
      expect.objectContaining({ id: "first-initials", value: DRAWN_FIELD_VALUE, committedStrokes: initials.strokes }),
    ]));
    expect(drawnAdoption).toBeUndefined();
    expect(revision).toBe(0);
    expect(myFields.every((field) => field.value === undefined && !("committedStrokes" in field))).toBe(true);
    const sender = await readAgreement(agreement, owner, profile);
    expect(sender.status).toBe("waiting");
    expect(sender.fields.filter(({ signerId }) => signerId === "first")).toEqual(otherCommittedFields);
  }, false, { ordered: true, outsideOnly: true, initialsField: true }), 45_000);

it("[B1 migration] atomically commits drawn signature and initials, locks the drawing, and publishes both PDFs", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const documentBytes = await pdf.save();
  await withAgreement(async ({ db, workspace, agreement, owner, invitation, laterInvitation, document }) => {
    fixtureProfiles(owner, () => owner);
    const signature = { strokes: [[[16, 20], [220, 100], [810, 250]]], pointerType: "pen" };
    const initials = { strokes: [[[10, 15], [90, 50], [140, 180]]], pointerType: "touch" };
    const expected: DrawnAdoption = {
      signature: { strokes: [[[16, 20], [220, 100], [810, 250]]], pointerType: "pen",
        sha256: sha(JSON.stringify(signature.strokes)) },
      initials: { strokes: [[[10, 15], [90, 50], [140, 180]]], pointerType: "touch",
        sha256: sha(JSON.stringify(initials.strokes)) },
    };
    const adoption = { kind: "drawn", revision: 0, signature, initials };
    await expect(updateInvitationAction(invitation, adoption)).resolves.toMatchObject({ ok: false });
    await expect(openInvitationAction(invitation)).resolves.toMatchObject({ ok: true, data: { state: "active" } });
    await expect(updateInvitationAction(invitation, { kind: "consent" })).resolves.toMatchObject({ ok: true });
    await expect(updateInvitationAction(invitation, { ...adoption, initials: undefined }))
      .resolves.toMatchObject({ ok: false, error: "Draw your initials as well as your signature." });
    await expect(updateInvitationAction(invitation, adoption))
      .resolves.toMatchObject({ ok: true, data: { revision: 1, drawnAdoption: expected } });
    await expect(updateInvitationAction(invitation, adoption)).resolves.toMatchObject({ ok: false });
    await expect(updateInvitationAction(invitation, { kind: "field", fieldId: "first-text", value: "Approved", revision: 1 }))
      .resolves.toMatchObject({ ok: true, data: { revision: 2 } });
    await expect(openInvitationAction(invitation)).resolves.toMatchObject({
      ok: true, data: { session: { revision: 2, drawnAdoption: expected } },
    });
    const peer = await openInvitationAction(laterInvitation);
    expect(peer).toMatchObject({ ok: true, data: { state: "active" } });
    if (peer.ok && peer.data.state === "active") expect(peer.data.session.drawnAdoption).toBeUndefined();
    const scope = [workspace, agreement, "first"];
    const original = JSON.stringify(expected);
    await expect(db.query(`update public.agreement_signing_drafts set adopted_style = 'print'
      where workspace_id = $1 and agreement_id = $2 and signer_id = $3`, scope)).rejects.toMatchObject({ code: "23514" });
    await expect(db.query(`update public.agreement_signing_drafts
      set drawn_adoption = jsonb_set(drawn_adoption, '{signature,sha256}', to_jsonb(repeat('0',64)))
      where workspace_id = $1 and agreement_id = $2 and signer_id = $3`, scope)).rejects.toMatchObject({ code: "23514" });

    for (const signer of [signers[0], signers[2]]) {
      const revision = await prepareSigner(db, workspace, agreement, signer);
      expect(await finishSigner(db, workspace, agreement, signer, revision)).toBe(false);
    }
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    const base = `${workspace}/${document}`;
    const frozen = `${base}/frozen.pdf`;
    try {
      expect((await bucket.upload(frozen, documentBytes, { contentType: "application/pdf" })).error).toBeNull();
      await withTimestampAuthority(async () => {
        await expect(updateInvitationAction(invitation, { kind: "finish", revision: 2 }))
          .resolves.toMatchObject({ ok: true, data: { signer: { status: "signed" }, completionPending: false } });
        const completed = await readAgreementRow(workspace, agreement);
        expect(completed).toMatchObject({ status: "completed", signed_pdf_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
        await ensureCompletionCertificate(completed);
        const signed = await bucket.download(`${base}/signed-${agreement}.pdf`);
        expect(signed.error).toBeNull();
        expect(await readStoredSeal(new Uint8Array(await signed.data!.arrayBuffer()))).toMatchObject({ source: "tsa" });
        expect(await readStoredSeal(await readProofObject(completed, "certificate"))).toMatchObject({ source: "tsa" });
      });
    } finally {
      await bucket.remove([frozen, `${base}/signed-${agreement}.pdf`, `${base}/certificate-${agreement}.pdf`]);
    }
    expect((await db.query(`select adopted_style, drawn_adoption from public.agreement_signers
      where workspace_id = $1 and agreement_id = $2 and id = $3`, scope)).rows)
      .toEqual([{ adopted_style: null, drawn_adoption: expected }]);
    expect((await db.query(`select id, value from public.agreement_fields
      where workspace_id = $1 and agreement_id = $2 and signer_id = $3 order by id`, scope)).rows)
      .toEqual(["initials", "signature", "text"].map((kind) => ({
        id: "first-" + kind, value: kind === "text" ? "Approved" : DRAWN_FIELD_VALUE,
      })));
    const { rows } = await db.query(`select signature_adoption from public.agreement_events
      where workspace_id = $1 and agreement_id = $2 and signer_id = $3 and kind = 'signed'`, scope);
    const proof = { kind: "drawn",
      signature: { pointerType: "pen", sha256: expected.signature.sha256 },
      initials: { pointerType: "touch", sha256: expected.initials!.sha256 },
    };
    expect(rows).toEqual([{ signature_adoption: proof }]);
    const completed = await readAgreementRow(workspace, agreement);
    const evidence = await readAgreementEvidence(completed);
    expect(evidence.signers.find(({ id }) => id === "first")?.signatureAdoption).toEqual(proof);
    expect(completed.completion_event_id).toBeTruthy();
    expect((await db.query(`select 1 from public.agreement_signing_drafts
      where workspace_id = $1 and agreement_id = $2 and signer_id = $3`, scope)).rowCount).toBe(0);
    await expect(db.query(`update public.agreement_signers set drawn_adoption =
      jsonb_set($4::jsonb, '{signature,pointerType}', '"mouse"')
      where workspace_id = $1 and agreement_id = $2 and id = $3`, [...scope, original]))
      .rejects.toMatchObject({ code: "PT409" });
  }, true, { initialsField: true, documentBytes });
}, 60_000);

it("[B1 migration] widens saved typed styles and preserves the deployed typed RPC", () =>
  withAgreement(async ({ db, workspace, agreement, owner, invitation }) => {
    fixtureProfiles(owner, () => owner);
    const saved = await db.query(`select saved_signature_style
      from public.save_member_signature_style($1, $2, 'caveat')`, [workspace, owner.clerkUserId]);
    expect(saved.rows).toEqual([{ saved_signature_style: "caveat" }]);
    await expect(openInvitationAction(invitation)).resolves.toMatchObject({ ok: true, data: { state: "active" } });
    await expect(updateInvitationAction(invitation, { kind: "consent" })).resolves.toMatchObject({ ok: true });
    await expect(updateInvitationAction(invitation, { kind: "style", revision: 0, style: "caveat" }))
      .resolves.toMatchObject({ ok: true, data: { revision: 1, signer: { adoptedStyle: "caveat" } } });
    await expect(updateInvitationAction(invitation, { kind: "style", revision: 1, style: "script" }))
      .resolves.toMatchObject({ ok: true, data: { revision: 2, signer: { adoptedStyle: "script" } } });
    await expect(updateInvitationAction(invitation, { kind: "finish", revision: 2 }))
      .resolves.toMatchObject({ ok: true, data: { signer: { status: "signed", adoptedStyle: "script" } } });
    const { rows } = await db.query(`select signature_adoption from public.agreement_events
      where workspace_id = $1 and agreement_id = $2 and signer_id = 'first' and kind = 'signed'`, [workspace, agreement]);
    expect(rows).toEqual([{ signature_adoption: { kind: "typed", style: "script" } }]);
  }), 60_000);

it("releases one ordered invitation at a time and denies early actions and PDF reads", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner, laterInvitation }) => {
    fixtureProfiles(owner, () => owner);
    const scope = [workspace, agreement];
    const claimNext = async (recipient: string) => {
      const { rows } = await db.query("select * from public.claim_signing_email($1,$2,$3)", [workspace, member, agreement]);
      expect(rows).toHaveLength(1);
      expect(rows[0].recipient_email).toBe(recipient);
      expect((await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null) as delivered",
        [workspace, member, agreement, rows[0].id, rows[0].claim_token])).rows).toEqual([{ delivered: true }]);
      expect((await db.query("select * from public.claim_signing_email($1,$2,$3)", [workspace, member, agreement])).rows).toEqual([]);
    };

    await claimNext("ada@example.test");
    const notice = {
      state: "waiting-turn", title: "B3 integration agreement", senderName: "Alex Sender",
      organization: { name: "Fixture", logoKind: "monogram" },
    };
    const blocked = { ok: true, data: { ...notice, predecessors: ["Ada Example"] } };
    const lateMember = { ok: true, data: { ...notice, predecessors: ["Ada Example", "Bela Example"] } };
    expect(await openInvitationAction(laterInvitation)).toEqual(blocked);
    expect(await openMemberSigningAction(agreement)).toEqual(lateMember);
    expect(await recordInvitationOpenedAction(laterInvitation)).toEqual({ ok: false, error: "Not your turn yet" });
    for (const action of [{ kind: "consent" }, { kind: "style", revision: 0, style: "script" },
      { kind: "field", revision: 0, fieldId: "last-signature", value: "Bela Example" }, { kind: "finish", revision: 0 }]) {
      expect(await updateInvitationAction(laterInvitation, action)).toEqual({ ok: false, error: "Not your turn yet" });
      expect(await updateMemberSigningAction(agreement, action)).toEqual({ ok: false, error: "Not your turn yet" });
    }
    expect((await invitationPdf(endpoint(), { params: Promise.resolve({ token: laterInvitation }) })).status).toBe(404);
    expect((await memberSigningPdf(endpoint(), memberParams(agreement))).status).toBe(404);
    await expect(db.query(
      "select * from public.finish_signing($1,$2,'last',0,'{}'::jsonb,$3,null,null)",
      [...scope, sha("early")],
    )).rejects.toMatchObject({ code: "PT423" });

    const firstRevision = await prepareSigner(db, workspace, agreement, signers[1]);
    const second = await connectDevDb();
    try {
      await second.query("set role service_role");
      expect(await Promise.all([
        finishSigner(db, workspace, agreement, signers[1], firstRevision),
        finishSigner(second, workspace, agreement, signers[1], firstRevision),
      ])).toEqual([false, false]);
    } finally { await second.end(); }
    await claimNext("bela@example.test");
    expect(await openInvitationAction(laterInvitation)).toMatchObject({ ok: true, data: { state: "active" } });
    expect(await finishSigner(db, workspace, agreement, signers[2], await prepareSigner(db, workspace, agreement, signers[2]))).toBe(false);
    await claimNext("sender@example.test");
    expect(await openMemberSigningAction(agreement)).toMatchObject({ ok: true, data: { state: "active" } });
    const revision = await prepareSigner(db, workspace, agreement, signers[0]);
    expect(await finishSigner(db, workspace, agreement, signers[0], revision)).toBe(true);
    expect(await finishSigner(db, workspace, agreement, signers[0], revision)).toBe(false);
    await db.query("select public.finalize_agreement($1,$2,$3,1)", [...scope, sha("ordered signed PDF")]);
    const evidence = await readAgreementEvidence(await readAgreementRow(workspace, agreement));
    expect(evidence.signers.map(({ id }) => id)).toEqual(["first", "last", "sender"]);
    expect(evidence.events.find(({ kind }) => kind === "order_set")?.signingOrderNames)
      .toEqual(["Ada Example", "Bela Example", "Alex Sender"]);
    expect(certificateContent(evidence, "https://example.test").flatMap((block) => block.kind === "events" ? block.rows.flat() : []))
      .toContain("Signing order set at send: 1. Ada Example → 2. Bela Example → 3. Alex Sender");
    expect(evidence.events.filter(({ kind }) => kind === "completed")).toHaveLength(1);
    const updates = await updateReceipts(db, workspace, agreement);
    expect(updates.filter(({ copy_recipient_id }) => copy_recipient_id).map(({ event_kind, kind }) => ({ event_kind, kind })))
      .toEqual([{ event_kind: "completed", kind: "completion" }]);
  }, false, { ordered: true }), 45_000);

it("binds a colleague to the signed-in route and preserves simultaneous invitations when order is off", () =>
  withAgreement(async ({ db, workspace, agreement, invitation, colleague, owner }) => {
    if (!colleague) throw new Error("Missing colleague fixture.");
    fixtureProfiles(owner, () => colleague);
    expect((await db.query(`select signer_id, status from public.email_outbox
      where workspace_id = $1 and agreement_id = $2 and kind = 'signing_request' order by signer_id`,
    [workspace, agreement])).rows).toEqual([{ signer_id: "first", status: "pending" }, { signer_id: "last", status: "pending" }]);
    expect(await openInvitationAction(invitation)).toEqual({ ok: true, data: { state: "not-found" } });
    const profile = await getMemberProfile(colleague);
    const visible = await listMemberAgreements(colleague, profile);
    expect(visible.map((row) => [row.id, summarizeAgreementState(row, profile.member.email, colleague.memberId).bucket]))
      .toEqual([[agreement, "needs-signature"]]);
    expect(await openMemberSigningAction(agreement)).toMatchObject({ ok: true, data: { state: "active" } });
    const style = await updateMemberSigningAction(agreement, { kind: "consent" });
    expect(style.ok).toBe(true);
    const saved = await updateMemberSigningAction(agreement, { kind: "style", style: "script", revision: 0 });
    expect(saved).toMatchObject({ ok: true, data: { revision: 1 } });
    expect(await updateMemberSigningAction(agreement, { kind: "finish", revision: 1 })).toMatchObject({ ok: true });
    expect((await db.query(`select actor_member_id, actor_method from public.agreement_events
      where workspace_id = $1 and agreement_id = $2 and kind = 'signed'`, [workspace, agreement])).rows)
      .toEqual([{ actor_member_id: colleague.memberId, actor_method: "member" }]);
  }, false, { bindColleague: true }));

it("allows a verified workspace colleague to sign the same row as the email link", () =>
  withAgreement(async ({ db, workspace, agreement, owner, invitation }) => {
    const related = async (clerkOrgId: string, workspaceId: string) => {
      const clerkUserId = `user_${randomUUID().replaceAll("-", "")}`;
      const { rows } = await db.query<{ id: string }>("select id from public.ensure_workspace_member($1,$2)",
        [workspaceId, clerkUserId]);
      return { ...owner, orgRole: "org:member", clerkOrgId, workspaceId, clerkUserId, memberId: rows[0].id };
    };
    const foreignOrg = `org_${randomUUID().replaceAll("-", "")}`;
    const foreign = await db.query<{ id: string }>("select id from public.ensure_workspace($1)", [foreignOrg]);
    const foreignWorkspace = foreign.rows[0].id;
    try {
      const colleague = await related(owner.clerkOrgId, workspace);
      let session = await related(foreignOrg, foreignWorkspace);
      let verified = true;
      fixtureProfiles(owner, () => session, () => verified);
      const absent = { code: "NOT_FOUND", status: 404, message: "Not found." };
      await expect(requireMemberSigner(agreement, session)).rejects.toMatchObject(absent);
      session = colleague;
      verified = false;
      await expect(requireMemberSigner(agreement, session)).rejects.toMatchObject(absent);
      verified = true;

      expect(await openMemberSigningAction(agreement)).toMatchObject({
        ok: true, data: { state: "active", session: { signer: { id: "first" } } },
      });
      const memberActor = await requireMemberSigner(agreement, session);
      const tokenActor = await requireSigner(invitation);
      expect(memberActor).toMatchObject({ workspaceId: tokenActor.workspaceId,
        agreementId: tokenActor.agreementId, signerId: tokenActor.signerId });
      const revision = await prepareSigner(db, workspace, agreement, signers[1]);
      const signed = await finishSigning(memberActor, revision, new Headers());
      const repeated = await finishSigning(tokenActor, revision, new Headers());
      expect(signed.session.signer.signedAt).toBeTruthy();
      expect(repeated.session.signer.signedAt).toBe(signed.session.signer.signedAt);
      expect((await db.query("select signer_id from public.agreement_events where workspace_id = $1 and agreement_id = $2 and kind = 'signed'",
        [workspace, agreement])).rows).toEqual([{ signer_id: "first" }]);
      expect((await db.query(`select kind, actor_method, actor_member_id from public.agreement_events
        where workspace_id = $1 and agreement_id = $2 and signer_id = 'first' and kind in ('opened', 'signed') order by at`,
      [workspace, agreement])).rows).toEqual([
        { kind: "opened", actor_method: "member", actor_member_id: colleague.memberId },
        { kind: "signed", actor_method: "member", actor_member_id: colleague.memberId },
      ]);
    } finally {
      await db.query("delete from public.workspaces where id = $1", [foreignWorkspace]);
    }
  }));

it("keeps the last field change evidence through Finish and versions consent in the real invitation flow", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner, invitation }) => {
    fixtureProfiles(owner, () => owner);
    vi.stubEnv("CLIENT_IP_SOURCE", "railway-edge");
    const readEvents = async () => (await db.query(`select kind, signer_id, at, host(ip) as ip, user_agent,
      actor_method, actor_member_id, consent_version, field_id, field_type, field_label, field_page, field_source
      from public.agreement_events where workspace_id = $1 and agreement_id = $2 order by at, id`, [workspace, agreement])).rows;
    try {
      expect(await openInvitationAction(invitation)).toMatchObject({ ok: true, data: { state: "active" } });
      expect(await updateInvitationAction(invitation, { kind: "consent" })).toMatchObject({ ok: true });
      expect(await updateInvitationAction(invitation, { kind: "style", revision: 0, style: "script" }))
        .toMatchObject({ ok: true, data: { revision: 1 } });
      expect(await updateInvitationAction(invitation, { kind: "field", revision: 1, fieldId: "first-text", value: "First entry" }))
        .toMatchObject({ ok: true, data: { revision: 2 } });
      request.ip = "192.0.2.8";
      request.agent = "Last field change";
      expect(await updateInvitationAction(invitation, { kind: "field", revision: 2, fieldId: "first-text", value: "Private final entry" }))
        .toMatchObject({ ok: true, data: { revision: 3 } });
      const { rows: [saved] } = await db.query(`select (field_evidence->'first-text'->>'at')::timestamptz as at
        from public.agreement_signing_drafts where workspace_id = $1 and agreement_id = $2 and signer_id = 'first'`, [workspace, agreement]);
      request.ip = "192.0.2.9";
      request.agent = "Style and Finish";
      expect(await updateInvitationAction(invitation, { kind: "style", revision: 3, style: "print" }))
        .toMatchObject({ ok: true, data: { revision: 4 } });
      expect(await updateInvitationAction(invitation, { kind: "finish", revision: 4 })).toMatchObject({ ok: true });
      expect(await updateInvitationAction(invitation, { kind: "finish", revision: 4 })).toMatchObject({ ok: true });
      const events = await readEvents();
      const actor = { ip: activity[0], user_agent: activity[1], actor_method: "email_link" };
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "created", ...actor, actor_method: "member", actor_member_id: member }),
        expect.objectContaining({ kind: "sent", ...actor, actor_method: "member", actor_member_id: member }),
        expect.objectContaining({ kind: "opened", ...actor, signer_id: "first" }),
        expect.objectContaining({ kind: "consented", ...actor, signer_id: "first", consent_version: 1 }),
        expect.objectContaining({ kind: "signed", actor_method: "email_link", ip: request.ip, user_agent: request.agent }),
      ]));
      const fields = events.filter((event) => event.kind === "field_filled");
      expect(fields).toHaveLength(2);
      expect(fields[0]).toMatchObject({
        field_id: "first-text", field_label: "Contract role", field_type: "text", field_page: 1,
        at: saved.at, ip: "192.0.2.8", user_agent: "Last field change", field_source: "save", actor_method: "email_link",
      });
      expect(fields[1]).toMatchObject({ field_id: "first-signature", field_source: "save", user_agent: "Style and Finish" });
      expect(saved.at.getTime()).toBeLessThan(events.find((event) => event.kind === "signed").at.getTime());
      const evidence = await readAgreementEvidence(await readAgreementRow(workspace, agreement));
      expect(evidence.signers[1]).toMatchObject({ consentVersion: 1, identification: "email_link", ip: request.ip });
      expect(JSON.stringify(evidence)).not.toContain("Private final entry");
    } finally {
      vi.unstubAllEnvs();
      request.ip = activity[0];
      request.agent = activity[1];
    }
  }, true), 60_000);

async function finishAll(db: Client, workspace: string, agreement: string, grant?: string) {
  for (const signer of signers) {
    const needsCompletion = await finishSigner(db, workspace, agreement, signer,
      await prepareSigner(db, workspace, agreement, signer), grant);
    expect(needsCompletion).toBe(signer.id === "last");
  }
}

it("selects a later reminder while another workspace's completion is waiting for its certificate", () =>
  withAgreement(async ({ db, workspace, agreement }) => {
    await withAgreement(async ({ workspace: reminderWorkspace, member, agreement: waiting }) => {
      await db.query("begin");
      try {
        await finishAll(db, workspace, agreement);
        await db.query("select public.finalize_agreement($1,$2,$3,1,null,null,true)",
          [workspace, agreement, sha("signed PDF fixture")]);
        await db.query(`update public.agreement_signers set invited_at = now() - interval '2 days'
          where workspace_id = $1 and agreement_id = $2 and id = 'first'`, [reminderWorkspace, waiting]);
        expect((await db.query("select public.queue_signer_reminder($1,$2,$3,'first',true) as queued",
          [reminderWorkspace, member, waiting])).rows).toEqual([{ queued: true }]);
        await db.query(`update public.email_outbox set next_at = now() - interval '1 minute'
          where workspace_id = $1 and agreement_id = $2 and kind = 'completion'`, [workspace, agreement]);
        const receipts = await db.query<{ id: string; kind: string; next_at: Date }>(`select id, kind, next_at
          from public.email_outbox
          where (workspace_id = $1 and agreement_id = $2 and kind = 'completion')
             or (workspace_id = $3 and agreement_id = $4 and kind = 'signing_reminder')
          order by next_at`, [workspace, agreement, reminderWorkspace, waiting]);
        expect(receipts.rows[0].kind).toBe("completion");
        const reminder = receipts.rows.at(-1)!;
        expect(reminder.kind).toBe("signing_reminder");
        const due = await db.query(`select id, workspace_id from public.deliverable_email_outbox
          where id = any($1::uuid[]) and status = 'pending' and next_at <= clock_timestamp()
          order by next_at limit 50`, [receipts.rows.map(({ id }) => id)]);
        expect(due.rows).toEqual([{ id: reminder.id, workspace_id: reminderWorkspace }]);
      } finally {
        await db.query("rollback");
      }
    }, false, { deliverFirstInvitation: true });
  }), 45_000);

it.each(["tsa", "clock"] as const)("publishes the canonical sealed bytes when the time source is %s", async (source) => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Agreement to seal");
  const documentBytes = await pdf.save();
  await withAgreement(async ({ db, workspace, agreement, document, owner }) => {
    fixtureProfiles(owner, () => owner);
    const [{ env }, tsa] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
    for (const [name, value] of Object.entries({ ...env, SEAL_TSA_URLS: tsa.url + (source === "clock" ? "/down" : "") })) {
      vi.stubEnv(name, value);
    }
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    const frozen = `${workspace}/${document}/frozen.pdf`;
    const final = `${workspace}/${document}/signed-${agreement}.pdf`;
    try {
      expect((await bucket.upload(frozen, documentBytes, { contentType: "application/pdf" })).error).toBeNull();
      await finishAll(db, workspace, agreement);
      const completed = await completeAgreement(await readAgreementRow(workspace, agreement), { fresh: true });
      expect(completed.status).toBe("completed");
      const stored = await bucket.download(final);
      expect(stored.error).toBeNull();
      const bytes = new Uint8Array(await stored.data!.arrayBuffer());
      const seal = await readStoredSeal(bytes);
      expect(seal).toMatchObject({ source });
      expect(completed.signed_pdf_sha256).toBe(sha256(bytes));
      expect((await readAgreementEvidence(completed)).events.find(({ kind }) => kind === "completed")?.seal).toEqual(seal);
      expect(tsa.requests).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await tsa.close();
      expect((await bucket.remove([frozen, final])).error).toBeNull();
    }
  }, false, { documentBytes });
}, 60_000);

async function expectMailboxReceipts(db: Client, owner: VerifiedMemberAuth, agreement: string,
  kind: "completion" | "agreement_declined" | "agreement_voided", expected: number,
) {
  const mailed = async () => (await readDevelopmentMailbox(owner)).delivered
    .filter((item) => item.agreement_id === agreement && item.kind === kind);
  try {
    await expect.poll(async () => {
      const count = (await mailed()).length;
      if (count === expected) return count;
      // The hosted drain cannot resolve the synthetic Clerk identities in this fixture.
      // Make its first preparation retry due for the local worker with fixture profiles.
      const retries = await db.query(`update public.email_outbox set next_at = clock_timestamp()
        where workspace_id = $1 and agreement_id = $2 and kind = $3
          and status = 'pending' and attempts = 1 and last_failure = 'message_preparation_failed'
          and next_at > statement_timestamp()`,
      [owner.workspaceId, agreement, kind]);
      if (!retries.rowCount) return count;
      await deliverAgreementUpdates(await readAgreementRow(owner.workspaceId, agreement));
      return (await mailed()).length;
    }, { timeout: 15_000 }).toBe(expected);
  } catch (error) {
    const receipts = await createAdminSupabaseForTest().from("email_outbox")
      .select("status,attempts,last_failure").eq("workspace_id", owner.workspaceId)
      .eq("agreement_id", agreement).eq("kind", kind);
    throw new Error(`${kind} receipt states: ${JSON.stringify(receipts.data)}`, { cause: error });
  }
  return mailed();
}

async function expectCompletionMailbox(db: Client, owner: VerifiedMemberAuth, agreement: string, attached = true) {
  const copies = await expectMailboxReceipts(db, owner, agreement, "completion", 4);
  for (const copy of copies) {
    expect(copy.mailbox_message).toMatchObject({
      subject: expect.any(String), signed_url: expect.stringMatching(/file=signed$/),
      certificate_url: expect.stringMatching(/file=certificate$/),
    });
    if (attached) expect(copy.mailbox_message).toMatchObject({
      attachment_name: expect.stringMatching(/_signed\.pdf$/),
      certificate_attachment_name: expect.stringMatching(/^Certificate_AGR-/),
    });
    else expect(copy.mailbox_message).not.toHaveProperty("attachment_name");
  }
  const evidence = await readAgreementEvidence(await readAgreementRow(owner.workspaceId, agreement));
  const events = evidence.events.filter((event) => event.email?.kind === "completion");
  expect(events).toHaveLength(4);
  expect(new Set(events.map((event) => event.email?.receiptId))).toEqual(new Set(copies.map((copy) => copy.id)));
  expect(events.every((event) => event.actor.identification === "system" && event.email?.providerMessageId === null)).toBe(true);
  expect(events.find((event) => event.email?.recipient.role === "copy_recipient")?.email?.recipient)
    .toMatchObject({ id: "copy", name: "Copy Example", email: "copy@example.test" });
  expect(evidence.copyRecipients[0].sentAt).toBe(events.find((event) => event.email?.recipient.role === "copy_recipient")?.at);
  expect(evidence.events.find((event) => event.kind === "completed"))
    .toMatchObject({ actor: { identification: "system" }, ip: activity[0] });
  return copies;
}

async function withTimestampAuthority(run: (tsa: Awaited<ReturnType<typeof startSealTestTsa>>) => Promise<void>) {
  const [{ env }, tsa] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
  for (const [name, value] of Object.entries({ ...env, SEAL_TSA_URLS: tsa.url })) vi.stubEnv(name, value);
  try { await run(tsa); } finally { vi.unstubAllEnvs(); await tsa.close(); }
}

function endpoint(file?: string) {
  return new Request("http://localhost:3000/" + (file ? "?file=" + file : ""));
}

const grantParams = (token: string) => ({ params: Promise.resolve({ token }) });
const memberParams = (id: string) => ({ params: Promise.resolve({ id }) });

async function deliverNextInvitation(db: Client, workspace: string, member: string, agreement: string) {
  const { rows } = await db.query("select * from public.claim_signing_email($1,$2,$3)", [workspace, member, agreement]);
  expect(rows).toHaveLength(1);
  const receipt = rows[0];
  await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null)",
    [workspace, member, agreement, receipt.id, receipt.claim_token]);
}

const scheduleSecret = "schedule-integration-only".padEnd(32, "s");
const webhookSecret = "webhook-integration-only".padEnd(32, "w");

function scheduleRequest(authorization?: string) {
  return new Request("http://localhost:3000/api/internal/agreement-schedule", {
    method: "POST", headers: authorization ? { authorization } : {},
  });
}

function sendSchedule() {
  return scheduleAgreements(scheduleRequest(`Bearer ${scheduleSecret}`));
}

function postBounce(MessageID: string, secret = webhookSecret, Type = "HardBounce") {
  return postmarkWebhook(new Request("http://localhost:3000/api/webhooks/postmark", {
    method: "POST", headers: { "x-postmark-webhook-secret": secret },
    body: JSON.stringify({ RecordType: "Bounce", MessageID, Type }),
  }));
}

async function scheduleFixture(run: () => Promise<void>) {
  vi.stubEnv("REMINDERS_CRON_SECRET", scheduleSecret);
  vi.stubEnv("POSTMARK_WEBHOOK_SECRET", webhookSecret);
  vi.stubEnv("EMAIL_TRANSPORT", "mailbox");
  vi.stubEnv("DEV_PREVIEW_ORIGIN", undefined);
  vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
  try { await run(); } finally { vi.unstubAllEnvs(); }
}

it("queues and delivers one due reminder under overlapping schedule calls, with none for held signers", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner, invitation }) => scheduleFixture(async () => {
    fixtureProfiles(owner, () => owner);
    await deliverNextInvitation(db, workspace, member, agreement);
    const identity = [workspace, agreement];
    await db.query(`update public.agreement_signers set invited_at = clock_timestamp() - interval '3 days 1 minute'
      where workspace_id = $1 and agreement_id = $2 and id = 'first'`, identity);
    const reminders = () => db.query(`select signer_id, status, mailbox_message from public.email_outbox
      where workspace_id = $1 and agreement_id = $2 and kind = 'signing_reminder'`, identity);
    for (const bearer of [undefined, "Bearer wrong"]) {
      expect((await scheduleAgreements(scheduleRequest(bearer))).status).toBe(404);
    }
    expect((await reminders()).rows).toEqual([]);
    expect((await Promise.all([sendSchedule(), sendSchedule()])).map((response) => response.status)).toEqual([200, 200]);
    const row = await readAgreementRow(workspace, agreement);
    await Promise.all([deliverAgreementUpdates(row), deliverAgreementUpdates(row)]);
    expect((await reminders()).rows).toEqual([expect.objectContaining({
      signer_id: "first", status: "sent", mailbox_message: expect.objectContaining({ signing_url: `http://localhost:3000/sign/${invitation}` }),
    })]);
    expect((await db.query(`select count(*)::int as count from public.agreement_events
      where workspace_id = $1 and agreement_id = $2 and kind = 'reminded'`, identity)).rows).toEqual([{ count: 1 }]);
    expect(await remindSignerAction(workspace, agreement, "last")).toMatchObject({ ok: false });
    expect(await remindSignerAction(workspace, agreement, "first")).toMatchObject({ ok: true });
    expect(await remindSignerAction(workspace, agreement, "first")).toMatchObject({ ok: false });
  }), false, { ordered: true }), 45_000);

it.each(reminderScheduleCases)("scheduler matches the reminder projection fixture for $label", (scenario) =>
  withAgreement(async ({ db, workspace, agreement }) => {
    const { rows: [{ now }] } = await db.query<{ now: Date }>("select clock_timestamp() as now");
    const times = reminderFixtureTimes(scenario, now.getTime());
    await db.query("begin");
    try {
      await db.query("set local time zone 'Europe/Warsaw'");
      await db.query("update public.agreements set expires_at = $3, reminder_days = $4 where workspace_id = $1 and id = $2",
        [workspace, agreement, times.deadline, scenario.days]);
      await db.query(`update public.agreement_signers set
        invited_at = case id when 'first' then $3::timestamptz else $4::timestamptz end,
        last_reminder_at = case when id = 'first' then $5::timestamptz end,
        last_manual_reminder_at = case when id = 'first' then $5::timestamptz end
        where workspace_id = $1 and agreement_id = $2 and id in ('first','last')`,
      [workspace, agreement, times.firstInvited, times.lastInvited, times.firstReminded ?? null]);
      await db.query("select public.run_agreement_schedule()");
      const { rows } = await db.query<{ signer_id: string }>(`select signer_id from public.email_outbox
        where workspace_id = $1 and agreement_id = $2 and kind = 'signing_reminder' order by signer_id`, [workspace, agreement]);
      expect(rows.map((receipt) => receipt.signer_id)).toEqual(scenario.queued);
    } finally {
      await db.query("rollback");
    }
  }, false, { ordered: scenario.ordered, outsideOnly: true }), 45_000);

it("reads the same recorded signing-page visit on the sender's detail and list", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner, invitation }) => {
    fixtureProfiles(owner, () => owner);
    await deliverNextInvitation(db, workspace, member, agreement);
    expect(await recordInvitationOpenedAction(invitation)).toMatchObject({ ok: true });
    const profile = await getMemberProfile(owner);
    const details = await readAgreement(agreement, owner, profile);
    const openedAt = details.signers.find((signer) => signer.id === "first")?.openedAt;
    expect(openedAt).toEqual(expect.any(String));
    const list = await listMemberAgreements(owner, profile);
    expect(list.find((item) => item.id === agreement)?.signers.find((signer) => signer.id === "first"))
      .toMatchObject({ status: "opened", openedAt });
  }, false, { ordered: true, outsideOnly: true }), 45_000);

it("requeues a stranded ordered invitation for the current identity only, with the original link", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner }) => scheduleFixture(async () => {
    fixtureProfiles(owner, () => owner);
    await deliverNextInvitation(db, workspace, member, agreement);
    await finishSigner(db, workspace, agreement, signers[1], await prepareSigner(db, workspace, agreement, signers[1]));
    const secret = "signing-link-integration".padEnd(32, "s");
    const seed = "a".repeat(48);
    const token = deriveSigningToken(seed, secret);
    vi.stubEnv("SIGNING_LINK_SECRET", secret);
    const scope = [workspace, agreement];
    await db.query(`update public.agreement_signers set link_seed = $3, token_hash = $4
      where workspace_id = $1 and agreement_id = $2 and id = 'last'`, [...scope, seed, hashSignerToken(token)]);
    const [claimed] = (await db.query("select * from public.claim_signing_email($1,$2,$3)", [workspace, member, agreement])).rows;
    expect(claimed).toBeDefined();
    expect((await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'failed',null,'delivery_unconfirmed') as done",
      [workspace, member, agreement, claimed.id, claimed.claim_token])).rows).toEqual([{ done: true }]);

    const detail = await readAgreement(agreement, owner, await getMemberProfile(owner));
    expect(detail.signers.find(({ id }) => id === "last")?.invitationUnconfirmed).toBe(true);
    expect(await remindSignerAction(workspace, agreement, "sender")).toMatchObject({ ok: false });
    const retry = await Promise.all([
      remindSignerAction(workspace, agreement, "last"), remindSignerAction(workspace, agreement, "last"),
    ]);
    expect(retry.filter(({ ok }) => ok)).toHaveLength(1);
    expect(afterJobs).toHaveLength(1);
    await afterJobs[0]();
    const { rows } = await db.query(`select id, status, mailbox_message from public.email_outbox
      where workspace_id = $1 and agreement_id = $2 and signer_id = 'last' and kind = 'signing_request'`, scope);
    expect(rows).toEqual([expect.objectContaining({ id: claimed.id, status: "sent",
      mailbox_message: expect.objectContaining({ signing_url: `http://localhost:3000/sign/${token}`, ordered_turn: true }),
    })]);
    expect(await requireSigner(token)).toMatchObject({ signerId: "last", identityVersion: 0 });
    expect((await readAgreement(agreement, owner, await getMemberProfile(owner))).signers
      .find(({ id }) => id === "last")).toMatchObject({ invitedAt: expect.any(String), identityVersion: 0 });
  }), false, { ordered: true }), 60_000);

it("refuses corrections that overflow a frozen identity field without changing the invitation or evidence", () =>
  withAgreement(async ({ db, workspace, agreement, owner, member, invitation }) => scheduleFixture(async () => {
    fixtureProfiles(owner, () => owner);
    const memberships = vi.spyOn(sessions, "findWorkspaceMembersByEmail").mockResolvedValue(new Map());
    try {
      await deliverNextInvitation(db, workspace, member, agreement);
      const email = `${"w".repeat(60)}@example.test`;
      expect(await correctSignerAction(workspace, agreement, "first", { name: "Ada Example", email, identityVersion: 0 }))
        .toEqual({ ok: false, code: "correct_email_fit",
          error: "The new email doesn’t fit the Email field. To make room, close this and choose Void: signing stops, and you can start a new draft with a larger field." });
      expect(await correctSignerAction(workspace, agreement, "first", {
        name: "Wide ".repeat(20).trim(), email: "ada@example.test", identityVersion: 0,
      })).toEqual({ ok: false, code: "correct_name_fit",
        error: "The new name doesn’t fit the Full name field. To make room, close this and choose Void: signing stops, and you can start a new draft with a larger field." });
      expect(await requireSigner(invitation)).toMatchObject({ signerId: "first", identityVersion: 0 });
      expect((await db.query(`select status, identity_version from public.email_outbox
        where workspace_id = $1 and agreement_id = $2 and signer_id = 'first' and kind = 'signing_request'`,
      [workspace, agreement])).rows).toEqual([{ status: "sent", identity_version: 0 }]);
      expect((await db.query(`select id from public.agreement_events
        where workspace_id = $1 and agreement_id = $2 and kind = 'corrected'`, [workspace, agreement])).rows)
        .toHaveLength(0);
    } finally { memberships.mockRestore(); }
  }), false, { ordered: true, identityFields: true }), 60_000);

it("expires once, closes invited and held links, and leaves committed Finish intent in progress", () =>
  withAgreement(async ({ db, workspace, agreement, owner, invitation, laterInvitation, member }) => scheduleFixture(async () => {
    fixtureProfiles(owner, () => owner);
    const inProgress = await createSentAgreement(db, workspace, member);
    for (const signer of signers) {
      const revision = await prepareSigner(db, workspace, inProgress.id, signer);
      await finishSigner(db, workspace, inProgress.id, signer, revision);
    }
    await db.query(`update public.agreements set expires_at = clock_timestamp() - interval '1 minute'
      where workspace_id = $1 and id in ($2, $3)`, [workspace, agreement, inProgress.id]);
    expect((await Promise.all([sendSchedule(), sendSchedule()])).map((response) => response.status)).toEqual([200, 200]);
    const row = await readAgreementRow(workspace, agreement);
    expect(row).toMatchObject({ status: "expired" });
    expect(await readAgreementRow(workspace, inProgress.id)).toMatchObject({ status: "waiting", completion_event_id: expect.any(String) });
    for (const token of [invitation, laterInvitation]) {
      expect(await openInvitationAction(token)).toMatchObject({ ok: true, data: { state: "closed", closure: { status: "expired" } } });
      expect((await invitationPdf(endpoint(), grantParams(token))).status).toBe(410);
    }
    expect((await db.query(`select count(*)::int as count from public.email_outbox
      where workspace_id = $1 and agreement_id = $2 and kind = 'signing_request' and status in ('held', 'pending', 'sending')`,
    [workspace, agreement])).rows).toEqual([{ count: 0 }]);
    expect((await updateReceipts(db, workspace, agreement)).filter((receipt) => receipt.kind === "agreement_expired"))
      .toEqual([expect.objectContaining({ member_id: member, event_kind: "expired" })]);
    const late = await db.query(`select count(*)::int as count from public.agreement_events
      where workspace_id = $1 and agreement_id = $2 and kind = 'expired'`, [workspace, agreement]);
    expect(late.rows).toEqual([{ count: 1 }]);
  }), false, { ordered: true, deliverFirstInvitation: true }), 45_000);

it("scopes bounce to its receipt and replaces one unsigned signer without reviving the old link", () =>
  withAgreement(async ({ db, workspace, agreement, owner, member, invitation }) => scheduleFixture(async () => {
    fixtureProfiles(owner, () => owner);
    const memberships = vi.spyOn(sessions, "findWorkspaceMembersByEmail").mockResolvedValue(new Map());
    const secondWorkspace = await db.query<{ id: string }>("select id from public.ensure_workspace($1)",
      [`org_${randomUUID().replaceAll("-", "")}`]);
    const workspace2 = secondWorkspace.rows[0].id;
    try {
      const owner2 = await db.query<{ id: string }>("select id from public.ensure_workspace_member($1,$2)",
        [workspace2, `user_${randomUUID().replaceAll("-", "")}`]);
      await createSentAgreement(db, workspace2, owner2.rows[0].id);
      await deliverNextInvitation(db, workspace, member, agreement);
      const providerId = randomUUID();
      await db.query(`update public.email_outbox set provider_message_id = $3
        where workspace_id = $1 and agreement_id = $2 and signer_id = 'first' and kind = 'signing_request'`, [workspace, agreement, providerId]);
      expect((await postBounce(providerId, "wrong")).status).toBe(404);
      expect((await postBounce(randomUUID())).status).toBe(200);
      expect((await postBounce(providerId, webhookSecret, "SoftBounce")).status).toBe(200);
      const bouncedCount = (scope: string) => db.query(`select count(*)::int as count from public.agreement_events
        where workspace_id = $1 and kind = 'bounced'`, [scope]);
      expect((await bouncedCount(workspace)).rows).toEqual([{ count: 0 }]);
      expect((await Promise.all([postBounce(providerId), postBounce(providerId)])).map((response) => response.status)).toEqual([200, 200]);
      expect((await bouncedCount(workspace)).rows).toEqual([{ count: 1 }]);
      expect((await bouncedCount(workspace2)).rows).toEqual([{ count: 0 }]);
      expect((await updateReceipts(db, workspace, agreement)).filter((receipt) => receipt.kind === "invitation_bounced"))
        .toEqual([expect.objectContaining({ member_id: member, signed_by: "first" })]);
      const stale = await requireSigner(invitation);
      expect(await correctSignerAction(workspace, agreement, "last", {
        name: "Bela Updated", email: "bela-updated@example.test", identityVersion: 0,
      })).toMatchObject({ ok: true });
      expect((await db.query(`select status from public.email_outbox where workspace_id = $1 and agreement_id = $2
        and signer_id = 'last' and identity_version = 1`, [workspace, agreement])).rows).toEqual([{ status: "held" }]);
      const correction = { name: "Ada Updated", email: "ada-updated@example.test", identityVersion: 0 };
      expect(await correctSignerAction(workspace, agreement, "first", correction)).toMatchObject({ ok: true });
      expect(await correctSignerAction(workspace, agreement, "first", correction)).toMatchObject({ ok: false });
      expect(await openInvitationAction(invitation)).toMatchObject({ ok: true, data: { state: "closed", closure: { status: "replaced" } } });
      await expect(markSigningOpened(stale, new Headers())).rejects.toMatchObject({ status: 410 });
      const replacement = await db.query(`select status, mailbox_message from public.email_outbox
        where workspace_id = $1 and agreement_id = $2 and signer_id = 'first' and identity_version = 1`, [workspace, agreement]);
      expect(replacement.rows).toEqual([expect.objectContaining({ status: "sent",
        mailbox_message: expect.objectContaining({ recipient_email: correction.email }) })]);
      const token = new URL(replacement.rows[0].mailbox_message.signing_url).pathname.split("/").at(-1)!;
      expect(token).not.toBe(invitation);
      expect(await openInvitationAction(token)).toMatchObject({ ok: true, data: { state: "active" } });
      await updateInvitationAction(token, { kind: "consent" });
      await updateInvitationAction(token, { kind: "style", revision: 0, style: "script" });
      expect(await updateInvitationAction(token, { kind: "finish", revision: 1 })).toMatchObject({ ok: true });
      expect(await correctSignerAction(workspace, agreement, "first", { ...correction, name: "Too Late", identityVersion: 1 }))
        .toMatchObject({ ok: false, error: expect.stringContaining("already signed") });
    } finally {
      memberships.mockRestore();
      await db.query("reset role");
      await db.query("delete from public.agreements where workspace_id = $1", [workspace2]);
      await db.query("delete from public.workspaces where id = $1", [workspace2]);
    }
  }), false, { ordered: true }), 60_000);

it("closes every ordered link on decline, including the held ones, and delivers one private sender receipt", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner, invitation, laterInvitation, colleague }) => {
    let active = owner;
    fixtureProfiles(owner, () => active);
    await deliverNextInvitation(db, workspace, member, agreement);
    active = colleague!;
    const decline = await declineMemberSigningAction(agreement, "  Please correct the payment terms.  ");
    expect(decline).toMatchObject({ ok: true, data: { status: "declined", closedByName: "Ada Example" } });
    expect(await declineMemberSigningAction(agreement, "Duplicate")).toEqual(decline);
    expect(await openInvitationAction(laterInvitation)).toMatchObject({
      ok: true, data: { state: "closed", closure: { status: "declined", closedByName: "Ada Example" } },
    });
    const pdf = await invitationPdf(endpoint(), grantParams(laterInvitation));
    expect(pdf.status).toBe(410);
    expect(await pdf.text()).toBe("Ada Example declined this agreement");
    expect((await invitationPdf(endpoint(), grantParams(invitation))).status).toBe(404);
    expect(await updateInvitationAction(laterInvitation, { kind: "finish", revision: 0 })).toMatchObject({ ok: false });
    const { rows } = await db.query("select status, message from public.email_outbox where agreement_id = $1 and kind = 'signing_request' order by status", [agreement]);
    expect(rows).toEqual([{ status: "failed", message: null }, { status: "failed", message: null }, { status: "sent", message: null }]);
    expect(await updateReceipts(db, workspace, agreement)).toEqual([expect.objectContaining({ kind: "agreement_declined", member_id: member })]);
    for (const job of afterJobs.splice(0)) await job();
    const notices = await expectMailboxReceipts(db, owner, agreement, "agreement_declined", 1);
    expect(notices).toHaveLength(1);
    expect(notices[0].mailbox_message).toMatchObject({ text: expect.stringContaining("Please correct the payment terms.") });
    const list = await listMemberAgreements(owner, await getMemberProfile(owner));
    expect(list.find(({ id }) => id === agreement)?.closure).toMatchObject({
      reason: "Please correct the payment terms.", name: "Ada Example",
    });
    const evidence = await db.query(`select kind, closure_reason, actor_method, actor_member_id, user_agent
      from public.agreement_events where workspace_id = $1 and agreement_id = $2 and kind = 'declined'`, [workspace, agreement]);
    expect(evidence.rows).toEqual([{
      kind: "declined", closure_reason: "Please correct the payment terms.", actor_method: "member",
      actor_member_id: colleague!.memberId, user_agent: request.agent,
    }]);
    await expect(readAgreement(agreement, colleague!, await getMemberProfile(colleague!))).rejects.toMatchObject({ status: 404 });
  }, false, { ordered: true, bindColleague: true }), 60_000);

it("voids once mid-sequence and emails invited signers without contacting a copy recipient for the first time", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner, invitation, laterInvitation }) => {
    fixtureProfiles(owner, () => owner);
    await deliverNextInvitation(db, workspace, member, agreement);
    const revision = await prepareSigner(db, workspace, agreement, signers[1]);
    expect(await finishSigner(db, workspace, agreement, signers[1], revision)).toBe(false);
    expect(await declineInvitationAction(invitation, "Too late")).toEqual({ ok: false, error: "You already signed this agreement." });
    await deliverNextInvitation(db, workspace, member, agreement);
    expect(await voidAgreementAction(workspace, agreement, "Correcting the total.")).toEqual({ ok: true, data: null });
    expect(await voidAgreementAction(workspace, agreement, "Duplicate")).toMatchObject({ ok: false });
    for (const token of [invitation, laterInvitation]) {
      expect(await openInvitationAction(token)).toMatchObject({ ok: true, data: { state: "closed", closure: { status: "voided" } } });
      expect((await invitationPdf(endpoint(), grantParams(token))).status).toBe(410);
    }
    expect(await openMemberSigningAction(agreement)).toMatchObject({ ok: true, data: { state: "closed", closure: { status: "voided" } } });
    expect((await db.query("select value from public.agreement_fields where agreement_id = $1 and id = 'first-signature'", [agreement])).rows)
      .toEqual([{ value: "Ada Example" }]);
    expect((await db.query("select status, message from public.email_outbox where agreement_id = $1 and signer_id = 'sender' and kind = 'signing_request'", [agreement])).rows)
      .toEqual([{ status: "failed", message: null }]);
    const notices = (await updateReceipts(db, workspace, agreement)).filter(({ kind }) => kind === "agreement_voided");
    expect(notices).toHaveLength(2);
    expect(notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ signer_id: "first" }), expect.objectContaining({ signer_id: "last" }),
    ]));
    for (const job of afterJobs.splice(0)) await job();
    const mail = await expectMailboxReceipts(db, owner, agreement, "agreement_voided", 2);
    expect(mail).toHaveLength(2);
    expect(mail.find((receipt) => receipt.signer_id === "first")?.mailbox_message).toMatchObject({
      text: expect.stringContaining("Your signature stays in the agreement’s record."),
    });
    const grant = generateSignerToken();
    await db.query(`insert into public.email_outbox
        (workspace_id, agreement_id, event_id, member_id, kind, status, download_token_hash, download_expires_at)
      select workspace_id, agreement_id, id, $2, 'completion', 'failed', $3, now() + interval '15 minutes'
        from public.agreement_events where agreement_id = $1 and kind = 'voided'`, [agreement, member, hashSignerToken(grant)]);
    const downloadResponse = await download(endpoint("signed"), grantParams(grant));
    expect(downloadResponse.status).toBe(410);
    expect(downloadResponse.headers.get("location")).toBeNull();
    expect(await downloadResponse.text()).toBe("Agreement voided");
    expect((await memberDownload(endpoint("signed"), memberParams(agreement))).status).toBe(404);
  }, false, { ordered: true }), 60_000);

it.each(["declined", "voided", "finish"] as const)("the agreement lock makes %s win against a concurrent transition", (winner) =>
  withAgreement(async ({ db, workspace, agreement, member }) => {
    for (const signer of [signers[0], signers[2]]) {
      expect(await finishSigner(db, workspace, agreement, signer, await prepareSigner(db, workspace, agreement, signer))).toBe(false);
    }
    const revision = await prepareSigner(db, workspace, agreement, signers[1]);
    const other = await connectDevDb();
    const kind = winner === "declined" ? "declined" : "voided";
    const close = (client: Client) => client.query("select public.close_agreement($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
      workspace, agreement, kind, kind === "declined" ? "first" : null, kind === "voided" ? member : null,
      "Alex Sender", "Wrong price", ...activity,
    ]);
    function finish(client: Client) {
      return finishSigner(client, workspace, agreement, signers[1], revision);
    }
    try {
      await other.query("set role service_role");
      const { rows: [{ pid }] } = await other.query("select pg_backend_pid() as pid");
      await db.query("begin");
      try {
        if (winner === "finish") expect(await finish(db)).toBe(true);
        else await close(db);
        const competing = (winner === "finish" ? close(other) : finish(other)).then(
          () => null, (error: unknown) => error,
        );
        await expect.poll(async () => {
          const { rows } = await db.query("select cardinality(pg_blocking_pids($1)) as locks", [pid]);
          return rows[0].locks;
        }).toBe(1);
        await db.query("commit");
        expect(await competing).toMatchObject({ code: winner === "finish" ? "PT409" : "PT410" });
      } finally { await db.query("rollback"); }
      if (winner === "finish") {
        await db.query("select public.finalize_agreement($1,$2,$3,1,null,null,true)", [workspace, agreement, sha("completed")]);
        expect((await readAgreementRow(workspace, agreement)).status).toBe("completed");
      } else {
        const row = await readAgreementRow(workspace, agreement);
        expect(row).toMatchObject({ status: winner, completion_event_id: null });
        expect((await completeAgreement(row)).status).toBe(winner);
        for (const sql of ["select public.finalize_agreement($1,$2,$3,1,null,null)",
          "select public.finalize_agreement($1,$2,$3,1,null,null,true)"]) {
          await expect(db.query(sql, [workspace, agreement, sha("rejected")])).rejects.toMatchObject({ code: "PT409" });
        }
        expect((await updateReceipts(db, workspace, agreement)).filter(({ kind }) => kind === "completion")).toEqual([]);
      }
    } finally { await other.end(); }
  }), 60_000);

it("copies the frozen source, people, fields and order into an owner-only draft", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Frozen original");
  const bytes = await pdf.save();
  await withAgreement(async ({ workspace, agreement, document, owner, invitation, member }) => {
    let active = owner;
    fixtureProfiles(owner, () => active);
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    const original = `${workspace}/${document}/frozen.pdf`;
    const paths = [original];
    try {
      expect((await bucket.upload(original, bytes, { contentType: "application/pdf" })).error).toBeNull();
      expect(await declineInvitationAction(invitation, "Please start again.")).toMatchObject({ ok: true });
      active = { ...owner, workspaceId: randomUUID(), memberId: randomUUID() };
      expect(await copyAgreementDraftAction(active.workspaceId, agreement)).toMatchObject({ ok: false });
      active = owner;
      const copy = await copyAgreementDraftAction(workspace, agreement);
      expect(copy.ok).toBe(true);
      if (!copy.ok) throw new Error(copy.error);
      const draft = await readAgreement(copy.data, owner, await getMemberProfile(owner));
      paths.push(`${workspace}/${draft.document.id}/frozen.pdf`);
      expect(draft).toMatchObject({
        status: "draft", senderId: member, copiedFromId: agreement, signInOrder: true,
        title: "B3 integration agreement", document: { sha256: sha256(bytes), pageCount: 1 },
        senderValues: [],
      });
      expect(draft.sourceTemplateId).toBeUndefined();
      expect(summarizeAgreementState(draft, "", member).bucket).toBe("drafts");
      await expect(AgreementDetailPage({ params: Promise.resolve({ id: draft.id }) }))
        .rejects.toMatchObject({ digest: expect.stringContaining(`/agreements/new?draft=${draft.id}`) });
      expect(draft.document.id).not.toBe(document);
      expect(draft.signers.map(({ id }) => id)).toEqual(["first", "last", "sender"]);
      expect(draft.copyRecipients.map(({ email }) => email)).toEqual(["copy@example.test"]);
      expect(draft.fields.map(({ id, value }) => ({ id, value }))).toEqual(signers.map(({ id }) => ({
        id: `${id}-signature`, value: undefined,
      })));
      const stored = await bucket.download(paths[1]);
      expect(stored.error).toBeNull();
      expect(sha256(new Uint8Array(await stored.data!.arrayBuffer()))).toBe(sha256(bytes));
    } finally { await bucket.remove(paths); }
  }, false, { ordered: true, documentBytes: bytes });
}, 60_000);

it("uses the expiry of a real Finish grant to cap an oversized Storage redirect", () =>
  withAgreement(async ({ db, workspace, agreement, document }) => {
    const grant = generateSignerToken();
    await finishAll(db, workspace, agreement, grant);
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = await pdf.save();
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    const path = `${workspace}/${document}/signed-${agreement}.pdf`;
    try {
      expect((await bucket.upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
      await db.query("select public.finalize_agreement($1,$2,$3,19000001,null,null)", [workspace, agreement, sha256(bytes)]);
      const { rows: [{ expiry }] } = await db.query(`update public.agreements set finish_download_expires_at = date_trunc('second', now()) + interval '30 seconds'
        where id = $1 returning finish_download_expires_at as expiry`, [agreement]);
      const response = await download(endpoint("signed"), grantParams(grant));
      expect(response.status).toBe(302);
      const token = new URL(response.headers.get("location")!).searchParams.get("token")!;
      const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
      expect(payload.exp * 1_000).toBeLessThanOrEqual(expiry.getTime());
      await db.query("update public.agreements set finish_download_expires_at = now() - interval '1 second' where id = $1", [agreement]);
      expect((await download(endpoint("signed"), grantParams(grant))).status).toBe(404);
    } finally { await bucket.remove([path]); }
  }), 60_000);

it("holds an oversized completion receipt until the certificate exists, then sends both 90-day links", () =>
  withAgreement(async ({ db, workspace, agreement, owner, member, document }) => {
    fixtureProfiles(owner, () => owner);
    expect(developmentMailboxEnabled(getServerEnv())).toBe(true);
    const stale = await readAgreementRow(workspace, agreement);
    expect(stale.status).toBe("waiting");
    await finishAll(db, workspace, agreement);
    await db.query("update public.email_outbox set status = 'failed', message = null where agreement_id = $1 and kind <> 'completion'",
      [agreement]);
    await db.query("select public.finalize_agreement($1,$2,$3,17899255,null,null,true)",
      [workspace, agreement, sha("published large fixture")]);
    expect((await db.query("select * from public.claim_agreement_email($1,$2,$3,false,true)",
      [workspace, member, agreement])).rows).toHaveLength(0);
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    try {
      await withTimestampAuthority(async () => { await deliverAgreementUpdates(stale); });
      const copies = await expectCompletionMailbox(db, owner, agreement, false);
      for (const { id } of copies) {
        const { rows } = await db.query("select extract(epoch from (download_expires_at - sent_at)) as seconds from public.email_outbox where id = $1", [id]);
        expect(Number(rows[0].seconds)).toBeGreaterThan(90 * 86_400 - 60);
        expect(Number(rows[0].seconds)).toBeLessThanOrEqual(90 * 86_400);
      }
    } finally { await bucket.remove([`${workspace}/${document}/certificate-${agreement}.pdf`]); }
  }), 60_000);

it("delivers completion receipts after the download grant recovers publication", () =>
  withAgreement(async ({ db, workspace, agreement, document, owner }) => {
    expect(developmentMailboxEnabled(getServerEnv())).toBe(true);
    fixtureProfiles(owner, () => owner);
    const grant = generateSignerToken();
    await finishAll(db, workspace, agreement, grant);
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("PDF uploaded before publication");
    const bytes = await pdf.save();
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    const path = `${workspace}/${document}/signed-${agreement}.pdf`;
    try {
      expect((await bucket.upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
      const response = await download(endpoint("signed"), grantParams(grant));
      expect(response.status).toBe(200);
      expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(sha256(bytes));
      await withTimestampAuthority(async () => {
        for (const job of afterJobs.splice(0)) await job();
      });
      await expectCompletionMailbox(db, owner, agreement);
    } finally {
      expect((await bucket.remove([path, `${workspace}/${document}/certificate-${agreement}.pdf`])).error).toBeNull();
    }
  }), 60_000);

it("queues a progress email only for an invited signer who signs before the last signature", () =>
  withAgreement(async ({ db, workspace, member, agreement }) => {
    async function sign(index: number) {
      const signer = signers[index];
      return finishSigner(db, workspace, agreement, signer, await prepareSigner(db, workspace, agreement, signer));
    }
    expect(await sign(0)).toBe(false);
    expect(await updateReceipts(db, workspace, agreement)).toEqual([]);

    expect(await sign(1)).toBe(false);
    const progress = {
      kind: "signer_signed", event_kind: "signed", signed_by: "first",
      member_id: member, signer_id: null, copy_recipient_id: null,
    };
    expect(await updateReceipts(db, workspace, agreement)).toEqual([progress]);

    expect(await sign(2)).toBe(true);
    expect(await updateReceipts(db, workspace, agreement)).toEqual([progress]);

    await db.query("select public.finalize_agreement($1,$2,$3,1)", [workspace, agreement, sha("signed PDF fixture")]);
    const completed = { kind: "completion", event_kind: "completed", signed_by: null };
    const receipts = await updateReceipts(db, workspace, agreement);
    expect(receipts).toHaveLength(5);
    expect(receipts).toEqual(expect.arrayContaining([
      progress,
      { ...completed, member_id: member, signer_id: null, copy_recipient_id: null },
      { ...completed, member_id: null, signer_id: "first", copy_recipient_id: null },
      { ...completed, member_id: null, signer_id: "last", copy_recipient_id: null },
      { ...completed, member_id: null, signer_id: null, copy_recipient_id: "copy" },
    ]));
    const claim = await db.query<{ id: string; claim_token: string; kind: string }>(
      "select * from public.claim_agreement_email($1,$2,$3,false)", [workspace, member, agreement]);
    expect(claim.rows).toHaveLength(1);
    const receipt = claim.rows[0];
    expect(receipt.kind).toBe("signer_signed");
    const update = { subject: "Signer finished", text: "A signature was added.", html: "<p>A signature was added.</p>" };
    const prepared = await db.query("select public.prepare_agreement_update_email($1,$2,$3,$4,$5,null) as ready",
      [workspace, agreement, receipt.id, receipt.claim_token, JSON.stringify(update)]);
    expect(prepared.rows).toEqual([{ ready: true }]);
    const delivered = await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null) as delivered",
      [workspace, member, agreement, receipt.id, receipt.claim_token]);
    expect(delivered.rows).toEqual([{ delivered: true }]);
    expect((await db.query("select message, mailbox_message from public.email_outbox where id = $1", [receipt.id])).rows)
      .toEqual([{ message: null, mailbox_message: update }]);
    expect((await db.query(`select actor_method, email_kind, email_member_id, provider_message_id
      from public.agreement_events where email_receipt_id = $1`, [receipt.id])).rows).toEqual([
      { actor_method: "system", email_kind: "signer_signed", email_member_id: member, provider_message_id: null },
    ]);
  }));

it("commits concurrent finishes and resumes publication from an already stored sealed PDF", () =>
  withAgreement(async ({ db, workspace, member, agreement, document }) => {
    const first = await db.query("select public.initialize_workspace_timezone($1,$2,'Europe/Warsaw') as zone", [workspace, member]);
    expect(first.rows).toEqual([{ zone: "Europe/Warsaw" }]);
    const next = await db.query("select public.initialize_workspace_timezone($1,$2,'America/New_York') as zone", [workspace, member]);
    expect(next.rows).toEqual(first.rows);

    const [self, invited, final] = signers;
    const selfRevision = await prepareSigner(db, workspace, agreement, self);
    expect(await finishSigner(db, workspace, agreement, self, selfRevision)).toBe(false);
    const leftRevision = await prepareSigner(db, workspace, agreement, invited);
    const rightRevision = await prepareSigner(db, workspace, agreement, final);
    await expect(finishSigner(db, randomUUID(), agreement, final, rightRevision))
      .rejects.toMatchObject({ code: "PT404", message: "not_found" });
    await expect(finishSigner(db, workspace, agreement, final, rightRevision - 1))
      .rejects.toMatchObject({ code: "PT409", message: "stale_signing_draft" });

    const second = await connectDevDb();
    try {
      await second.query("set role service_role");
      const finishes = await Promise.all([
        finishSigner(db, workspace, agreement, invited, leftRevision),
        finishSigner(second, workspace, agreement, final, rightRevision),
      ]);
      expect(finishes.sort()).toEqual([false, true]);
    } finally {
      await second.end();
    }
    const pending = await readAgreementRow(workspace, agreement);
    expect(pending.status).toBe("waiting");
    expect(pending.completion_event_id).toBeTruthy();
    const committed = await db.query("select value from public.agreement_fields where workspace_id = $1 and agreement_id = $2 order by position",
      [workspace, agreement]);
    expect(committed.rows).toEqual(signers.map((s) => ({ value: s.name })));

    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("PDF uploaded before publication");
    const { env } = await makeSealTestIdentity();
    const { bytes, seal } = await sealAgreementPdf(pdf, {
      reference: pending.reference, signers: "Integration Signer", originalSha256: sha("frozen PDF fixture"),
      contact: "https://inwitness.app/how-signing-works",
    }, readSealMaterial(env.SEAL_CERTIFICATE, env.SEAL_PRIVATE_KEY), []);
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    const path = [workspace, document, "signed-" + agreement + ".pdf"].join("/");
    try {
      const upload = await bucket.upload(path, bytes, { contentType: "application/pdf" });
      expect(upload.error).toBeNull();
      // Scope the actual drain query to this fixture. Advance only this worker's
      // clock so the deployed cron never sees an artificially aged agreement.
      const fetchActual = globalThis.fetch;
      const scopeDrain = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/rest/v1/agreements" && url.searchParams.has("completion_started_at")) {
          url.searchParams.set("workspace_id", `eq.${workspace}`);
          url.searchParams.set("id", `eq.${agreement}`);
          return fetchActual(url, init);
        }
        return fetchActual(input, init);
      });
      const actualNow = Date.now;
      const ageForDrain = vi.spyOn(Date, "now").mockImplementation(() => actualNow() + 120_000);
      try {
        await drainDueAgreementCompletions(Date.now() + 15_000);
      } finally {
        ageForDrain.mockRestore();
        scopeDrain.mockRestore();
      }
      const completed = await readAgreementRow(workspace, agreement);
      expect(completed).toMatchObject({ status: "completed", signed_pdf_sha256: sha256(bytes), signed_pdf_byte_size: bytes.length });
      const repeated = await completeAgreement(pending);
      expect(repeated).toEqual(completed);
      expect(sha256(new Uint8Array(await (await signedPdfResponse(completed)).arrayBuffer()))).toBe(sha256(bytes));
      expect((await db.query(`select actor_method, host(ip) as ip, user_agent, seal_time_source, sealed_at from public.agreement_events
        where workspace_id = $1 and agreement_id = $2 and kind = 'completed'`,
      [workspace, agreement])).rows).toEqual([{
        actor_method: "system", ip: activity[0], user_agent: activity[1], seal_time_source: "clock", sealed_at: new Date(seal.at),
      }]);
    } finally {
      expect((await bucket.remove([path])).error).toBeNull();
    }
  }));

it("publishes the certificate once, matches the stored fingerprint and scopes all three download files", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("The agreement being signed");
  const original = await pdf.save();
  await withAgreement(async ({ db, workspace, document, agreement, owner, member, invitation }) => {
    const foreign: VerifiedMemberAuth = { ...owner, workspaceId: randomUUID(), memberId: randomUUID() };
    let session: SessionResult = owner;
    fixtureProfiles(owner, () => session);
    const grant = generateSignerToken();
    const prefix = `${workspace}/${document}`;
    const bucket = createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
    try {
      expect((await bucket.upload(`${prefix}/frozen.pdf`, original, {
        upsert: false, contentType: "application/pdf",
      })).error).toBeNull();
      await finishAll(db, workspace, agreement, grant);
      await withTimestampAuthority(async (tsa) => {
        const completed = await completeAgreement(await readAgreementRow(workspace, agreement), { fresh: true });
        expect(completed.certificate_required).toBe(true);
        expect(completed.certificate_sha256).toBeNull();
        expect((await db.query("select * from public.claim_agreement_email($1,$2,$3,false,true)", [workspace, member, agreement]))
          .rows.every(({ kind }) => kind !== "completion")).toBe(true);
        const [proof, retry] = await Promise.all([ensureCompletionCertificate(completed), ensureCompletionCertificate(completed)]);
        expect(proof.certificate_sha256).toBe(retry.certificate_sha256);
        expect(tsa.requests).toHaveLength(2);
        const certificate = await readProofObject(proof, "certificate");
        expect(sha256(certificate)).toBe(proof.certificate_sha256);
        const task = getDocument({ data: Uint8Array.from(certificate), useSystemFonts: false });
        try {
          const printed = await task.promise;
          const pages = await Promise.all(Array.from({ length: printed.numPages }, (_, index) => printed.getPage(index + 1)));
          const text = (await Promise.all(pages.map((page) => page.getTextContent())))
            .flatMap(({ items }) => items.flatMap((item) => "str" in item ? [item.str] : [])).join(" ");
          const final = await bucket.download(`${prefix}/signed-${agreement}.pdf`);
          expect(final.error).toBeNull();
          const signedHash = sha256(new Uint8Array(await final.data!.arrayBuffer()));
          expect(signedHash).toBe(proof.signed_pdf_sha256);
          expect(text).toContain(signedHash);
        } finally { await task.destroy(); }

        await deliverAgreementUpdates(proof);
        const mailed = await expectCompletionMailbox(db, owner, agreement);
        const copy = mailed.find(({ copy_recipient_id }) => copy_recipient_id === "copy")!;
        const { download_url } = copy.mailbox_message as { download_url: string };
        const copyGrant = new URL(download_url).pathname.split("/").at(-1)!;
        expect((await download(endpoint(), grantParams(copyGrant))).status).toBe(302);
        const stranger = generateSignerToken();
        const keys = ["signed", "certificate", "combined"] as const;
        for (const file of keys) {
          session = owner;
          const memberFile = await memberDownload(endpoint(file), memberParams(agreement));
          expect(memberFile.status).toBe(200);
          const memberHash = sha256(new Uint8Array(await memberFile.arrayBuffer()));
          for (const token of [grant, copyGrant]) {
            const received = await download(endpoint(file), grantParams(token));
            expect(received.status).toBe(200);
            expect(sha256(new Uint8Array(await received.arrayBuffer()))).toBe(memberHash);
          }
          for (const token of [stranger, invitation]) {
            expect((await download(endpoint(file), grantParams(token))).status).toBe(404);
          }
          session = foreign;
          const refused = await memberDownload(endpoint(file), memberParams(agreement));
          const missing = await memberDownload(endpoint(file), memberParams(randomUUID()));
          expect([refused.status, missing.status]).toEqual([404, 404]);
          expect(await refused.text()).toBe(await missing.text());
        }
        expect(tsa.requests).toHaveLength(3);
      });
    } finally {
      expect((await bucket.remove(["frozen.pdf", `signed-${agreement}.pdf`, `certificate-${agreement}.pdf`,
        `combined-${agreement}.pdf`].map((file) => `${prefix}/${file}`))).error).toBeNull();
    }
  }, false, { documentBytes: original });
}, 90_000);

it("queues a completed copy, records the acting member and admits one of many concurrent requests for the same address", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner }) => {
    fixtureProfiles(owner, () => owner);
    await finishAll(db, workspace, agreement);
    await db.query("select public.finalize_agreement($1,$2,$3,1024,null,null,true)",
      [workspace, agreement, sha("copy cap fixture")]);
    const form = new FormData();
    form.set("email", "Bookkeeper@Example.test");
    form.set("name", "Księgowa");
    expect(await sendCompletedCopyAction(workspace, agreement, form)).toMatchObject({ ok: true });
    const sql = await db.query(`select e.actor_member_id, e.kind, c.display_email, c.name, m.status
      from public.agreement_events e join public.agreement_copy_recipients c
       on c.workspace_id=e.workspace_id and c.agreement_id=e.agreement_id and c.id=e.requested_copy_recipient_id
      join public.email_outbox m on m.workspace_id=e.workspace_id and m.agreement_id=e.agreement_id and m.event_id=e.id
      where e.workspace_id=$1 and e.agreement_id=$2 and e.kind='copy_requested'`, [workspace, agreement]);
    expect(sql.rows).toEqual([{ actor_member_id: member, kind: "copy_requested", display_email: "Bookkeeper@Example.test",
      name: "Księgowa", status: "pending" }]);
    const projected = await readAgreementEvidence(await readAgreementRow(workspace, agreement));
    expect(projected.events.find(({ kind }) => kind === "copy_requested")).toMatchObject({
      requestedCopy: { name: "Księgowa", email: "Bookkeeper@Example.test" }, actor: { id: member },
    });
    const dbAdmin = createAdminSupabaseForTest();
    const results = await Promise.all(Array.from({ length: 20 }, () => dbAdmin.rpc("queue_completed_agreement_copy", {
      p_workspace_id: workspace, p_agreement_id: agreement, p_member_id: member,
      p_email: "same-address@example.test", p_name: null, p_ip: null, p_user_agent: null,
    })));
    expect(results.filter(({ data }) => data)).toHaveLength(1);
    expect(results.filter(({ error }) => error?.message === "completed_copy_already_requested")).toHaveLength(19);
    form.set("email", "bookkeeper@example.test");
    expect(await sendCompletedCopyAction(workspace, agreement, form)).toMatchObject({
      ok: false, error: "A completed copy was already requested for this address in the last 24 hours.",
    });
    const foreign = await dbAdmin.rpc("queue_completed_agreement_copy", {
      p_workspace_id: randomUUID(), p_agreement_id: agreement, p_member_id: member,
      p_email: "foreign@example.test", p_name: null, p_ip: null, p_user_agent: null,
    });
    expect(foreign.error?.code).toBe("PT404");
  }), 60_000);

function correction(workspace: string, member: string, agreement: string, version: number, email = "ada@example.test") {
  const token = generateSignerToken();
  return createAdminSupabaseForTest().rpc("correct_agreement_signer", {
    p_workspace_id: workspace, p_member_id: member, p_agreement_id: agreement, p_signer_id: "first",
    p_identity_version: version, p_name: `Ada Corrected ${version + 1}`,
    p_email: email.toLowerCase(), p_display_email: email,
    p_old_name: "Ada Example", p_old_email: "ada@example.test", p_new_member_id: null,
    p_token_hash: hashSignerToken(token), p_link_seed: null, p_ip: null, p_user_agent: null,
    p_message: { subject: "Fixture", text: "Fixture", html: "<p>Fixture</p>", signing_url: `http://localhost:3000/sign/${token}` },
  });
}

it("deduplicates corrected external addresses with Send and refuses new addresses at the daily limit", () =>
  withAgreement(async ({ db, workspace, agreement, member }) => {
    await db.query("reset role");
    const usage = () => db.query(`select count(*)::int as count from public.agreement_recipient_usage
      where workspace_id = $1 and utc_day = (clock_timestamp() at time zone 'UTC')::date`, [workspace]);
    const existing = (await usage()).rows[0].count;
    await db.query("insert into public.workspace_agreement_limits (workspace_id,daily_recipient_limit) values ($1,$2)",
      [workspace, existing + 1]);
    expect((await correction(workspace, member, agreement, 0, "fresh@example.test")).error).toBeNull();
    expect((await correction(workspace, member, agreement, 1, "Fresh@example.test")).error).toBeNull();
    expect((await correction(workspace, member, agreement, 2, "another@example.test")).error)
      .toMatchObject({ code: "PT429", message: "daily_recipient_limit" });
    expect((await usage()).rows).toEqual([{ count: existing + 1 }]);
    await db.query("update public.workspace_agreement_limits set daily_recipient_limit = 0 where workspace_id = $1", [workspace]);
    expect((await correction(workspace, member, agreement, 2, "fresh@example.test")).error)
      .toMatchObject({ code: "PT429", message: "daily_recipient_limit" });
  }));

it("[security migration] blocks a paused correction and counts only three name corrections over the signer's lifetime", () =>
  withAgreement(async ({ db, workspace, agreement, member }) => {
    await db.query("reset role");
    await db.query("select public.pause_workspace_sending($1, 'Integration fixture')", [workspace]);
    expect((await correction(workspace, member, agreement, 0)).error)
      .toMatchObject({ code: "PT429", message: "workspace_sending_paused" });
    await db.query("select public.unpause_workspace_sending($1)", [workspace]);
    // A previous ordered retry can advance identity_version without correcting the signer.
    await db.query(`update public.agreement_signers set identity_version = 1
      where workspace_id = $1 and agreement_id = $2 and id = 'first'`, [workspace, agreement]);
    for (const version of [1, 2, 3]) expect((await correction(workspace, member, agreement, version)).error).toBeNull();
    expect((await correction(workspace, member, agreement, 4)).error)
      .toMatchObject({ code: "PT429", message: "signer_correction_limit" });
    const { rows } = await db.query(`select count(*)::int as count from public.workspace_correction_usage
      where workspace_id = $1`, [workspace]);
    expect(rows).toEqual([{ count: 3 }]);
  }));

it("[security migration] enforces one shared daily correction under concurrent sends and after deletion", () =>
  withAgreement(async ({ db, workspace, agreement, member }) => {
    const second = await createSentAgreement(db, workspace, member);
    await db.query("reset role");
    await db.query("update public.workspaces set timezone = 'Europe/Warsaw' where id = $1", [workspace]);
    await db.query("insert into public.workspace_agreement_limits (workspace_id, daily_limit) values ($1,1)", [workspace]);
    await db.query(`insert into public.workspace_correction_usage (workspace_id, corrected_at, event_id)
      values ($1, date_trunc('day', clock_timestamp(), 'Europe/Warsaw') - interval '1 second', $2)`,
    [workspace, randomUUID()]);
    const ids = [agreement, second.id];
    const responses = await Promise.all(ids.map((id) => correction(workspace, member, id, 0)));
    const successes = responses.flatMap(({ error }, index) => error ? [] : [index]);
    expect(successes).toHaveLength(1);
    const winner = successes[0];
    const loser = 1 - winner;
    expect(responses[loser].error).toMatchObject({ code: "PT429", message: "daily_correction_limit" });
    await db.query("delete from public.agreements where workspace_id = $1 and id = $2", [workspace, ids[winner]]);
    expect((await correction(workspace, member, ids[loser], 0)).error)
      .toMatchObject({ code: "PT429", message: "daily_correction_limit" });
  }));

it("[security migration] blocks both the completed-copy action and the RPC during a sending pause", () =>
  withAgreement(async ({ db, workspace, agreement, member, owner }) => {
    fixtureProfiles(owner, () => owner);
    await finishAll(db, workspace, agreement);
    await db.query("select public.finalize_agreement($1,$2,$3,1024,null,null,true)",
      [workspace, agreement, sha("paused copy fixture")]);
    await db.query("reset role");
    await db.query("select public.pause_workspace_sending($1, 'Integration fixture')", [workspace]);
    const form = new FormData();
    form.set("email", "copy@example.test");
    expect(await sendCompletedCopyAction(workspace, agreement, form))
      .toMatchObject({ ok: false, error: "Sending is paused for your organization. Contact contact@inwitness.app." });
    const result = await createAdminSupabaseForTest().rpc("queue_completed_agreement_copy", {
      p_workspace_id: workspace, p_agreement_id: agreement, p_member_id: member,
      p_email: "copy@example.test", p_name: null, p_ip: null, p_user_agent: null,
    });
    expect(result.error).toMatchObject({ code: "PT429", message: "workspace_sending_paused" });
    const { rows } = await db.query(`select id from public.agreement_events
      where workspace_id = $1 and agreement_id = $2 and kind = 'copy_requested'`, [workspace, agreement]);
    expect(rows).toEqual([]);
  }));
