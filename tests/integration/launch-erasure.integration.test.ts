import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import type { Client } from "pg";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { completionFileName } from "@/lib/data/completion-files";
import { abuseLinkSecret, reportSigningEmail, resolveReportLink } from "@/lib/data/real/abuse";
import { closeOrganization, deleteAgreement } from "@/lib/data/real/erasure";
import { workspaceExport } from "@/lib/data/real/workspace-export";
import { reportEmailLink } from "@/lib/email/abuse-links";
import { getServerEnv } from "@/lib/env";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

vi.mock("@/lib/development-preview", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/development-preview")>(),
  developmentMailboxEnabled: () => true,
}));

let db: Client;
let bucket: ReturnType<ReturnType<typeof createAdminSupabaseForTest>["storage"]["from"]>;
let pdf: Uint8Array;
let certificate: Uint8Array;
const workspaceIds: string[] = [];
const uploaded = new Set<string>();
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

async function makePdf(label: string) {
  const doc = await PDFDocument.create();
  doc.addPage().drawText(label);
  return doc.save();
}

beforeAll(async () => {
  db = await connectDevDb();
  bucket = createAdminSupabaseForTest().storage.from("agreement-documents");
  pdf = await makePdf("Signed test agreement");
  certificate = await makePdf("Test certificate");
});

afterAll(async () => {
  if (!db) return;
  try {
    if (uploaded.size) await bucket.remove([...uploaded]);
    await db.query("delete from public.agreements where workspace_id = any($1::uuid[])", [workspaceIds]);
    await db.query("delete from public.abuse_reports where workspace_id = any($1::uuid[])", [workspaceIds]);
    await db.query("delete from public.abuse_report_tombstones where workspace_id = any($1::uuid[])", [workspaceIds]);
    await db.query("delete from public.workspaces where id = any($1::uuid[])", [workspaceIds]);
    await db.query("delete from public.erasure_jobs where workspace_id = any($1::uuid[])", [workspaceIds]);
  } finally { await db.end(); }
});

async function workspace() {
  const clerkOrgId = "org_erasure" + randomUUID().replaceAll("-", "");
  const clerkUserId = "user_erasure" + randomUUID().replaceAll("-", "");
  const { rows: [{ id: workspaceId }] } = await db.query<{ id: string }>("select id from public.ensure_workspace($1)", [clerkOrgId]);
  workspaceIds.push(workspaceId);
  const { rows: [{ id: memberId }] } = await db.query<{ id: string }>(
    "select id from public.ensure_workspace_member($1,$2)", [workspaceId, clerkUserId],
  );
  return { kind: "active", clerkOrgId, clerkUserId, workspaceId, memberId, orgRole: "org:admin", workspaceTimezone: "UTC" } satisfies VerifiedMemberAuth;
}

async function member(actor: VerifiedMemberAuth, orgRole: "org:member" | "org:admin") {
  const clerkUserId = "user_erasure" + randomUUID().replaceAll("-", "");
  const { rows: [{ id: memberId }] } = await db.query<{ id: string }>(
    "select id from public.ensure_workspace_member($1,$2)", [actor.workspaceId, clerkUserId],
  );
  return { ...actor, clerkUserId, memberId, orgRole };
}

async function put(path: string, bytes = pdf) {
  const result = await bucket.upload(path, bytes, { contentType: "application/pdf" });
  expect(result.error).toBeNull();
  uploaded.add(path);
}

async function objects(prefix: string) {
  const { data, error } = await bucket.list(prefix);
  expect(error).toBeNull();
  return (data ?? []).map(({ name }) => name).sort();
}

async function draft(actor: VerifiedMemberAuth, title = "Fixture", withFile = true) {
  const { workspaceId, memberId } = actor;
  const { rows: [{ id: document }] } = await db.query<{ id: string }>(`insert into public.documents
    (workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
    values ($1,$2,'Fixture.pdf',1,$3,$4) returning id`, [workspaceId, memberId, pdf.length, hash(pdf)]);
  const { rows: [agreement] } = await db.query<{ id: string; reference: string }>(`insert into public.agreements
    (workspace_id,sender_id,document_id,title,subject,message) values ($1,$2,$3,$4,'','') returning id, reference`,
  [workspaceId, memberId, document, title]);
  const scope = [workspaceId, agreement.id];
  await db.query(`with signer as (
    insert into public.agreement_signers (workspace_id, agreement_id, id, name, email, position, color_slot)
      values ($1,$2,'one','Test Signer','recipient@example.test',1,1) returning workspace_id, agreement_id, id
    ) insert into public.agreement_fields
      (workspace_id, agreement_id, signer_id, id, position, type, required, page, x, y, width, height)
      select workspace_id, agreement_id, id, 'signature', 1, 'signature', true, 1, 0, 0, 160, 40 from signer`, scope);
  await db.query(`insert into public.agreement_copy_recipients (workspace_id,agreement_id,id,position,name,email)
    values ($1,$2,'copy',1,'Test Copy','copy@example.test')`, scope);
  const prefix = workspaceId + "/" + document;
  if (withFile) await put(prefix + "/frozen.pdf");
  return { ...agreement, document, prefix, title };
}

function send(actor: VerifiedMemberAuth, id: string) {
  const message = { signing_url: "https://example.test/sign/test", subject: "Fixture", html: "<p>Fixture</p>", text: "Fixture" };
  return db.query("select * from public.send_scheduled_agreement($1,$2,$3,0,$4,null,null,30,3)", [
    actor.workspaceId, actor.memberId, id, JSON.stringify([{ signer_id: "one", token_hash: hash(id), message }]),
  ]);
}

async function complete(actor: VerifiedMemberAuth, agreement: Awaited<ReturnType<typeof draft>>) {
  const scope = [actor.workspaceId, agreement.id];
  await send(actor, agreement.id);
  const { rows: [{ id: intent }] } = await db.query<{ id: string }>(`insert into public.agreement_events
    (workspace_id, agreement_id, kind, signer_id, actor_method, ip, user_agent)
    values ($1,$2,'signed','one','email_link','192.0.2.1','Fixture browser') returning id`, scope);
  await db.query(`update public.agreements set status = 'completed', completion_event_id = $3,
    completion_started_at = now(), completed_at = now(), finish_download_token_hash = $4, finish_download_expires_at = now() + interval '1 hour',
    signed_pdf_sha256 = $5, signed_pdf_byte_size = $6, certificate_required = true,
    certificate_sha256 = $7, certificate_byte_size = $8, combined_byte_size = $6 where workspace_id = $1 and id = $2`,
  [...scope, intent, hash("grant-" + agreement.id), hash(pdf), pdf.length, hash(certificate), certificate.length]);
  await put(agreement.prefix + "/signed-" + agreement.id + ".pdf");
  await put(agreement.prefix + "/certificate-" + agreement.id + ".pdf", certificate);
  await put(agreement.prefix + "/combined-" + agreement.id + ".pdf");
}

it("allows only the draft sender to erase it immediately and preserves another agreement", async () => {
  const owner = await workspace();
  const admin = await member(owner, "org:admin");
  const colleague = await member(owner, "org:member");
  const [target, other] = [await draft(owner), await draft(owner)];
  await expect(deleteAgreement(admin, target.id, true)).rejects.toMatchObject({ status: 404 });
  await expect(deleteAgreement(colleague, target.id, false)).rejects.toMatchObject({ status: 404 });
  vi.setSystemTime(new Date(Date.now() - 60_000));
  try {
    await expect(deleteAgreement(owner, target.id, false)).resolves.toBe(true);
  } finally { vi.useRealTimers(); }
  expect((await db.query("select id from public.agreements where id = any($1::uuid[])", [[target.id, other.id]])).rows)
    .toEqual([{ id: other.id }]);
  expect(await objects(target.prefix)).toEqual([]);
  expect(await objects(other.prefix)).toEqual(["frozen.pdf"]);
  await expect(db.query(`insert into public.documents (id,workspace_id,uploaded_by,file_name,page_count,byte_size,sha256)
    values ($1,$2,$3,'Replayed.pdf',1,$4,$5)`, [target.document, owner.workspaceId, owner.memberId, pdf.length, hash(pdf)]))
    .rejects.toMatchObject({ code: "PT410" });
});

it("keeps a shared file until its last concurrent erasure and removes retired versions", async () => {
  const owner = await workspace();
  const first = await draft(owner, "First draft");
  const second = await draft(owner, "Second draft");
  await db.query("update public.agreements set document_id = $1 where id = $2", [first.document, second.id]);
  await expect(Promise.all([deleteAgreement(owner, first.id, false), deleteAgreement(owner, second.id, false)]))
    .resolves.toEqual([true, true]);
  expect(await objects(first.prefix)).toEqual([]);
  expect(await objects(second.prefix)).toEqual([]);
  expect((await db.query("select id from public.documents where id = any($1::uuid[])", [[first.document, second.document]])).rows)
    .toEqual([]);
});

it("refuses waiting agreements and erases a confirmed completed agreement and its evidence without refunding Send", async () => {
  const owner = await workspace();
  const admin = await member(owner, "org:admin");
  const colleague = await member(owner, "org:member");
  const foreign = await workspace();
  const target = await draft(owner);
  const kept = await draft(owner, "Other agreement");
  await complete(owner, target);
  await send(owner, kept.id);
  await expect(deleteAgreement(owner, kept.id, true)).rejects.toThrow("Void");
  await expect(deleteAgreement(colleague, target.id, true)).rejects.toMatchObject({ status: 404 });
  await expect(deleteAgreement(foreign, target.id, true)).rejects.toMatchObject({ status: 404 });
  await expect(deleteAgreement(admin, target.id, false)).rejects.toThrow("Confirm");
  await db.query("insert into public.workspace_agreement_limits (workspace_id, daily_limit, monthly_limit) values ($1,2,2)", [owner.workspaceId]);
  await expect(deleteAgreement(admin, target.id, true)).resolves.toBe(true);
  for (const table of ["agreement_signers", "agreement_copy_recipients", "agreement_fields", "agreement_events", "email_outbox"]) {
    expect((await db.query(`select 1 from public.${table} where agreement_id = $1`, [target.id])).rowCount, table).toBe(0);
  }
  expect((await db.query("select 1 from public.documents where id = $1", [target.document])).rowCount).toBe(0);
  expect((await db.query("select 1 from public.agreements where id = $1", [target.id])).rowCount).toBe(0);
  expect(await objects(target.prefix)).toEqual([]);
  expect(await objects(kept.prefix)).toEqual(["frozen.pdf"]);
  const usage = await db.query("select daily_count, monthly_count from public.read_workspace_agreement_usage($1)", [owner.workspaceId]);
  expect(usage.rows).toEqual([{ daily_count: "2", monthly_count: "2" }]);
  await expect(send(owner, (await draft(owner)).id)).rejects.toMatchObject({ message: "monthly_agreement_limit" });
});

it("exports every completed pair in the active workspace and erases the workspace before calling the Clerk seam", async () => {
  const owner = await workspace();
  const colleague = await member(owner, "org:member");
  const foreign = await workspace();
  const [first, second, waiting, unrelated] = [
    await draft(owner, "First"), await draft(colleague, "Second"), await draft(owner, "Draft"), await draft(foreign, "Different workspace"),
  ];
  await complete(owner, first);
  await complete(colleague, second);
  await complete(foreign, unrelated);
  const stray = owner.workspaceId + "/library/" + randomUUID() + "/frozen.pdf";
  await put(stray);
  const removeOrganization = vi.fn(async () => {
    expect(await objects(owner.workspaceId)).toEqual([]);
    expect((await db.query("select 1 from public.workspaces where id = $1", [owner.workspaceId])).rowCount).toBe(0);
  });
  await expect(closeOrganization(owner, removeOrganization)).rejects.toThrow("final export");
  await expect(workspaceExport(colleague)).rejects.toMatchObject({ status: 403 });
  const result = await workspaceExport(owner);
  expect(result.headers.get("content-disposition")).toContain(".zip");
  const archive = unzipSync(new Uint8Array(await result.arrayBuffer()));
  const expected = Object.fromEntries([first, second].flatMap(({ reference, title }) => [
    [reference + "/" + completionFileName(title, reference, "signed"), pdf],
    [reference + "/" + completionFileName(title, reference, "certificate"), certificate],
  ]));
  expect(archive).toEqual(expected);
  await expect(closeOrganization(colleague, removeOrganization)).rejects.toMatchObject({ status: 403 });
  expect(removeOrganization).not.toHaveBeenCalled();
  await expect(closeOrganization(owner, removeOrganization)).resolves.toBe(true);
  expect(removeOrganization).toHaveBeenCalledExactlyOnceWith(owner.clerkOrgId);
  for (const table of ["workspace_members", "documents", "agreements", "agreement_events", "email_outbox", "workspace_final_exports"]) {
    expect((await db.query(`select 1 from public.${table} where workspace_id = $1`, [owner.workspaceId])).rowCount, table).toBe(0);
  }
  await expect(db.query("select public.ensure_workspace($1)", [owner.clerkOrgId])).rejects.toMatchObject({ code: "PT410" });
  expect(await objects(waiting.prefix)).toEqual([]);
  expect((await objects(unrelated.prefix)).length).toBe(4);
  expect((await db.query("select 1 from public.agreements where id = $1", [unrelated.id])).rowCount).toBe(1);
}, 60_000); // About 23 s alone against the hosted development database; 30 s was too tight beside other files.

it("keeps report links and queued operator alerts working after void and erasure", async () => {
  const owner = await workspace();
  const target = await draft(owner, "Report", false);
  await send(owner, target.id);
  const scope = [owner.workspaceId, target.id, owner.memberId];
  const env = getServerEnv();
  const link = reportEmailLink(env.APP_BASE_URL, target.id, abuseLinkSecret(env));
  const token = new URL(link).pathname.split("/").at(-1)!;
  await expect(reportSigningEmail(token + "bad", "phishing")).resolves.toBe(false);
  await db.query("select public.close_agreement($1,$2,'voided',null,$3,'Sender','Voided',null,null)", scope);
  await expect(resolveReportLink(token)).resolves.toBe(target.id);
  await expect(reportSigningEmail(token, "phishing")).resolves.toBe(true);
  await db.query("select public.erase_agreement($1,$3,$2,'org:admin',true)", scope);
  const { rows: [tombstone] } = await db.query("select * from public.abuse_report_tombstones where agreement_id = $1", [target.id]);
  expect(tombstone).toMatchObject({ agreement_id: target.id, workspace_id: owner.workspaceId, deleted_at: expect.any(Date) });
  await expect(resolveReportLink(token)).resolves.toBe(target.id);
  await expect(reportSigningEmail(token, "phishing")).resolves.toBe(true);
  await expect(reportSigningEmail(token, "other")).resolves.toBe(true);
  const reports = await db.query(`select id, workspace_id, agreement_id, reason, title, sender_id, sent_at
    from public.abuse_reports where agreement_id = $1 order by reason`, [target.id]);
  const report = { id: expect.any(String), workspace_id: owner.workspaceId, agreement_id: target.id };
  expect(reports.rows).toEqual([
    { ...report, reason: "other", title: null, sender_id: null, sent_at: null },
    { ...report, reason: "phishing", title: target.title, sender_id: owner.memberId, sent_at: expect.any(Date) },
  ]);
  expect(await db.query("update public.abuse_reports set reviewed_at = now() where id = $1", [reports.rows[1].id]))
    .toMatchObject({ rowCount: 1 });
  const alerts = await db.query(`select m.agreement_id, m.status, m.message, r.reason
    from public.email_outbox m join public.abuse_reports r on r.id = m.abuse_report_id
    where m.workspace_id = $1 and m.kind = 'abuse_report' order by r.reason`, [owner.workspaceId]);
  expect(alerts.rows).toMatchObject([
    { agreement_id: null, status: "pending", reason: "other", message: { agreement_id: target.id, reason: "other" } },
    { agreement_id: null, status: "pending", reason: "phishing", message: { agreement_id: target.id, reason: "phishing" } },
  ]);
  const { rows: [claimed] } = await db.query(
    "select * from public.claim_agreement_email($1,null,null,false,true,true,true,true)", [owner.workspaceId],
  );
  expect(claimed).toMatchObject({ kind: "abuse_report", message: { agreement_id: target.id, reason: expect.any(String) } });
  expect((await db.query("select public.finish_signing_email($1,null,null,$2,$3,'mailbox',null,null) as finished",
    [owner.workspaceId, claimed.id, claimed.claim_token])).rows).toEqual([{ finished: true }]);
});

it("keeps reports and operator receipts through workspace closure, then prunes them at 90 days", async () => {
  await db.query("begin");
  try {
    const owner = await workspace();
    const target = await draft(owner, "Report context", false);
    await db.query("update public.workspaces set created_by_clerk_user_id = $2 where id = $1", [owner.workspaceId, owner.clerkUserId]);
    await send(owner, target.id);
    await db.query("select public.record_abuse_report($1,'phishing','{}')", [target.id]);
    const reviewedAt = new Date();
    await db.query("update public.abuse_reports set reviewed_at = $2 where agreement_id = $1", [target.id, reviewedAt]);
    await db.query("select public.record_workspace_final_export($1,$2,public.workspace_export_fingerprint($1))",
      [owner.workspaceId, owner.memberId]);
    await db.query("select public.begin_workspace_erasure($1,$2,$3,'org:admin')",
      [owner.workspaceId, owner.memberId, owner.clerkOrgId]);
    expect((await db.query("select * from public.abuse_report_subjects where agreement_id = $1", [target.id])).rowCount).toBe(1);
    expect((await db.query("select public.record_abuse_report($1,'other','{}') as recorded", [target.id])).rows)
      .toEqual([{ recorded: true }]);
    const retained = await db.query(`select r.reason, r.title, r.sender_id, r.sent_at, r.reviewed_at, t.clerk_org_id,
      encode(t.creator_hash, 'hex') as creator_hash, t.deleted_at
      from public.abuse_reports r join public.abuse_report_tombstones t using (workspace_id, agreement_id)
      where r.agreement_id = $1 order by r.reason`, [target.id]);
    const context = {
      title: null, sender_id: null, sent_at: null, deleted_at: null,
      clerk_org_id: owner.clerkOrgId, creator_hash: hash(owner.clerkUserId),
    };
    expect(retained.rows).toEqual([
      { ...context, reason: "other", reviewed_at: null },
      { ...context, reason: "phishing", reviewed_at: reviewedAt },
    ]);
    expect((await db.query("select 1 from public.workspaces where id = $1", [owner.workspaceId])).rowCount).toBe(0);
    const guide = await readFile(new URL("../../docs/integrations.md", import.meta.url), "utf8");
    const queueQuery = /## Operator abuse queue[\s\S]*?```sql\s*--[^\r\n]*\r?\n(select[\s\S]*?);/u.exec(guide)?.[1];
    if (!queueQuery) throw new Error("Missing documented report query");
    const queue = await db.query(`select * from (${queueQuery}) as report_queue where workspace_id = $1`, [owner.workspaceId]);
    expect(queue.rows).toHaveLength(2);
    expect(queue.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: "phishing", reviewed_at: reviewedAt, clerk_org_id: owner.clerkOrgId }),
      expect.objectContaining({ reason: "other", reviewed_at: null, clerk_org_id: owner.clerkOrgId }),
    ]));
    const { rows: [receipt] } = await db.query(
      "select * from public.claim_agreement_email($1,null,null,false,true,true,true,true)", [owner.workspaceId]);
    expect(receipt).toMatchObject({ kind: "abuse_report", message: { agreement_id: target.id } });
    expect((await db.query("select public.finish_signing_email($1,null,null,$2,$3,'mailbox',null,null) as finished",
      [owner.workspaceId, receipt.id, receipt.claim_token])).rows).toEqual([{ finished: true }]);
    await db.query("update public.abuse_report_tombstones set closed_at = now() - interval '90 days' where agreement_id = $1", [target.id]);
    await db.query("select public.prune_closed_workspace_reports(clock_timestamp())");
    for (const table of ["abuse_reports", "abuse_report_tombstones", "abuse_report_subjects", "email_outbox"]) {
      expect((await db.query(`select 1 from public.${table} where workspace_id = $1`, [owner.workspaceId])).rowCount, table).toBe(0);
    }
  } finally { await db.query("rollback"); }
});

it("refuses closing an exported workspace while sending is paused", async () => {
  const owner = await workspace();
  await db.query("select public.record_workspace_final_export($1,$2,public.workspace_export_fingerprint($1))",
    [owner.workspaceId, owner.memberId]);
  await db.query("select public.pause_workspace_sending($1,'Under review')", [owner.workspaceId]);
  const removeOrganization = vi.fn();
  await expect(closeOrganization(owner, removeOrganization)).rejects.toThrow("cannot close while sending is paused");
  expect(removeOrganization).not.toHaveBeenCalled();
});

it("holds copy completion receipts during a pause and allows signer completion receipts", async () => {
  const owner = await workspace();
  const target = await draft(owner, "Completion", false);
  const scope = [owner.workspaceId, owner.memberId, target.id];
  await send(owner, target.id);
  await db.query("update public.agreements set certificate_required = false where id = $1", [target.id]);
  await db.query(`insert into public.agreement_events (workspace_id, agreement_id, kind)
    values ($1,$2,'completed')`, [owner.workspaceId, target.id]);
  await db.query("select public.pause_workspace_sending($1,'Under review')", [owner.workspaceId]);
  const claim = () => db.query("select * from public.claim_agreement_email($1,$2,$3,false,true,true,true,true)", scope);
  const delivered: (string | null)[] = [];
  for (;;) {
    const { rows: [receipt] } = await claim();
    if (!receipt) break;
    expect(receipt.kind).toBe("completion");
    delivered.push(receipt.copy_recipient_id);
    await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null)",
      [...scope, receipt.id, receipt.claim_token]);
  }
  expect(delivered).toHaveLength(2);
  expect(delivered).toEqual([null, null]);
  await db.query("select public.unpause_workspace_sending($1)", [owner.workspaceId]);
  expect((await claim()).rows).toMatchObject([{ kind: "completion", copy_recipient_id: "copy" }]);
});

it("starts the first manual reminder cooldown at the invitation handover", async () => {
  const owner = await workspace();
  const target = await draft(owner, "Reminder", false);
  const scope = [owner.workspaceId, owner.memberId, target.id];
  await send(owner, target.id);
  const inviteAt = (age: string) => db.query("update public.agreement_signers set invited_at = now() - $2::interval where agreement_id = $1",
    [target.id, age]);
  const remind = () => db.query("select public.queue_signer_reminder($1,$2,$3,'one',true) as queued", scope);
  await inviteAt("2 hours");
  expect((await remind()).rows).toEqual([{ queued: false }]);
  await inviteAt("25 hours");
  expect((await remind()).rows).toEqual([{ queued: true }]);
});

it("shares upload and conversion allowance and checks existing Storage bytes", async () => {
  const owner = await workspace();
  const id = randomUUID();
  const admit = (uploadId: string, slot = 0) => db.query("select public.admit_document_upload($1,$2,$3)",
    [owner.workspaceId, uploadId, slot]);
  await put(owner.workspaceId + "/" + randomUUID() + "/frozen.pdf");
  await db.query(`insert into public.workspace_agreement_limits
    (workspace_id, daily_upload_limit, word_conversion_limit, document_storage_limit_bytes) values ($1,1,2,$2)`,
  [owner.workspaceId, pdf.length]);
  await expect(admit(id)).rejects.toMatchObject({ code: "PT429", message: "document_storage_limit" });
  await db.query("update public.workspace_agreement_limits set document_storage_limit_bytes = null where workspace_id = $1",
    [owner.workspaceId]);
  await admit(id);
  await expect(admit(id, 3)).rejects.toMatchObject({ code: "PT429", message: "word_conversion_limit" });
  await admit(id, 2);
  await expect(admit(id, 1)).rejects.toMatchObject({ code: "PT429", message: "daily_upload_limit" });
  await expect(admit(randomUUID())).rejects.toMatchObject({ code: "PT429", message: "daily_upload_limit" });
});

it("holds capped handoffs until midnight UTC and exempts member mail", async () => {
  await db.query("begin");
  try {
    const owner = await workspace();
    const first = await draft(owner, "First", false);
    const second = await draft(owner, "Second", false);
    const third = await draft(owner, "Third", false);
    await db.query(`insert into public.workspace_agreement_limits
      (workspace_id,daily_messages_per_recipient_limit,daily_external_message_limit) values ($1,1,2)`, [owner.workspaceId]);
    for (const { id } of [first, second, third]) await send(owner, id);
    async function claim(id: string) {
      const { rows: [receipt] } = await db.query("select * from public.claim_signing_email($1,$2,$3)",
        [owner.workspaceId, owner.memberId, id]);
      return receipt;
    }
    async function handoff(id: string, receipt: { id: string; claim_token: string }, email: string | null) {
      const { rows: [result] } = await db.query("select public.admit_external_email($1,$2,$3,$4,$5) as result",
        [owner.workspaceId, id, receipt.id, receipt.claim_token, email === null ? null : hash(email)]);
      return result.result;
    }
    const address = "first@example.test";
    const one = await claim(first.id);
    const two = await claim(second.id);
    expect(await handoff(first.id, one, address)).toBe("allowed");
    expect(await handoff(first.id, one, address)).toBe("stale");
    expect(await handoff(second.id, two, address)).toBe("held");
    expect(await claim(second.id)).toBeUndefined();
    expect((await db.query(`select status, attempts, claim_token, next_at =
        (((clock_timestamp() at time zone 'UTC')::date + 1)::timestamp at time zone 'UTC') as at_reset
      from public.email_outbox where id = $1`, [two.id])).rows)
      .toEqual([{ status: "pending", attempts: 0, claim_token: null, at_reset: true }]);
    await db.query("update public.email_outbox set next_at = now() where id = $1", [two.id]);
    expect(await handoff(second.id, await claim(second.id), "second@example.test")).toBe("allowed");
    const three = await claim(third.id);
    expect(await handoff(third.id, three, "third@example.test")).toBe("held");
    await db.query("update public.email_outbox set next_at = now() where id = $1", [three.id]);
    expect(await handoff(third.id, await claim(third.id), null)).toBe("allowed");
  } finally { await db.query("rollback"); }
});

it("blocks manual and due reminders, extensions, retries and void notices during a pause", async () => {
  const owner = await workspace();
  const target = await draft(owner, "Paused", false);
  const scope = [owner.workspaceId, owner.memberId, target.id];
  await send(owner, target.id);
  await db.query(`update public.agreement_signers set invited_at = now() - interval '4 days' where agreement_id = $1`, [target.id]);
  await db.query("select public.pause_workspace_sending($1,'Under review')", [owner.workspaceId]);
  await expect(db.query("select public.queue_signer_reminder($1,$2,$3,'one',true)", scope))
    .rejects.toMatchObject({ code: "PT429", message: "workspace_sending_paused" });
  expect((await db.query("select public.queue_signer_reminder($1,$2,$3,'one',false) as queued", scope)).rows)
    .toEqual([{ queued: false }]);
  await expect(db.query("select public.update_agreement_schedule($1,$2,$3,31,1)", scope))
    .rejects.toMatchObject({ code: "PT429", message: "workspace_sending_paused" });
  await expect(db.query("select public.retry_ordered_invitation($1,$2,$3,'one',$4,0,'{}',null,null)", [...scope, randomUUID()]))
    .rejects.toMatchObject({ code: "PT429", message: "workspace_sending_paused" });
  expect((await db.query("select * from public.claim_signing_email($1,$2,$3)", scope)).rows).toEqual([]);
  await db.query("select public.close_agreement($1,$3,'voided',null,$2,'Sender','Custom reason',null,null)", scope);
  expect((await db.query("select kind from public.email_outbox where agreement_id = $1 and kind in ('signing_reminder','agreement_voided')",
    [target.id])).rows).toEqual([]);
});

it("pauses new sends with a reason, preserves already-sent work and restores the previous limit", async () => {
  const owner = await workspace();
  const sent = await draft(owner);
  const waitingToSend = await draft(owner);
  await send(owner, sent.id);
  await db.query("insert into public.workspace_agreement_limits (workspace_id, daily_limit) values ($1,6)", [owner.workspaceId]);
  await db.query("select public.pause_workspace_sending($1,$2)", [owner.workspaceId, "Suspected abuse"]);
  await db.query("select public.pause_workspace_sending($1,$2)", [owner.workspaceId, "Reviewed reports"]);
  await expect(send(owner, waitingToSend.id)).rejects.toMatchObject({ message: "workspace_sending_paused" });
  const { rows } = await db.query("select id, status from public.agreements where id = $1", [sent.id]);
  expect(rows).toEqual([{ id: sent.id, status: "waiting" }]);
  expect((await db.query("select daily_limit, pause_reason from public.workspace_agreement_limits where workspace_id = $1", [owner.workspaceId])).rows)
    .toEqual([{ daily_limit: 0, pause_reason: "Reviewed reports" }]);
  await db.query("select public.unpause_workspace_sending($1)", [owner.workspaceId]);
  expect((await db.query("select daily_limit, pause_reason from public.workspace_agreement_limits where workspace_id = $1", [owner.workspaceId])).rows)
    .toEqual([{ daily_limit: 6, pause_reason: null }]);
  await expect(send(owner, waitingToSend.id)).resolves.toMatchObject({ rowCount: 1 });
});

it("shares the completed-copy budget across agreements and respects a zero agreement allowance", async () => {
  const owner = await workspace();
  const first = await draft(owner, "First completed");
  const second = await draft(owner, "Second completed");
  await complete(owner, first);
  await complete(owner, second);
  await db.query("insert into public.workspace_agreement_limits (workspace_id, daily_completed_copy_limit) values ($1,1)", [owner.workspaceId]);
  const copy = (id: string, address: string) => db.query(
    "select public.queue_completed_agreement_copy($1,$2,$3,null,$4,null,null) as queued",
    [owner.workspaceId, id, owner.memberId, address],
  );
  expect((await copy(first.id, "same@example.test")).rows).toEqual([{ queued: true }]);
  expect((await copy(second.id, "second@example.test")).rows).toEqual([{ queued: false }]);
  await db.query(`update public.completed_copy_usage
    set utc_day = (requested_at at time zone 'UTC')::date - 1
    where workspace_id = $1`, [owner.workspaceId]);
  await expect(copy(first.id, "Same@example.test")).rejects.toMatchObject({ message: "completed_copy_already_requested" });
  for (const column of ["daily_limit", "monthly_limit"]) {
    await db.query(`update public.workspace_agreement_limits set ${column} = 0 where workspace_id = $1`, [owner.workspaceId]);
    await expect(copy(second.id, "second@example.test")).rejects.toMatchObject({ message: "workspace_sending_paused" });
    await db.query(`update public.workspace_agreement_limits set ${column} = null where workspace_id = $1`, [owner.workspaceId]);
  }
  expect((await copy(second.id, "second@example.test")).rows).toEqual([{ queued: true }]);
}, 60_000);
