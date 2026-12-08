import { randomUUID } from "node:crypto";
import { createClerkClient } from "@clerk/nextjs/server";
import type { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/agreements/route";
import { takeOverAgreementAction } from "@/app/actions/agreements";
import { requireSigner } from "@/lib/auth/guards";
import { setSessionVerifierForTesting, type MemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { generateSignerToken, hashSignerToken } from "@/lib/auth/signer-token";
import { listMemberAgreements, visibleAgreementRow } from "@/lib/data/real/agreements";
import { requireMemberDocument } from "@/lib/data/real/documents";
import { listLibraryDocuments } from "@/lib/data/real/library";
import { requireTemplate } from "@/lib/data/real/templates";
import type { Agreement } from "@/lib/data/types";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "sec-fetch-site": "same-origin" }) }));

let db: Client;
let admin: VerifiedMemberAuth;
let sender: VerifiedMemberAuth;
let peer: VerifiedMemberAuth;
let foreign: VerifiedMemberAuth;
let active: VerifiedMemberAuth;
const workspaces = new Set<string>();
const names = new Map<string, string>();
const sha256 = "a".repeat(64);

async function member(role: string, name: string, organization?: VerifiedMemberAuth, clerkUserId?: string, clerkOrgId?: string) {
  clerkOrgId ??= organization?.clerkOrgId ?? `org_${randomUUID().replaceAll("-", "")}`;
  clerkUserId ??= `user_${randomUUID().replaceAll("-", "")}`;
  const workspaceId = organization?.workspaceId ?? (await db.query("select id from public.ensure_workspace($1)", [clerkOrgId])).rows[0].id;
  workspaces.add(workspaceId);
  const { rows: [{ id: memberId }] } = await db.query("select id from public.ensure_workspace_member($1,$2)", [workspaceId, clerkUserId]);
  names.set(memberId, name);
  return { kind: "active", orgRole: role, workspaceId, memberId, clerkOrgId, clerkUserId, workspaceTimezone: "UTC" } satisfies VerifiedMemberAuth;
}

function profile(actor: VerifiedMemberAuth): MemberProfile {
  const name = names.get(actor.memberId)!;
  return {
    member: {
      id: actor.memberId, orgId: actor.workspaceId, name, firstName: name.split(" ")[0], initials: "TF",
      email: `${actor.memberId}@example.test`, emailVerified: true, savedSignatureStyle: null,
      savedSignaturePickedAt: null, addSelfAsSignerByDefault: false,
    },
    organization: { id: actor.workspaceId, name: "Team fixture", initials: "TF", logoKind: "monogram", timezone: "UTC" },
  };
}

beforeAll(async () => {
  db = await connectDevDb();
  admin = await member("org:admin", "Avery Admin");
  sender = await member("org:member", "Sam Sender", admin);
  peer = await member("org:member", "Pat Peer", admin);
  foreign = await member("org:admin", "Fran Foreign");
  active = admin;
  setSessionVerifierForTesting({ verifySession: async () => active, getMemberProfile: async (actor) => profile(actor) });
});

afterAll(async () => {
  setSessionVerifierForTesting(null);
  if (!db) return;
  try { await cleanWorkspaces([...workspaces]); }
  finally { await db.end(); }
});

async function cleanWorkspaces(ids: string[]) {
  await db.query("delete from public.agreements where workspace_id = any($1::uuid[])", [ids]);
  await db.query("delete from public.workspaces where id = any($1::uuid[])", [ids]);
}

async function agreement(owner: VerifiedMemberAuth, title: string, options: { sent?: string; folder?: string; draft?: boolean } = {}) {
  const { workspaceId, memberId } = owner;
  const id = randomUUID();
  const document = randomUUID();
  await db.query(`insert into public.documents (id,workspace_id,uploaded_by,file_name,page_count,byte_size,sha256)
    values ($1,$2,$3,'Team.pdf',1,512,$4)`, [document, workspaceId, memberId, sha256]);
  await db.query(`insert into public.agreements (id,workspace_id,sender_id,document_id,title,subject,message,status,sent_at,folder_id)
    values ($1,$2,$3,$4,$5,$5,'',$6,$7,$8)`, [id, workspaceId, memberId, document, title,
    options.draft ? "draft" : "waiting", options.draft ? null : options.sent ?? "2026-12-01T10:00:00Z", options.folder ?? null]);
  return { id, document };
}

function request(view = "everyone", workspace = active.workspaceId) {
  return new Request(`http://localhost:3000/api/agreements?view=${view}`, { headers: { "x-inwitness-workspace": workspace } });
}

const takeOverSql = "select public.take_over_agreement($1,$2,$3,$4,$5,$6,$7)";
function change(actor: VerifiedMemberAuth, id: string, previous: VerifiedMemberAuth) {
  return [actor.workspaceId, actor.memberId, id, actor.orgRole, previous.memberId, "192.0.2.18", "Team integration"];
}

it("Everyone visibility serves newest sent records with sender names only to active-workspace admins", async () => {
  const latest = await agreement(sender, "Everyone new", { sent: "2026-12-02T10:00:00Z" });
  const first = await agreement(admin, "Everyone older");
  const draft = await agreement(sender, "Private draft", { draft: true });
  const other = await agreement(foreign, "Foreign agreement");
  active = admin;
  const response = await list(request());
  expect(response.status).toBe(200);
  expect((await response.json() as Agreement[]).map((row) => [row.id, row.senderName])).toEqual([
    [latest.id, "Sam Sender"], [first.id, "Avery Admin"],
  ]);
  expect((await list(request("everyone", foreign.workspaceId))).status).toBe(404);
  await expect(visibleAgreementRow(latest.id, admin)).resolves.toMatchObject({ id: latest.id });
  await expect(visibleAgreementRow(latest.id, admin, "agreements:write")).rejects.toMatchObject({ status: 404 });
  await expect(visibleAgreementRow(draft.id, admin)).rejects.toMatchObject({ status: 404 });
  await expect(visibleAgreementRow(other.id, admin)).rejects.toMatchObject({ status: 404 });
  await expect(requireMemberDocument(latest.document, admin)).resolves.toMatchObject({ id: latest.document });
  await expect(requireMemberDocument(draft.document, admin)).rejects.toMatchObject({ status: 404 });
  active = peer;
  expect((await list(request())).status).toBe(403);
  expect(await (await list(request("all"))).json()).toEqual([]);
});

it("folder visibility shows filed agreements without broadening a member's access", async () => {
  const { rows: [{ id: folder }] } = await db.query("insert into public.folders (workspace_id,name) values ($1,'Team files') returning id", [admin.workspaceId]);
  const visible = await agreement(sender, "Assigned to peer", { folder });
  const hidden = await agreement(sender, "Peer cannot see", { folder });
  await agreement(sender, "Other member's draft", { folder, draft: true });
  await db.query(`insert into public.agreement_signers (id,workspace_id,agreement_id,member_id,position,color_slot)
    values ('peer',$1,$2,$3,1,1)`, [admin.workspaceId, visible.id, peer.memberId]);
  async function filed(actor: VerifiedMemberAuth) {
    return (await listMemberAgreements(actor, profile(actor), "library"))
      .filter((row) => row.folderId === folder).map((row) => row.id);
  }
  expect(await filed(admin)).toEqual(expect.arrayContaining([visible.id, hidden.id]));
  expect(await filed(admin)).toHaveLength(2);
  expect(await filed(peer)).toEqual([visible.id]);
  await expect(visibleAgreementRow(hidden.id, peer)).rejects.toMatchObject({ status: 404 });
});

it("checks the role, workspace, draft, closure, deadline and completion intent", async () => {
  const open = await agreement(sender, "Open");
  const draft = await agreement(sender, "Draft", { draft: true });
  const closed = await agreement(sender, "Closed");
  const due = await agreement(sender, "Due");
  const finishing = await agreement(sender, "Final signature committed");
  await db.query("update public.agreements set status = 'voided' where id = $1", [closed.id]);
  await db.query("update public.agreements set expires_at = clock_timestamp() - interval '1 minute' where id = $1", [due.id]);
  const { rows: [{ id: finalEvent }] } = await db.query(`insert into public.agreement_events (workspace_id, agreement_id, kind)
    values ($1,$2,'delivered') returning id`, [admin.workspaceId, finishing.id]);
  await db.query(`update public.agreements set completion_event_id = $2, completion_started_at = clock_timestamp(),
    finish_download_token_hash = $3 where id = $1`, [finishing.id, finalEvent, sha256]);
  active = peer;
  expect((await takeOverAgreementAction(peer.workspaceId, open.id, sender.memberId)).ok).toBe(false);
  await expect(db.query(takeOverSql, change(peer, open.id, sender))).rejects.toMatchObject({ code: "PT403" });
  await expect(db.query(takeOverSql, change(foreign, open.id, sender))).rejects.toMatchObject({ code: "PT404" });
  await expect(db.query(takeOverSql, change({ ...foreign, workspaceId: admin.workspaceId }, open.id, sender))).rejects.toMatchObject({ code: "PT404" });
  await expect(db.query(takeOverSql, change(admin, draft.id, sender))).rejects.toMatchObject({ code: "PT404" });
  for (const { id } of [closed, due, finishing]) {
    await expect(db.query(takeOverSql, change(admin, id, sender))).rejects.toMatchObject({ code: "PT409", message: "agreement_not_open" });
  }
  expect((await db.query("select id from public.agreement_events where agreement_id = any($1::uuid[]) and kind = 'sender_taken_over'",
    [[open.id, draft.id, closed.id, due.id, finishing.id]])).rowCount).toBe(0);
});

it("serializes takeovers, preserves participants and directs later signed and completed receipts to the new sender", async () => {
  const { id, document } = await agreement(sender, "Team handoff");
  const templateBase = randomUUID();
  await db.query(`insert into public.documents (id,workspace_id,uploaded_by,file_name,page_count,byte_size,sha256)
    select $1,workspace_id,uploaded_by,file_name,page_count,byte_size,sha256 from public.documents where id = $2`,
  [templateBase, document]);
  await db.query("update public.agreements set template_base_document_id = $2, source_template_id = $3 where id = $1",
    [id, templateBase, randomUUID()]);
  const rival = await member("org:admin", "Robin Admin", admin);
  const token = generateSignerToken();
  await db.query(`insert into public.agreement_signers (id,workspace_id,agreement_id,member_id,position,color_slot,name,email,token_hash)
    values ('previous',$1,$2,$3,1,1,null,null,null), ('outside',$1,$2,null,2,2,'Outside','guest@example.test',$4),
    ('early',$1,$2,null,3,3,'Earlier Signer','early@example.test',null)`,
  [admin.workspaceId, id, sender.memberId, hashSignerToken(token)]);
  await db.query(`update public.agreement_signers set signed_at = now(), adopted_style = 'script'
    where workspace_id = $1 and agreement_id = $2 and id = 'early'`, [admin.workspaceId, id]);
  const { rows: [{ id: earlyEvent }] } = await db.query(`insert into public.agreement_events (workspace_id,agreement_id,kind,signer_id)
    values ($1,$2,'signed','early') returning id`, [admin.workspaceId, id]);
  const { rows: [{ id: createdEvent }] } = await db.query(`insert into public.agreement_events (workspace_id,agreement_id,kind)
    values ($1,$2,'created') returning id`, [admin.workspaceId, id]);
  const providerId = randomUUID();
  await db.query(`insert into public.email_outbox (workspace_id,agreement_id,event_id,signer_id,kind,status,sent_at,provider_message_id)
    values ($1,$2,$3,'outside','signing_request','sent',now(),$4)`, [admin.workspaceId, id, createdEvent, providerId]);
  await db.query(`insert into public.agreement_copy_recipients (id,workspace_id,agreement_id,position,email)
    values ('copy',$1,$2,1,$3)`, [admin.workspaceId, id, profile(sender).member.email]);
  const contender = await connectDevDb();
  try {
    const { rows: [{ pid }] } = await contender.query("select pg_backend_pid() as pid");
    await db.query("begin");
    await db.query(takeOverSql, change(admin, id, sender));
    const second = contender.query(takeOverSql, change(rival, id, sender)).catch((error: unknown) => error);
    await expect.poll(async () => (await db.query("select cardinality(pg_blocking_pids($1)) as blockers", [pid])).rows[0].blockers).toBeGreaterThan(0);
    await db.query("commit");
    expect(await second).toMatchObject({ code: "PT409", message: "sender_changed" });
  } finally {
    await db.query("rollback");
    await contender.end();
  }
  expect(await visibleAgreementRow(id, admin, "agreements:write")).toMatchObject({
    sender_id: admin.memberId, document_id: document, template_base_document_id: templateBase,
  });
  await expect(visibleAgreementRow(id, sender, "agreements:write")).rejects.toMatchObject({ status: 404 });
  await expect(visibleAgreementRow(id, sender)).resolves.toMatchObject({ id });
  expect(await requireSigner(token)).toMatchObject({ agreementId: id, signerId: "outside" });
  const evidence = await createAdminSupabaseForTest().rpc("read_agreement_events", { p_workspace_id: admin.workspaceId, p_agreement_id: id });
  expect(evidence.error).toBeNull();
  expect(evidence.data?.member_keys).toMatchObject({ [admin.memberId]: admin.clerkUserId, [sender.memberId]: sender.clerkUserId });
  expect(evidence.data?.events.filter((event) => event.kind === "sender_taken_over")).toEqual([
    expect.objectContaining({ actor_member_id: admin.memberId, previous_sender_member_id: sender.memberId, ip: "192.0.2.18", user_agent: "Team integration" }),
  ]);
  expect((await db.query("select member_id from public.email_outbox where event_id = $1", [earlyEvent])).rows).toEqual([
    { member_id: admin.memberId },
  ]);
  await db.query("select public.record_postmark_bounce($1)", [providerId]);
  await db.query(`update public.agreement_signers set signed_at = now(), adopted_style = 'script'
    where workspace_id = $1 and agreement_id = $2 and id = 'outside'`, [admin.workspaceId, id]);
  await db.query(`insert into public.agreement_events (workspace_id,agreement_id,kind,signer_id)
    values ($1,$2,'signed','outside'), ($1,$2,'completed',null)`, [admin.workspaceId, id]);
  const { rows: receipts } = await db.query("select kind,member_id,signer_id,copy_recipient_id from public.email_outbox where agreement_id = $1", [id]);
  expect(receipts).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "signer_signed", member_id: admin.memberId }),
    expect.objectContaining({ kind: "invitation_bounced", member_id: admin.memberId }),
    expect.objectContaining({ kind: "completion", member_id: admin.memberId }),
    expect.objectContaining({ kind: "completion", signer_id: "previous" }),
    expect.objectContaining({ kind: "completion", copy_recipient_id: "copy" }),
  ]));
  expect(receipts.some((receipt) => receipt.member_id === sender.memberId)).toBe(false);
  await db.query("update public.agreements set status = 'voided' where id = $1", [id]);
  const copiedDocument = randomUUID();
  const { rows: [draft] } = await db.query(`select * from public.copy_agreement_draft(
    $1,$2,$3,$4,public.generate_agreement_reference(),null,null,$5)`, [admin.workspaceId, id, admin.memberId, copiedDocument, templateBase]);
  expect(draft).toMatchObject({ status: "draft", sender_id: admin.memberId, copied_from_id: id, document_id: copiedDocument });
  const { rows: uploaded } = await db.query("select id,uploaded_by,sha256 from public.documents where id = any($1::uuid[])",
    [[document, templateBase, copiedDocument]]);
  expect(uploaded).toEqual(expect.arrayContaining([
    { id: document, uploaded_by: sender.memberId, sha256 },
    { id: templateBase, uploaded_by: sender.memberId, sha256 },
    { id: copiedDocument, uploaded_by: admin.memberId, sha256 },
  ]));
});

it("retains a removed Clerk member's agreement, template and document and lets the admin continue", async () => {
  const key = process.env.CLERK_SECRET_KEY;
  if (!key?.startsWith("sk_test_")) throw new Error("This test requires the Clerk development instance.");
  const clerk = createClerkClient({ secretKey: key });
  const users: string[] = [];
  let orgId: string | undefined;
  let actualWorkspaceId: string | undefined;
  async function disposable(firstName: string) {
    const user = await clerk.users.createUser({
      firstName, lastName: "Team Fixture", emailAddress: [`inwitness-p5-${randomUUID()}+clerk_test@example.com`],
      password: `Pw-${randomUUID()}!-Q`,
    });
    users.push(user.id);
    return user;
  }
  try {
    const owner = await disposable("Admin");
    const colleague = await disposable("Former");
    // Clerk rejects names that look like phone numbers, including some UUIDs.
    const fixtureSuffix = randomUUID().replace(/[^a-f]/g, "");
    const org = await clerk.organizations.createOrganization({ name: `Inwitness Team Fixture ${fixtureSuffix}`, createdBy: owner.id });
    orgId = org.id;
    await clerk.organizations.createOrganizationMembership({ organizationId: orgId, userId: colleague.id, role: "org:member" });
    const actualAdmin = await member("org:admin", "Admin Team Fixture", undefined, owner.id, orgId);
    const workspaceId = actualWorkspaceId = actualAdmin.workspaceId;
    const former = await member("org:member", "Former Team Fixture", actualAdmin, colleague.id);
    const { id, document } = await agreement(former, "Removed member's work");
    const template = randomUUID();
    const libraryDocument = randomUUID();
    await db.query(`insert into public.templates (id,workspace_id,author_id,author_name,editor_name,name,language,file_name,page_count,byte_size,sha256,definition)
      values ($1,$2,$3,'Former Team Fixture','Former Team Fixture','Team terms','English','Terms.pdf',1,512,$4,'{}')`,
    [template, workspaceId, former.memberId, sha256]);
    await db.query(`insert into public.library_documents (id,workspace_id,version_id,name,original_name,extension,page_count,byte_size,sha256)
      values ($1,$2,$3,'Shared terms.pdf','Shared terms.pdf','pdf',1,512,$4)`, [libraryDocument, workspaceId, randomUUID(), sha256]);
    const token = generateSignerToken();
    await db.query(`insert into public.agreement_signers (id,workspace_id,agreement_id,position,color_slot,name,email,token_hash)
      values ('outside',$1,$2,1,1,'Outside','guest@example.test',$3)`, [workspaceId, id, hashSignerToken(token)]);

    await clerk.organizations.deleteOrganizationMembership({ organizationId: orgId, userId: colleague.id });
    const memberships = await clerk.users.getOrganizationMembershipList({ userId: colleague.id });
    expect(memberships.data.some((membership) => membership.organization.id === orgId)).toBe(false);
    expect((await db.query("select id from public.workspace_members where workspace_id = $1 and id = $2", [workspaceId, former.memberId])).rowCount).toBe(1);
    expect(await listLibraryDocuments(actualAdmin, null)).toEqual(expect.arrayContaining([expect.objectContaining({ id: libraryDocument })]));
    expect(await requireTemplate(actualAdmin, template, true)).toMatchObject({ author_id: former.memberId });
    expect(await listMemberAgreements(actualAdmin, profile(actualAdmin), "everyone")).toEqual([
      expect.objectContaining({ id, senderName: "Former Team Fixture", document: expect.objectContaining({ id: document, sha256 }) }),
    ]);
    await expect(requireSigner(token)).resolves.toMatchObject({ agreementId: id });
    active = actualAdmin;
    const takeover = await takeOverAgreementAction(actualAdmin.workspaceId, id, former.memberId);
    expect(takeover.ok, takeover.ok ? undefined : takeover.error).toBe(true);
    await expect(requireSigner(token)).resolves.toMatchObject({ agreementId: id });
    expect(await visibleAgreementRow(id, actualAdmin, "agreements:write")).toMatchObject({ sender_id: actualAdmin.memberId, document_id: document });
    await expect(requireMemberDocument(document, former)).rejects.toMatchObject({ status: 404 });
  } finally {
    try { if (actualWorkspaceId) await cleanWorkspaces([actualWorkspaceId]); }
    finally {
      if (orgId) await clerk.organizations.deleteOrganization(orgId);
      for (const user of users) await clerk.users.deleteUser(user);
    }
  }
});
