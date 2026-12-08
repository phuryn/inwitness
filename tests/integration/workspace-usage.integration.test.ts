import { createHash, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readCompanyDetailsAction, readUsageAction, saveCompanyDetailsAction } from "@/app/actions/organization";
import { setSessionVerifierForTesting, type VerifiedMemberAuth } from "@/lib/auth/session";
import { formatDateTime } from "@/i18n";
import { checkDb } from "@/lib/data/real/request";
import { renderUsageNoticeEmail } from "@/lib/email/templates";
import { connectDevDb } from "./db-client";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "sec-fetch-site": "same-origin" }) }));

let db: Client;
let active: VerifiedMemberAuth;
const workspaces: string[] = [];

beforeAll(async () => {
  db = await connectDevDb();
  setSessionVerifierForTesting({
    verifySession: async () => active,
    getMemberProfile: async () => { throw new Error("Profile unnecessary."); },
  });
});

afterAll(async () => {
  setSessionVerifierForTesting(null);
  if (!db) return;
  try {
    await db.query("delete from public.agreements where workspace_id = any($1::uuid[])", [workspaces]);
    await db.query("delete from public.workspaces where id = any($1::uuid[])", [workspaces]);
  } finally { await db.end(); }
});

async function fixture(workspaceTimezone = "UTC") {
  const clerkOrgId = "org_usage" + randomUUID().replaceAll("-", "");
  const clerkUserId = "user_usage" + randomUUID().replaceAll("-", "");
  const { rows: [{ id: workspaceId }] } = await db.query("select id from public.ensure_workspace($1)", [clerkOrgId]);
  workspaces.push(workspaceId);
  const { rows: [{ id: memberId }] } = await db.query("select id from public.ensure_workspace_member($1,$2)", [workspaceId, clerkUserId]);
  const { rows: [{ id: document }] } = await db.query(
    "insert into public.documents (workspace_id, uploaded_by, file_name, page_count, byte_size, sha256) values ($1,$2,'Usage.pdf',1,512,$3) returning id",
    [workspaceId, memberId, "a".repeat(64)],
  );
  await db.query("update public.workspaces set timezone = $2 where id = $1", [workspaceId, workspaceTimezone]);
  const actor = {
    kind: "active", orgRole: "org:admin", workspaceId, memberId, clerkOrgId, clerkUserId, workspaceTimezone,
  } satisfies VerifiedMemberAuth;
  return { ...actor, document };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function draft(actor: Fixture, sample = false) {
  const { rows: [{ id }] } = await db.query(
    "insert into public.agreements (workspace_id,sender_id,document_id,title,subject,message,is_sample) values ($1,$2,$3,'Usage fixture','','',$4) returning id",
    [actor.workspaceId, actor.memberId, actor.document, sample],
  );
  await db.query(`with signer as (
    insert into public.agreement_signers (workspace_id,agreement_id,id,member_id,position,color_slot)
    values ($1,$2,'self',$3,1,1) returning workspace_id, agreement_id, id
  ) insert into public.agreement_fields (workspace_id,agreement_id,id,signer_id,position,type,required,page,x,y,width,height)
    select workspace_id, agreement_id, 'signature', id, 1, 'signature', true, 1, 0, 0, 160, 40 from signer`,
  [actor.workspaceId, id, actor.memberId]);
  return id as string;
}

function send(actor: Fixture, id: string, client = db, invitation?: object, verifiedCopies?: string[]) {
  const hash = createHash("sha256").update(id).digest("hex");
  return client.query("select * from public.send_scheduled_agreement($1,$2,$3,0,$4,null,null,30,3)", [
    actor.workspaceId, actor.memberId, id, JSON.stringify([{
      signer_id: "self", token_hash: hash, message: invitation, verified_member_copy_emails: verifiedCopies,
    }]),
  ]);
}

it("shares the UTC recipient budget across sends, counts addresses once and retains usage on erasure", async () => {
  const actor = await fixture("Pacific/Auckland");
  await db.query("insert into public.workspace_agreement_limits (workspace_id, daily_recipient_limit) values ($1,1)", [actor.workspaceId]);
  const [first, second, refused] = [await draft(actor), await draft(actor), await draft(actor)];
  await db.query(`insert into public.agreement_copy_recipients (workspace_id,agreement_id,id,position,email)
    values ($1,$2,'test',1,'repeat@example.test'), ($1,$2,'colleague',2,'member@example.test'),
           ($1,$3,'test',1,'REPEAT@example.test'), ($1,$4,'test',1,'new@example.test')`,
  [actor.workspaceId, first, second, refused]);
  await send(actor, first, db, undefined, ["member@example.test"]);
  await db.query("delete from public.agreements where workspace_id = $1 and id = $2", [actor.workspaceId, first]);
  await send(actor, second);
  await expect(send(actor, refused)).rejects.toMatchObject({ code: "PT429", message: "daily_recipient_limit" });
  expect((await db.query("select status, sent_at from public.agreements where id = $1", [refused])).rows)
    .toEqual([{ status: "draft", sent_at: null }]);
  expect((await db.query(`select utc_day = (now() at time zone 'UTC')::date as current_utc_day
    from public.agreement_recipient_usage where workspace_id = $1`, [actor.workspaceId])).rows)
    .toEqual([{ current_utc_day: true }]);
});

function seedSends(actor: Fixture, count: number, when: string, sample = false) {
  return db.query(`insert into public.agreements (workspace_id,sender_id,document_id,title,subject,message,status,sent_at,is_sample)
    select $1,$2,$3,'Usage seed','','','waiting',$4,$5 from generate_series(1,$6)`,
  [actor.workspaceId, actor.memberId, actor.document, when, sample, count]);
}

async function usage(actor: Fixture, when?: string) {
  const { rows: [result] } = await db.query(`select daily_count::int, monthly_count::int, daily_limit, monthly_limit,
    daily_reset_at, monthly_reset_at, has_sent from public.read_workspace_agreement_usage($1, coalesce($2::timestamptz,now()))`,
  [actor.workspaceId, when]);
  return result;
}

function override(actor: Fixture, daily: number | null, monthly: number | null) {
  return db.query(`insert into public.workspace_agreement_limits (workspace_id,daily_limit,monthly_limit) values ($1,$2,$3)
    on conflict (workspace_id) do update set daily_limit = excluded.daily_limit, monthly_limit = excluded.monthly_limit`,
  [actor.workspaceId, daily, monthly]);
}

it("[security migration] sends an older self-bound draft by personal invitation when the address is unverified", async () => {
  const actor = await fixture();
  const id = await draft(actor);
  const address = "unverified@example.test";
  await db.query("select * from public.send_scheduled_agreement($1,$2,$3,0,$4,null,null,30,3)", [
    actor.workspaceId, actor.memberId, id, JSON.stringify([{
      signer_id: "self", token_hash: createHash("sha256").update(id).digest("hex"),
      outside_name: "Unverified Signer", outside_email: address, outside_display_email: address,
      message: { subject: "Fixture", text: "Fixture", html: "<p>Fixture</p>", signing_url: "http://localhost:3000/sign/fixture" },
    }]),
  ]);
  const signer = await db.query(`select member_id, name, email from public.agreement_signers
    where workspace_id = $1 and agreement_id = $2 and id = 'self'`, [actor.workspaceId, id]);
  expect(signer.rows).toEqual([{ member_id: null, name: "Unverified Signer", email: address }]);
  const delivery = await db.query(`select kind, signer_id from public.email_outbox
    where workspace_id = $1 and agreement_id = $2 and kind = 'signing_request'`, [actor.workspaceId, id]);
  expect(delivery.rows).toEqual([{ kind: "signing_request", signer_id: "self" }]);
});

it("counts real sends across local day and month boundaries and ignores drafts and samples", async () => {
  const actor = await fixture("Europe/Warsaw");
  await draft(actor);
  await seedSends(actor, 1, "2026-03-30T21:59:59Z");
  await seedSends(actor, 2, "2026-03-30T22:00:00Z");
  await seedSends(actor, 1, "2026-03-31T22:00:00Z");
  await seedSends(actor, 20, "2026-03-31T22:00:00Z", true);
  expect(await usage(actor, "2026-03-30T21:59:59Z")).toMatchObject({
    daily_count: 1, monthly_count: 1, daily_reset_at: new Date("2026-03-30T22:00:00Z"),
  });
  expect(await usage(actor, "2026-03-30T22:00:00Z")).toMatchObject({
    daily_count: 2, monthly_count: 3, daily_reset_at: new Date("2026-03-31T22:00:00Z"),
    monthly_reset_at: new Date("2026-03-31T22:00:00Z"),
  });
  expect(await usage(actor, "2026-04-01T22:00:00Z")).toMatchObject({
    daily_count: 0, monthly_count: 1, daily_reset_at: new Date("2026-04-02T22:00:00Z"),
    monthly_reset_at: new Date("2026-04-30T22:00:00Z"), has_sent: true,
  });
  expect(await usage(actor, "2026-03-31T22:00:00Z")).toMatchObject({ daily_count: 1, monthly_count: 1 });
});

it("honors a zero override without edits, evidence or receipts and still sends a sample invitation", async () => {
  const actor = await fixture();
  const defaults = await usage(actor);
  await override(actor, 0, null);
  expect(await usage(actor)).toMatchObject({ daily_limit: 0, monthly_limit: defaults.monthly_limit, has_sent: false });
  const real = await draft(actor);
  const sample = await draft(actor, true);
  await expect(send(actor, real)).rejects.toMatchObject({ code: "PT429", message: "daily_agreement_limit" });
  await override(actor, 10, 0);
  await expect(send(actor, real)).rejects.toMatchObject({ code: "PT429", message: "monthly_agreement_limit" });
  expect((await db.query("select status,revision,sent_at from public.agreements where id = $1", [real])).rows[0])
    .toMatchObject({ status: "draft", revision: 0, sent_at: null });
  expect((await db.query("select kind from public.agreement_events where agreement_id = $1", [real])).rowCount).toBe(0);
  expect((await db.query("select token_hash from public.agreement_signers where agreement_id = $1", [real])).rows[0].token_hash).toBeNull();
  await send(actor, sample, db, { subject: "Sample", html: "<p>Sample</p>", text: "Sample",
    signing_url: "https://example.test/agreements/" + sample + "/sign", recipient_email: "sample@example.test" });
  expect((await db.query("select kind, message from public.email_outbox where agreement_id = $1", [sample])).rows)
    .toMatchObject([{ kind: "signing_request", message: { recipient_email: "sample@example.test" } }]);
  expect(await usage(actor)).toMatchObject({ daily_count: 0, monthly_count: 0, has_sent: false });
});

it("serializes two sends that race for the last workspace slot", async () => {
  const actor = await fixture();
  await override(actor, 1, 2);
  const drafts = [await draft(actor), await draft(actor)];
  const other = await connectDevDb();
  try {
    const results = await Promise.allSettled([send(actor, drafts[0]), send(actor, drafts[1], other)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toMatchObject([
      { reason: { code: "PT429", message: "daily_agreement_limit" } },
    ]);
    expect(await usage(actor)).toMatchObject({ daily_count: 1, monthly_count: 1 });
    expect((await db.query("select status from public.agreements where id = any($1::uuid[]) order by status", [drafts])).rows)
      .toEqual([{ status: "draft" }, { status: "waiting" }]);
  } finally { await other.end(); }
});

it("refuses a completed sample copy while keeping the signer's completion receipt", async () => {
  await db.query("begin");
  try {
    const actor = await fixture();
    const sample = await draft(actor, true);
    await send(actor, sample);
    for (const kind of ["opened", "consented"]) {
      await db.query("select public.record_signer_activity($1,$2,'self',$3,null,null,$4,1)",
        [actor.workspaceId, sample, kind, actor.memberId]);
    }
    await db.query("select public.save_signing_draft($1,$2,'self',0,'{}','script',null,null,$3)",
      [actor.workspaceId, sample, actor.memberId]);
    await db.query("select public.finish_signing($1,$2,'self',1,$3,$4,null,null,$5)",
      [actor.workspaceId, sample, JSON.stringify({ signature: "Practice Signer" }), "b".repeat(64), actor.memberId]);
    await db.query("select public.finalize_agreement($1,$2,$3,512,null,null,true)",
      [actor.workspaceId, sample, "c".repeat(64)]);
    const receipts = () => db.query(
      "select signer_id, member_id, copy_recipient_id from public.email_outbox where agreement_id=$1 and kind='completion'",
      [sample],
    );
    expect((await receipts()).rows).toEqual([{ signer_id: null, member_id: actor.memberId, copy_recipient_id: null }]);
    await db.query("savepoint before_copy");
    try {
      const refused = await db.query(
        "select public.queue_completed_agreement_copy($1,$2,$3,null,'other@example.test',null,null)",
        [actor.workspaceId, sample, actor.memberId],
      ).then(({ rows }) => rows[0], (error: unknown) => error);
      expect(refused).toMatchObject({ code: "PT404", message: "not_found" });
    } finally { await db.query("rollback to before_copy"); }
    expect((await receipts()).rows).toEqual([{ signer_id: null, member_id: actor.memberId, copy_recipient_id: null }]);
    expect((await db.query("select id from public.agreement_events where agreement_id=$1 and kind='copy_requested'",
      [sample])).rowCount).toBe(0);
  } finally { await db.query("rollback"); }
});

it("refuses a fourth sample for a workspace until the next local midnight, even after erasure", async () => {
  const timezone = "Europe/Warsaw";
  const actor = await fixture(timezone);
  const samples = [await draft(actor, true), await draft(actor, true), await draft(actor, true), await draft(actor, true)];
  const firstSend = await send(actor, samples[0]);
  const sentAt = firstSend.rows[0].sent_at;
  const { rows: [{ reset_at }] } = await db.query(
    "select (($1::timestamptz at time zone $2)::date + 1)::timestamp at time zone $2 as reset_at",
    [sentAt, timezone],
  );
  await db.query("delete from public.agreements where id = $1 and workspace_id = $2", [samples[0], actor.workspaceId]);
  await send(actor, samples[1]);
  const other = await connectDevDb();
  try {
    const results = await Promise.allSettled([send(actor, samples[2]), send(actor, samples[3], other)]);
    const refusals = results.filter((result) => result.status === "rejected");
    expect(refusals).toMatchObject([{
      reason: { code: "PT429", message: "daily_sample_limit", detail: expect.any(String) },
    }]);
    const detail = JSON.parse(refusals[0].reason.detail);
    expect(detail.timezone).toBe(timezone);
    expect(new Date(detail.reset_at)).toEqual(reset_at);
    expect(() => checkDb({
      code: refusals[0].reason.code, message: refusals[0].reason.message, details: refusals[0].reason.detail,
    })).toThrow(`Your organization has sent 3 samples today. You can send another after ${formatDateTime(reset_at.toISOString(), timezone)}.`);
  } finally { await other.end(); }
  expect(await usage(actor)).toMatchObject({ daily_count: 0, monthly_count: 0, has_sent: false });
  expect((await db.query("select status, sent_at from public.agreements where id=any($1::uuid[]) order by status", [samples.slice(2)])).rows)
    .toEqual([{ status: "draft", sent_at: null }, { status: "waiting", sent_at: expect.any(Date) }]);
});

it("queues the 400 and 500 notices once, expands a claimed milestone once, and finishes each admin receipt", async () => {
  // Keep the SQL-only fixture invisible to the hosted email drain.
  await db.query("begin");
  try {
    const actor = await fixture();
    await override(actor, 1000, 550);
    const [{ now }] = (await db.query("select now() as now")).rows;
    await seedSends(actor, 399, now);
    const four = await draft(actor);
    const five = await draft(actor);
    await send(actor, four);
    await send(actor, await draft(actor));
    await seedSends(actor, 98, now);
    await send(actor, five);
    await send(actor, await draft(actor));
    const notices = await db.query(`select agreement_id, usage_count from public.email_outbox
      where workspace_id = $1 and kind = 'usage_notice' order by usage_count`, [actor.workspaceId]);
    expect(notices.rows).toEqual([{ agreement_id: four, usage_count: 400 }, { agreement_id: five, usage_count: 500 }]);

    const claimSql = "select * from public.claim_agreement_email($1,$2,$3,false,true,true,true,true)";
    const { rows: [{ id: admin2 }] } = await db.query("select id from public.ensure_workspace_member($1,$2)", [
      actor.workspaceId, "user_admin" + randomUUID().replaceAll("-", ""),
    ]);

    for (const [agreement, count] of [[four, 400], [five, 500]] as const) {
      const scope = [actor.workspaceId, actor.memberId, agreement];
      expect((await db.query("select * from public.claim_agreement_email($1,$2,$3,false,true,true,true)", scope)).rowCount).toBe(0);
      const { rows: [claim] } = await db.query(claimSql, scope);
      expect(claim.message.count).toBe(count);
      const recipients = [actor.memberId, admin2].map((member_id, index) => {
        const recipient = "admin" + index + "@example.test";
        const outgoing = renderUsageNoticeEmail({
          appBaseUrl: "https://example.test", organization: "Usage test", recipient,
          at: now.toISOString(), count, limit: claim.message.limit,
          resetAt: claim.message.reset_at, timezone: claim.message.timezone,
        });
        return { member_id, message: { subject: outgoing.subject, html: outgoing.html, text: outgoing.text, recipient_email: recipient } };
      });
      const expand = () => db.query("select public.expand_usage_notice($1,$2,$3,$4,$5) as expanded",
        [actor.workspaceId, agreement, claim.id, claim.claim_token, JSON.stringify(recipients)]);
      expect((await expand()).rows).toEqual([{ expanded: true }]);
      expect((await expand()).rows).toEqual([{ expanded: false }]);
      for (let i = 0; i < recipients.length; i += 1) {
        const { rows: [receipt] } = await db.query(claimSql, scope);
        expect(receipt.message.subject).toBe(count + " agreements sent this month");
        const delivered = await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null) as finished",
          [...scope, receipt.id, receipt.claim_token]);
        expect(delivered.rows).toEqual([{ finished: true }]);
      }
      expect((await db.query(claimSql, scope)).rowCount).toBe(0);
      expect((await db.query("select kind from public.agreement_events where agreement_id = $1", [agreement])).rows).toEqual([{ kind: "sent" }]);
      const delivered = await db.query("select member_id from public.email_outbox where agreement_id = $1 and mailbox_message is not null", [agreement]);
      expect(delivered.rows).toHaveLength(2);
      expect(delivered.rows).toEqual(expect.arrayContaining([{ member_id: actor.memberId }, { member_id: admin2 }]));
    }
  } finally { await db.query("rollback"); }
});

it("allows only an active-workspace admin to read usage and write or clear company details", async () => {
  const actor = await fixture();
  const foreign = await fixture();
  active = { ...actor, orgRole: "org:member" };
  expect((await readUsageAction(actor.workspaceId)).ok).toBe(false);
  expect((await saveCompanyDetailsAction(actor.workspaceId, { address: "Street", number: "12" })).ok).toBe(false);
  expect((await readCompanyDetailsAction(actor.workspaceId)).ok).toBe(false);
  active = foreign;
  expect((await saveCompanyDetailsAction(actor.workspaceId, { address: "Other", number: "" })).ok).toBe(false);
  active = actor;
  expect(await saveCompanyDetailsAction(actor.workspaceId, { address: "  Main Street\nWarsaw ", number: " A-1 " }))
    .toEqual({ ok: true, data: { address: "Main Street\nWarsaw", number: "A-1" } });
  expect(await readCompanyDetailsAction(actor.workspaceId)).toEqual({ ok: true, data: { address: "Main Street\nWarsaw", number: "A-1" } });
  expect((await readUsageAction(actor.workspaceId)).ok).toBe(true);
  expect(await saveCompanyDetailsAction(actor.workspaceId, { address: "", number: "" })).toMatchObject({ ok: true });
  expect((await db.query("select company_address, company_number from public.workspaces where id = $1", [actor.workspaceId])).rows)
    .toEqual([{ company_address: null, company_number: null }]);
});
