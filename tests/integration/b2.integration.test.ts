import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const workspace = randomUUID();
const otherWorkspace = randomUUID();
const member = randomUUID();
const otherMember = randomUUID();
const document = randomUUID();
const foreignDocument = randomUUID();
const name = (id: string) => id.replaceAll("-", "");
const path = `${workspace}/${document}/frozen.pdf`;
let db: Client;
let stored = false;
let agreement: string;

const recipient = "signer@example.test";
const message = {
  subject: "Sign the integration agreement",
  text: "Integration fixture",
  html: "<p>Integration fixture</p>",
  signing_url: "http://localhost:3000/sign/fixture-placeholder",
};
const draft = {
  document_id: document, title: "Integration draft", subject: message.subject, message: "",
  signers: [
    { id: "self", color_slot: 1, self: true },
    { id: "invitee", color_slot: 2, self: false, name: "Ada Example", email: recipient },
  ],
  copy_recipients: [{ id: "copy", email: "copy@example.test", name: "Copy Example" }],
  fields: [
    { id: "s1", signer_id: "self", type: "signature", required: true, page: 1, x: 10, y: 10, width: 100, height: 30 },
    { id: "s2", signer_id: "invitee", type: "signature", required: true, page: 1, x: 100, y: 100, width: 100, height: 30 },
  ],
};
const deliveries = [
  { signer_id: "self", token_hash: sha(randomUUID()), message: null },
  { signer_id: "invitee", token_hash: sha(randomUUID()), message },
];

function save(id: string | null, revision: number | null, value: typeof draft & { reference?: string } = draft,
  workspaceId = workspace, memberId = member) {
  return db.query(`select id, revision from public.save_agreement_draft($1,$2,$3,$4,$5,$6,$7)`,
    [workspaceId, memberId, id, revision, JSON.stringify(value), "192.0.2.1", "B2 integration"]);
}

function send(id: string, revision: number, mail: unknown, workspaceId = workspace, memberId = member) {
  return db.query(`select status, revision from public.send_agreement($1,$2,$3,$4,$5,$6,$7)`,
    [workspaceId, memberId, id, revision, JSON.stringify(mail), "192.0.2.2", "B2 integration"]);
}

function claim(id: string, client = db, workspaceId = workspace, memberId = member) {
  return client.query(`select * from public.claim_signing_email($1,$2,$3)`, [workspaceId, memberId, id]);
}

function finish(id: string, receipt: string, token: string, result: "mailbox" | "retry",
  workspaceId = workspace, memberId = member) {
  return db.query(`select public.finish_signing_email($1,$2,$3,$4,$5,$6,null,$7) as finished`,
    [workspaceId, memberId, id, receipt, token, result, result === "retry" ? "http_503" : null]);
}

describe("B2 development database", () => {
  beforeAll(async () => {
    db = await connectDevDb();
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = await pdf.save();
    for (const [ws, user, doc] of [[workspace, member, document], [otherWorkspace, otherMember, foreignDocument]]) {
      await db.query("insert into public.workspaces (id, clerk_org_id) values ($1,$2)", [ws, `org_${name(ws)}`]);
      await db.query("insert into public.workspace_members (id, workspace_id, clerk_user_id) values ($1,$2,$3)",
        [user, ws, `user_${name(user)}`]);
      await db.query(`insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
        values ($1,$2,$3,'integration.pdf',1,$4,$5)`, [doc, ws, user, bytes.length, sha(bytes)]);
    }
    const upload = await createAdminSupabaseForTest().storage.from("agreement-documents").upload(path, bytes, {
      contentType: "application/pdf",
    });
    expect(upload.error).toBeNull();
    stored = true;
  });

  afterAll(async () => {
    if (!db) return;
    try {
      if (stored) {
        const removed = await createAdminSupabaseForTest().storage.from("agreement-documents").remove([path]);
        expect(removed.error).toBeNull();
      }
    } finally {
      await db.query("reset role");
      await db.query("delete from public.workspaces where id = any($1::uuid[])", [[workspace, otherWorkspace]]);
      await db.end();
    }
  });

  it("serves a real document only through authorized storage access", async () => {
    const admin = createAdminSupabaseForTest();
    const signed = await admin.storage.from("agreement-documents").createSignedUrl(path, 60);
    expect(signed.error).toBeNull();
    const serviceRead = await fetch(signed.data!.signedUrl);
    expect(serviceRead.status).toBe(200);
    expect((await serviceRead.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const key = process.env.SUPABASE_PUBLISHABLE_KEY;
    expect(Boolean(key)).toBe(true);
    const denied = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/authenticated/agreement-documents/${path}`, {
      headers: { apikey: key! },
    });
    expect([400, 401, 403, 404]).toContain(denied.status);
    expect(await denied.json()).toHaveProperty("message");
    const direct = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/public/agreement-documents/${path}`);
    expect([400, 401, 403, 404]).toContain(direct.status);
  });

  it("saves a revision, refuses stale writes, and refuses a foreign document and agreement", async () => {
    await db.query("set role service_role");
    const created = await save(null, null);
    agreement = created.rows[0].id;
    expect(created.rows).toEqual([{ id: agreement, revision: 0 }]);
    expect((await save(agreement, 0)).rows[0].revision).toBe(1);
    await expect(save(agreement, 0)).rejects.toMatchObject({ code: "PT409", message: "stale_draft" });
    await expect(save(agreement, 1, draft, otherWorkspace, otherMember))
      .rejects.toMatchObject({ code: "PT404", message: "not_found" });
    await expect(save(agreement, 1, { ...draft, document_id: foreignDocument }))
      .rejects.toMatchObject({ code: "PT404", message: "not_found" });
  });

  it("backfills valid references and enforces uniqueness across workspaces", async () => {
    const { rows: [counts] } = await db.query(`select count(*)::int as total, count(distinct reference)::int as distinct_count,
      count(*) filter (where reference ~ '^AGR-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$')::int as valid
      from public.agreements`);
    expect(counts.total).toBeGreaterThan(0);
    expect(counts).toMatchObject({ distinct_count: counts.total, valid: counts.total });
    const { rows: [existing] } = await db.query("select reference from public.agreements where id = $1", [agreement]);
    await expect(save(null, null, { ...draft, document_id: foreignDocument, reference: existing.reference },
      otherWorkspace, otherMember)).rejects.toMatchObject({ code: "23505", message: expect.stringContaining("agreements_reference_idx") });
    const { rows: [other] } = await save(null, null, { ...draft, document_id: foreignDocument }, otherWorkspace, otherMember);
    const { rows: [otherReference] } = await db.query("select reference from public.agreements where id = $1", [other.id]);
    expect(otherReference.reference).not.toBe(existing.reference);
    await expect(db.query("update public.agreements set reference = $2 where id = $1",
      [agreement, otherReference.reference])).rejects.toMatchObject({ code: "23514", message: "agreement_reference_is_immutable" });
  });

  it("sets the hashes, records evidence and queues one email together, with rollback and repeat refusals", async () => {
    await expect(send(agreement, 0, deliveries)).rejects.toMatchObject({ code: "PT409", message: "stale_draft" });
    await expect(send(agreement, 1, deliveries, otherWorkspace, otherMember))
      .rejects.toMatchObject({ code: "PT404", message: "not_found" });
    await expect(send(agreement, 1, [deliveries[0], { ...deliveries[1], message: null }]))
      .rejects.toMatchObject({ code: "PT400", message: "missing_signing_email" });
    expect((await db.query("select status from public.agreements where id = $1", [agreement])).rows)
      .toEqual([{ status: "draft" }]);
    expect((await db.query("select token_hash from public.agreement_signers where agreement_id = $1", [agreement])).rows)
      .toEqual([{ token_hash: null }, { token_hash: null }]);
    expect((await db.query("select id from public.email_outbox where agreement_id = $1", [agreement])).rowCount).toBe(0);
    expect((await send(agreement, 1, deliveries)).rows).toEqual([{ status: "waiting", revision: 2 }]);
    await expect(send(agreement, 1, deliveries)).rejects.toMatchObject({ code: "PT409", message: "agreement_already_sent" });
    await expect(save(agreement, 2)).rejects.toMatchObject({ code: "PT409", message: "agreement_already_sent" });
    const audit = await db.query(`select kind, host(ip) as ip, user_agent from public.agreement_events
      where agreement_id = $1 order by at`, [agreement]);
    expect(audit.rows).toEqual([
      { kind: "created", ip: "192.0.2.1", user_agent: "B2 integration" },
      { kind: "sent", ip: "192.0.2.2", user_agent: "B2 integration" },
    ]);
    await expect(db.query("update public.agreement_events set user_agent = null where agreement_id = $1", [agreement]))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("leases once, retries on schedule, rejects stale marks and clears the pending email on delivery", async () => {
    await expect(claim(agreement, db, otherWorkspace, otherMember)).rejects.toMatchObject({ code: "PT404" });
    const second = await connectDevDb();
    try {
      await second.query("set role service_role");
      const competing = await Promise.all([claim(agreement), claim(agreement, second)]);
      const leased = competing.flatMap((result) => result.rows);
      expect(leased).toHaveLength(1);
      const first = leased[0];
      expect(first).toMatchObject({ attempts: 1, unanswered: false, recipient_email: recipient, message });
      await expect(finish(agreement, first.id, first.claim_token, "mailbox", otherWorkspace, otherMember))
        .rejects.toMatchObject({ code: "PT404" });
      expect((await finish(agreement, first.id, first.claim_token, "retry")).rows).toEqual([{ finished: true }]);
      expect((await claim(agreement)).rows).toEqual([]);
      await db.query("update public.email_outbox set next_at = now() where id = $1", [first.id]);
      const secondClaim = (await claim(agreement)).rows[0];
      expect(secondClaim).toMatchObject({ attempts: 2, unanswered: false });
      await db.query("select public.admit_external_email($1,$2,$3,$4,null)",
        [workspace, agreement, first.id, secondClaim.claim_token]);
      await db.query("update public.email_outbox set claimed_at = now() - interval '6 minutes' where id = $1", [first.id]);
      const recovered = (await claim(agreement)).rows[0];
      expect(recovered).toMatchObject({ attempts: 3, unanswered: true });
      expect((await finish(agreement, first.id, secondClaim.claim_token, "mailbox")).rows).toEqual([{ finished: false }]);
      await db.query("update public.email_outbox set claimed_at = now() - interval '6 minutes' where id = $1", [first.id]);
      const recoveredAgain = (await claim(agreement)).rows[0];
      expect(recoveredAgain).toMatchObject({ attempts: 4, unanswered: true });
      expect((await finish(agreement, first.id, recoveredAgain.claim_token, "mailbox")).rows).toEqual([{ finished: true }]);
      expect((await claim(agreement)).rows).toEqual([]);
      expect((await db.query(`select status, message, mailbox_message from public.email_outbox where id = $1`, [first.id])).rows)
        .toEqual([{ status: "sent", message: null, mailbox_message: message }]);
      expect((await db.query(`select signer_id, actor_method, email_kind, email_receipt_id, provider_message_id, ip, user_agent
        from public.agreement_events where agreement_id = $1 and kind = 'emailed'`, [agreement])).rows)
        .toEqual([{ signer_id: "invitee", actor_method: "system", email_kind: "signing_request",
          email_receipt_id: first.id, provider_message_id: null, ip: null, user_agent: null }]);
    } finally {
      await second.end();
    }
  });

  it("records the provider's message ID once when the provider accepts the invitation", async () => {
    await db.query("begin");
    try {
      const { rows: [created] } = await save(null, null);
      await send(created.id, created.revision, deliveries.map((item) => ({ ...item, token_hash: sha(randomUUID()) })));
      const { rows: [receipt] } = await claim(created.id);
      const handoff = () => db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'sent',$6,null) as finished",
        [workspace, member, created.id, receipt.id, receipt.claim_token, "provider-fixture-123"]);
      expect((await handoff()).rows).toEqual([{ finished: true }]);
      expect((await handoff()).rows).toEqual([{ finished: false }]);
      const evidence = await db.query(`select e.provider_message_id, e.at = m.sent_at as handed_over
        from public.agreement_events e join public.email_outbox m on e.email_receipt_id = m.id
        where e.workspace_id = $1 and e.agreement_id = $2`, [workspace, created.id]);
      expect(evidence.rows).toEqual([{ provider_message_id: "provider-fixture-123", handed_over: true }]);
    } finally {
      await db.query("rollback");
    }
  });

  it("deletes a workspace with rows in every B2 table", async () => {
    await db.query("delete from public.workspaces where id = $1", [workspace]);
    for (const table of ["documents", "agreements", "agreement_signers", "agreement_copy_recipients", "agreement_fields", "agreement_events", "email_outbox"]) {
      expect((await db.query(`select count(*)::int as count from public.${table} where workspace_id = $1`, [workspace])).rows)
        .toEqual([{ count: 0 }]);
    }
  });
});
