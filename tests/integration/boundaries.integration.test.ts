import { randomBytes, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/agreements/route";
import { GET as detail } from "@/app/api/agreements/[id]/route";
import { GET as signedPdf } from "@/app/api/agreements/[id]/signed-pdf/route";
import { GET as memberPdf } from "@/app/api/agreements/[id]/signing-pdf/route";
import { GET as document } from "@/app/api/documents/[id]/route";
import { POST as upload } from "@/app/api/documents/route";
import { POST as finalizeUpload } from "@/app/api/documents/finalize/route";
import { GET as signerPdf } from "@/app/sign/[token]/pdf/route";
import { GET as download } from "@/app/download/[token]/route";
import { createDraftAction, createSelfSampleAgreementAction, sendAgreementAction, updateDraftAction } from "@/app/actions/agreements";
import { initializeTimezoneAction, saveMemberSignatureStyleAction } from "@/app/actions/member";
import { openInvitationAction, openMemberSigningAction, updateInvitationAction, updateMemberSigningAction } from "@/app/actions/signing";
import agreementPage from "@/app/agreements/[id]/page";
import memberSigningPage from "@/app/agreements/[id]/sign/page";
import documentsPeoplePage from "@/app/agreements/new/page";
import fieldsPage from "@/app/agreements/new/fields/page";
import reviewPage from "@/app/agreements/new/review/page";
import invitationPage from "@/app/sign/[token]/page";
import { requireMemberPage } from "@/lib/auth/require-member";
import { setSessionVerifierForTesting, type SessionResult, type VerifiedMemberAuth } from "@/lib/auth/session";
import { hashSignerToken } from "@/lib/auth/signer-token";
import { DOCUMENT_BUCKET, sha256 } from "@/lib/data/real/documents";
import { readDevelopmentMailbox } from "@/lib/data/real/mailbox";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": "same-origin" }),
}));

function actor(): VerifiedMemberAuth {
  const workspaceId = randomUUID();
  const memberId = randomUUID();
  return {
    kind: "active", orgRole: "org:admin", workspaceId, memberId, workspaceTimezone: "UTC",
    clerkOrgId: "org_" + workspaceId.replaceAll("-", ""), clerkUserId: "user_" + memberId.replaceAll("-", ""),
  };
}

const owner = actor();
const outsider = actor();
const peer = { ...actor(), workspaceId: owner.workspaceId, clerkOrgId: owner.clerkOrgId, orgRole: "org:member" };
let session: SessionResult = owner;
const missing = randomUUID();
const doc = randomUUID();
const agreement = randomUUID();
const token = randomBytes(16).toString("base64url");
const invalidToken = randomBytes(16).toString("base64url");
const grant = randomBytes(16).toString("base64url");
const storagePath = `${owner.workspaceId}/${doc}`;
const title = "B4 private agreement";
const recipient = "b4-signer@example.test";
const draft = { title, documentId: doc };
let bytes: Uint8Array;
let db: Client;

function req(workspaceId = owner.workspaceId, body?: Uint8Array) {
  return new Request("http://localhost:3000", {
    method: body ? "POST" : "GET", body: body && new Uint8Array(body),
    headers: { "x-inwitness-workspace": workspaceId, "sec-fetch-site": "same-origin", "x-inwitness-filename": "B4.pdf" },
  });
}
const id = (value: string) => ({ params: Promise.resolve({ id: value }) });
const secret = (value: string) => ({ params: Promise.resolve({ token: value }) });

beforeAll(async () => {
  db = await connectDevDb();
  const pdf = await PDFDocument.create();
  pdf.addPage();
  bytes = await pdf.save();
  for (const member of [owner, outsider]) {
    await db.query("insert into public.workspaces (id, clerk_org_id) values ($1,$2)", [member.workspaceId, member.clerkOrgId]);
    await db.query("insert into public.workspace_members (id, workspace_id, clerk_user_id) values ($1,$2,$3)",
      [member.memberId, member.workspaceId, member.clerkUserId]);
  }
  await db.query("insert into public.workspace_members (id, workspace_id, clerk_user_id) values ($1,$2,$3)",
    [peer.memberId, peer.workspaceId, peer.clerkUserId]);
  await db.query(`insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
    values ($1,$2,$3,'B4.pdf',1,$4,$5)`, [doc, owner.workspaceId, owner.memberId, bytes.length, sha256(bytes)]);
  await db.query(`insert into public.agreements (id, workspace_id, sender_id, document_id, title, subject, message, status, sent_at)
    values ($1,$2,$3,$4,$5,$5,'','waiting',now())`, [agreement, owner.workspaceId, owner.memberId, doc, title]);
  await db.query(`insert into public.agreement_signers (id, workspace_id, agreement_id, member_id, position, color_slot)
    values ('self',$1,$2,$3,1,1)`, [owner.workspaceId, agreement, owner.memberId]);
  await db.query(`insert into public.agreement_signers (id, workspace_id, agreement_id, position, color_slot, name, email, token_hash)
    values ('guest',$1,$2,2,2,'B4 Signer',$3,$4)`, [owner.workspaceId, agreement, recipient, hashSignerToken(token)]);
  await db.query(`insert into public.agreement_fields
    (id,workspace_id,agreement_id,position,signer_id,type,required,page,x,y,width,height)
    values ('self-sig',$1,$2,1,'self','signature',true,1,70,100,196,44)`, [owner.workspaceId, agreement]);
  const stored = await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET)
    .upload(storagePath + "/frozen.pdf", bytes, { contentType: "application/pdf" });
  expect(stored.error).toBeNull();
  setSessionVerifierForTesting({
    verifySession: async () => session,
    getMemberProfile: async (auth) => ({
      member: { id: auth.memberId, orgId: auth.workspaceId, name: "B4 Sender", firstName: "B4", initials: "BS",
        email: auth.workspaceId === owner.workspaceId ? "sender@example.test" : recipient, emailVerified: true,
        savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true },
      organization: { id: auth.workspaceId, name: "Fixture", initials: "F", logoKind: "monogram", timezone: "UTC" },
    }),
  });
}, 60_000);

afterAll(async () => {
  setSessionVerifierForTesting(null);
  if (!db) return;
  try {
    const docs = await db.query<{ id: string; workspace_id: string }>(
      "select id, workspace_id from public.documents where workspace_id = any($1::uuid[])",
      [[owner.workspaceId, outsider.workspaceId]]);
    if (docs.rows.length) {
      const { error } = await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET).remove(
        docs.rows.flatMap((row) => [`${row.workspace_id}/${row.id}/frozen.pdf`, `${row.workspace_id}/${row.id}/signed-${agreement}.pdf`]));
      expect(error).toBeNull();
    }
  } finally {
    try { await db.query("delete from public.workspaces where id = any($1::uuid[])", [[owner.workspaceId, outsider.workspaceId]]); }
    finally { await db.end(); }
  }
});

it("GET /api/agreements isolates the collection even when a foreign recipient email matches", async () => {
  session = owner;
  const response = await list(req());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toMatchObject([{ id: agreement, title }]);
  session = outsider;
  expect(await (await list(req(outsider.workspaceId))).json()).toEqual([]);
  expect((await list(req())).status).toBe(404);
  expect(await (await list(req())).text()).toBe(await (await list(req(missing))).text());
  session = { kind: "unauthenticated" };
  expect((await list(req())).status).toBe(401);
});

it.each([
  { route: "GET /api/agreements/[id]", handler: detail },
  { route: "GET /api/documents/[id]", handler: document },
  { route: "GET /api/agreements/[id]/signing-pdf", handler: memberPdf },
])("$route matches foreign and missing and serves its owner", async ({ handler }) => {
  const resource = handler === document ? doc : agreement;
  session = owner;
  const allowed = await handler(req(), id(resource));
  expect(allowed.status).toBe(200);
  if (handler === detail) expect(await allowed.json()).toMatchObject({
    title, evidence: { reference: expect.stringMatching(/^AGR-/), files: { original: { sha256: sha256(bytes) } } },
  });
  else expect(sha256(new Uint8Array(await allowed.arrayBuffer()))).toBe(sha256(bytes));
  session = outsider;
  const foreign = await handler(req(outsider.workspaceId), id(resource));
  const absent = await handler(req(outsider.workspaceId), id(missing));
  expect([foreign.status, absent.status]).toEqual([404, 404]);
  expect(await foreign.text()).toBe(await absent.text());
});

it("keeps agreement evidence behind the sender or assigned signer check", async () => {
  for (const denied of [peer, outsider]) {
    session = denied;
    const existing = await detail(req(denied.workspaceId), id(agreement));
    const absent = await detail(req(denied.workspaceId), id(missing));
    expect([existing.status, absent.status]).toEqual([404, 404]);
    expect(await existing.text()).toBe(await absent.text());
    await expect(agreementPage(id(agreement))).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(agreementPage(id(missing))).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  }
});

it("POST /api/documents fixes the workspace before reading an upload", async () => {
  session = outsider;
  const denied = await upload(req(owner.workspaceId, bytes));
  expect(denied.status).toBe(404);
  expect(await denied.text()).toBe(await (await upload(req(missing, bytes))).text());
  const allowed = await upload(req(outsider.workspaceId, bytes));
  expect(allowed.status).toBe(201);
  expect(await allowed.json()).toMatchObject({ fileName: "B4.pdf" });
});

it("keeps an oversized document's redirect inside its workspace", async () => {
  const legacyDocumentId = randomUUID();
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.node.addContentStream(pdf.context.register(pdf.context.stream(new Uint8Array(20_100_000).fill(32))));
  const large = await pdf.save();
  expect(large.byteLength).toBeGreaterThan(20_000_000);
  expect(large.byteLength).toBeLessThan(25_000_000);
  await db.query(`insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
    values ($1,$2,$3,'Legacy contract.pdf',1,$4,$5)`,
  [legacyDocumentId, owner.workspaceId, owner.memberId, large.length, sha256(large)]);
  const stored = await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET)
    .upload(`${owner.workspaceId}/${legacyDocumentId}/frozen.pdf`, large, { contentType: "application/pdf" });
  expect(stored.error).toBeNull();

  session = outsider;
  const foreign = await document(req(outsider.workspaceId), id(legacyDocumentId));
  const absent = await document(req(outsider.workspaceId), id(missing));
  expect([foreign.status, absent.status]).toEqual([404, 404]);
  expect(await foreign.text()).toBe(await absent.text());
  expect(foreign.headers.has("location")).toBe(false);

  session = owner;
  const allowed = await document(req(), id(legacyDocumentId));
  expect(allowed.status).toBe(302);
  expect(new URL(allowed.headers.get("location")!).searchParams.get("download")).toBe("Legacy contract.pdf");
});

it("POST /api/documents/finalize refuses another workspace's issued upload like an absent one", async () => {
  const control = (workspaceId: string, value: object) => new Request("http://localhost:3000", {
    method: "POST",
    headers: {
      "x-inwitness-workspace": workspaceId, "sec-fetch-site": "same-origin",
      "x-inwitness-filename": "B4.pdf", "content-type": "application/json", "x-inwitness-posts-pdf": "1",
    },
    body: JSON.stringify(value),
  });
  session = owner;
  const issued = await upload(control(owner.workspaceId, { size: bytes.byteLength }));
  expect(issued.status).toBe(201);
  const { ticket } = await issued.json();
  expect(typeof ticket).toBe("string");
  session = outsider;
  const foreign = await finalizeUpload(control(outsider.workspaceId, { ticket }));
  const absent = await finalizeUpload(control(outsider.workspaceId, { ticket: "unissued" }));
  expect([foreign.status, absent.status]).toEqual([404, 404]);
  expect(await foreign.text()).toBe(await absent.text());
  expect((await finalizeUpload(control(owner.workspaceId, { ticket }))).status).toBe(404);
});

it("GET /sign/[token]/pdf serves only the document selected by the invitation", async () => {
  session = outsider;
  const allowed = await signerPdf(req(), secret(token));
  expect(allowed.status).toBe(200);
  expect(sha256(new Uint8Array(await allowed.arrayBuffer()))).toBe(sha256(bytes));
  expect((await signerPdf(req(), secret(invalidToken))).status).toBe(404);
  expect((await signerPdf(req(), secret(grant))).status).toBe(404);
});

it.each([
  { route: "/agreements/[id]", page: (value: string) => agreementPage(id(value)) },
  { route: "/agreements/[id]/sign", page: (value: string) => memberSigningPage(id(value)) },
  ...[
    { route: "/agreements/new", page: documentsPeoplePage },
    { route: "/agreements/new/fields", page: fieldsPage },
    { route: "/agreements/new/review", page: reviewPage },
  ].map(({ route, page }) => ({ route, page: (draft: string) => page({ searchParams: Promise.resolve({ draft }) }) })),
])("Page $route gives the same 404 for foreign and missing agreements", async ({ page }) => {
  session = outsider;
  for (const resource of [agreement, missing]) {
    await expect(page(resource)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  }
});

it("Page /sign/[token] accepts only a valid invitation independently of the member session", async () => {
  session = outsider;
  await expect(invitationPage(secret(token))).resolves.toBeTruthy();
  await expect(invitationPage(secret(invalidToken))).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
});

it("Page /agreements derives collection scope from the verified member", async () => {
  session = outsider;
  await expect(requireMemberPage("/agreements")).resolves.toMatchObject({
    state: "ready", auth: { workspaceId: outsider.workspaceId },
  });
  session = { kind: "unauthenticated" };
  await expect(requireMemberPage("/agreements")).rejects.toMatchObject({
    digest: expect.stringContaining("/sign-in?redirect_url=%2Fagreements"),
  });
});

it.each([
  { name: "createDraftAction", call: (workspace: string) => createDraftAction(workspace, draft) },
  { name: "updateDraftAction", call: (workspace: string) => updateDraftAction(workspace, agreement, { title }, 0) },
  { name: "sendAgreementAction", call: (workspace: string) => sendAgreementAction(workspace, agreement, 0) },
  { name: "createSelfSampleAgreementAction", call: createSelfSampleAgreementAction },
])("$name refuses a foreign workspace identically to an absent one", async ({ call }) => {
  session = outsider;
  const expected = { ok: false, error: "Not found." };
  expect(await call(owner.workspaceId)).toEqual(expected);
  expect(await call(missing)).toEqual(expected);
});

it("createDraftAction, updateDraftAction and sendAgreementAction reject foreign IDs in the active workspace", async () => {
  session = outsider;
  expect(await createDraftAction(outsider.workspaceId, draft)).toEqual({ ok: false, error: "Not found." });
  expect(await updateDraftAction(outsider.workspaceId, agreement, { title }, 0))
    .toEqual(await updateDraftAction(outsider.workspaceId, missing, { title }, 0));
  expect(await sendAgreementAction(outsider.workspaceId, agreement, 0))
    .toEqual(await sendAgreementAction(outsider.workspaceId, missing, 0));
});

it("Send refuses a legacy draft with a 501-page PDF", async () => {
  session = owner;
  const legacyDocumentId = randomUUID();
  const pdf = await PDFDocument.create();
  for (let page = 0; page < 501; page++) pdf.addPage();
  const legacy = await pdf.save();
  await db.query(`insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
    values ($1,$2,$3,'Legacy contract.pdf',501,$4,$5)`,
  [legacyDocumentId, owner.workspaceId, owner.memberId, legacy.length, sha256(legacy)]);
  const stored = await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET)
    .upload(`${owner.workspaceId}/${legacyDocumentId}/frozen.pdf`, legacy, { contentType: "application/pdf" });
  expect(stored.error).toBeNull();
  const created = await createDraftAction(owner.workspaceId, {
    title: "Legacy draft", documentId: legacyDocumentId, selfOnly: true,
    signers: [{
      id: "self", name: "B4 Sender", email: "sender@example.test", initials: "BS", colorSlot: 1, isOrgMember: true,
    }],
    fields: [{
      id: "self-sig", signerId: "self", type: "signature", required: true,
      rect: { page: 1, x: 70, y: 100, width: 196, height: 44 },
    }],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error);
  expect(await sendAgreementAction(owner.workspaceId, created.data.id, created.data.revision))
    .toEqual({ ok: false, error: "Choose a PDF with 500 pages or fewer." });
  expect((await db.query("select status from public.agreements where id=$1", [created.data.id])).rows)
    .toEqual([{ status: "draft" }]);
});

it("initializeTimezoneAction changes only the session workspace", async () => {
  session = outsider;
  expect(await initializeTimezoneAction(owner.workspaceId, "Europe/Warsaw")).toBeNull();
  expect(await initializeTimezoneAction(outsider.workspaceId, "Europe/Warsaw")).toBe("Europe/Warsaw");
  expect((await db.query("select timezone from public.workspaces where id=$1", [owner.workspaceId])).rows)
    .toEqual([{ timezone: "UTC" }]);
});

it("saveMemberSignatureStyleAction updates only the active member row", async () => {
  session = outsider;
  expect(await saveMemberSignatureStyleAction(owner.workspaceId, "serif")).toMatchObject({ ok: false });
  expect(await saveMemberSignatureStyleAction(outsider.workspaceId, "serif")).toMatchObject({
    ok: true, data: { id: outsider.memberId, savedSignatureStyle: "serif", savedSignaturePickedAt: expect.any(String) },
  });
  expect((await db.query("select saved_signature_style from public.workspace_members where id=$1", [owner.memberId])).rows)
    .toEqual([{ saved_signature_style: null }]);
  expect((await db.query("select saved_signature_style from public.workspace_members where id=$1", [outsider.memberId])).rows)
    .toEqual([{ saved_signature_style: "serif" }]);
});

it("openMemberSigningAction rejects foreign and absent signers before writing an opened event", async () => {
  session = outsider;
  const expected = { ok: true, data: { state: "not-found" } };
  expect(await openMemberSigningAction(agreement)).toEqual(expected);
  expect(await openMemberSigningAction(missing)).toEqual(expected);
  expect((await db.query("select id from public.agreement_events where agreement_id=$1", [agreement])).rowCount).toBe(0);
});

it("updateMemberSigningAction refuses consent for a foreign signer", async () => {
  session = outsider;
  expect(await updateMemberSigningAction(agreement, { kind: "consent" })).toEqual({ ok: false, error: "Not found." });
  expect(await updateMemberSigningAction(missing, { kind: "consent" })).toEqual({ ok: false, error: "Not found." });
});

it("openInvitationAction resolves only the invitation signer regardless of the Clerk workspace", async () => {
  session = outsider;
  const opened = await openInvitationAction(token);
  expect(opened).toMatchObject({ ok: true, data: { state: "active", session: { signer: { id: "guest" } } } });
  expect(await openInvitationAction(invalidToken)).toEqual({ ok: true, data: { state: "not-found" } });
});

it("updateInvitationAction refuses a field outside the invitation signer", async () => {
  session = outsider;
  expect(await updateInvitationAction(invalidToken, { kind: "consent" })).toEqual({ ok: false, error: "Not found." });
  expect((await updateInvitationAction(token, { kind: "consent" })).ok).toBe(true);
  const foreignField = await updateInvitationAction(token, { kind: "field", fieldId: "self-sig", value: "B4", revision: 0 });
  expect(foreignField.ok).toBe(false);
  expect((await db.query("select signer_id from public.agreement_events where agreement_id=$1 and kind='consented'",
    [agreement])).rows).toEqual([{ signer_id: "guest" }]);
});

const workspace = owner.workspaceId;
const foreignWorkspace = outsider.workspaceId;
const foreignMember = outsider.memberId;
const audit = [null, "B4 boundary integration"];
const emailMessage = JSON.stringify({ subject: "Fixture", text: "Fixture", html: "<p>Fixture</p>" });

it.each([
  {
    name: "ensure_workspace_member", sql: "select public.ensure_workspace_member($1,$2)",
    args: () => [missing, owner.clerkUserId], message: "workspace_not_found",
  },
  {
    name: "initialize_workspace_timezone", sql: "select public.initialize_workspace_timezone($1,$2,'Europe/Warsaw')",
    args: () => [workspace, foreignMember],
  },
  {
    name: "save_agreement_draft", sql: "select public.save_agreement_draft($1,$2,$3,0,$4,$5,$6)",
    args: () => [foreignWorkspace, foreignMember, agreement, JSON.stringify({ document_id: doc }), ...audit],
  },
  {
    name: "send_agreement", sql: "select public.send_agreement($1,$2,$3,0,'[]'::jsonb,$4,$5)",
    args: () => [foreignWorkspace, foreignMember, agreement, ...audit],
  },
  {
    name: "claim_signing_email", sql: "select * from public.claim_signing_email($1,$2,$3)",
    args: () => [foreignWorkspace, foreignMember, agreement],
  },
  {
    name: "claim_agreement_email", sql: "select * from public.claim_agreement_email($1,$2,$3,false)",
    args: () => [foreignWorkspace, foreignMember, agreement],
  },
  {
    name: "finish_signing_email", sql: "select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null)",
    args: () => [foreignWorkspace, foreignMember, agreement, missing, missing],
  },
  {
    name: "lock_waiting_signer", sql: "select * from public.lock_waiting_signer($1,$2,$3)",
    args: () => [foreignWorkspace, agreement, "guest"],
  },
  {
    name: "record_signer_activity", sql: "select public.record_signer_activity($1,$2,$3,'opened',$4,$5)",
    args: () => [foreignWorkspace, agreement, "guest", ...audit],
  },
  {
    name: "save_signing_draft", sql: "select public.save_signing_draft($1,$2,$3,0,'{}'::jsonb,'script')",
    args: () => [foreignWorkspace, agreement, "guest"],
  },
  {
    name: "finish_signing", sql: "select * from public.finish_signing($1,$2,$3,0,'{}'::jsonb,$4,$5,$6)",
    args: () => [foreignWorkspace, agreement, "guest", hashSignerToken(grant), ...audit],
  },
  {
    name: "finalize_agreement", sql: "select public.finalize_agreement($1,$2,$3,1)",
    args: () => [foreignWorkspace, agreement, sha256(new Uint8Array([0]))],
  },
])("SQL $name refuses the foreign scope", async ({ sql, args, message = "not_found" }) => {
  await expect(db.query(sql, args())).rejects.toMatchObject({ code: "PT404", message });
});

it("SQL ensure_workspace selects the verified organization key even for two existing workspaces", async () => {
  const { rows } = await db.query("select id,clerk_org_id from public.ensure_workspace($1)", [outsider.clerkOrgId]);
  expect(rows).toEqual([{ id: foreignWorkspace, clerk_org_id: outsider.clerkOrgId }]);
});

it("SQL save_member_signature_style writes only the selected workspace membership for a multi-workspace user", async () => {
  await db.query("begin");
  try {
    const sameUser = outsider.clerkUserId;
    await db.query("select public.ensure_workspace_member($1,$2)", [workspace, sameUser]);
    await db.query("select public.save_member_signature_style($1,$2,'print')", [workspace, sameUser]);
    const { rows } = await db.query(
      "select workspace_id, saved_signature_style from public.workspace_members where clerk_user_id=$1", [sameUser]);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      { workspace_id: workspace, saved_signature_style: "print" },
      { workspace_id: foreignWorkspace, saved_signature_style: "serif" },
    ]));
  } finally { await db.query("rollback"); }
});
it("SQL queue_signing_email confines an invitation receipt to the sent event workspace", async () => {
  await db.query("begin");
  try {
    const sent = await db.query(`insert into public.agreement_events(workspace_id,agreement_id,kind)
      values ($1,$2,'sent') returning actor_method, actor_member_id`, [workspace, agreement]);
    expect(sent.rows).toEqual([{ actor_method: "member", actor_member_id: owner.memberId }]);
    const { rows } = await db.query("select workspace_id, signer_id from public.email_outbox where agreement_id=$1", [agreement]);
    expect(rows).toEqual([{ workspace_id: workspace, signer_id: "guest" }]);
    await db.query("savepoint foreign_event");
    await expect(db.query("insert into public.agreement_events(workspace_id,agreement_id,kind) values ($1,$2,'sent')",
      [foreignWorkspace, agreement])).rejects.toMatchObject({ code: "P0002" });
    await db.query("rollback to savepoint foreign_event");
    // Providing the actor explicitly skips actor lookup and still reaches the workspace FK.
    await expect(db.query(`insert into public.agreement_events(workspace_id,agreement_id,kind,actor_method,actor_member_id)
      values ($1,$2,'sent','member',$3)`, [foreignWorkspace, agreement, outsider.memberId]))
      .rejects.toMatchObject({ code: "23503", constraint: "agreement_events_workspace_id_agreement_id_fkey" });
  } finally { await db.query("rollback"); }
});

async function queueProgress(workspaceId = workspace) {
  return db.query("insert into public.agreement_events(workspace_id,agreement_id,signer_id,kind) values ($1,$2,'guest','signed')",
    [workspaceId, agreement]);
}

it("SQL queue_agreement_update_email confines a progress receipt to the signer event workspace", async () => {
  await db.query("begin");
  try {
    await queueProgress();
    const { rows } = await db.query("select workspace_id, member_id from public.email_outbox where agreement_id=$1", [agreement]);
    expect(rows).toEqual([{ workspace_id: workspace, member_id: owner.memberId }]);
    await db.query("savepoint foreign_progress");
    // The signer snapshot runs before the foreign key and must find the identity in this workspace.
    await expect(queueProgress(foreignWorkspace)).rejects.toMatchObject({ code: "23502", column: "identity_version" });
    await db.query("rollback to savepoint foreign_progress");
    const after = await db.query("select workspace_id, member_id from public.email_outbox where agreement_id=$1", [agreement]);
    expect(after.rows).toEqual(rows);
  } finally { await db.query("rollback"); }
});

it("SQL prepare_agreement_update_email cannot prepare a foreign receipt even with its lease", async () => {
  await db.query("begin");
  try {
    await queueProgress();
    const claim = await db.query<{ id: string; claim_token: string }>(
      "select * from public.claim_agreement_email($1,$2,$3,false)", [workspace, owner.memberId, agreement]);
    const { id, claim_token } = claim.rows[0];
    const prepare = (scope: string) => db.query("select public.prepare_agreement_update_email($1,$2,$3,$4,$5,null) as prepared",
      [scope, agreement, id, claim_token, emailMessage]);
    expect((await prepare(foreignWorkspace)).rows).toEqual([{ prepared: false }]);
    expect((await prepare(workspace)).rows).toEqual([{ prepared: true }]);
  } finally { await db.query("rollback"); }
});

it("Page /dev/mailbox reads only delivered receipts for the verified sender", async () => {
  await db.query("insert into public.agreement_events(workspace_id,agreement_id,kind) values ($1,$2,'sent')", [workspace, agreement]);
  await db.query("update public.email_outbox set message=$2 where agreement_id=$1", [agreement, emailMessage]);
  const { rows } = await db.query<{ id: string; claim_token: string }>(
    "select * from public.claim_signing_email($1,$2,$3)", [workspace, owner.memberId, agreement]);
  const { id, claim_token } = rows[0];
  await db.query("select public.finish_signing_email($1,$2,$3,$4,$5,'mailbox',null,null)",
    [workspace, owner.memberId, agreement, id, claim_token]);
  expect((await readDevelopmentMailbox(owner)).delivered).toMatchObject([{ id, agreement_id: agreement }]);
  expect(await readDevelopmentMailbox(outsider)).toEqual({ delivered: [], signers: [], copies: [] });
  expect(await readDevelopmentMailbox({ ...outsider, workspaceId: workspace })).toEqual({ delivered: [], signers: [], copies: [] });
});

describe("Completed agreement route boundary", () => {
  beforeAll(async () => {
    const stored = await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET)
      .upload(`${storagePath}/signed-${agreement}.pdf`, bytes, { contentType: "application/pdf" });
    expect(stored.error).toBeNull();
    const { rows } = await db.query<{ id: string }>(`insert into public.agreement_events (workspace_id, agreement_id, signer_id, kind)
      values ($1,$2,'guest','signed') returning id`, [owner.workspaceId, agreement]);
    await db.query(`update public.agreements set status='completed', completed_at=now(), signed_pdf_sha256=$2,
      signed_pdf_byte_size=$3, finish_download_token_hash=$4, finish_download_expires_at=now()+interval '15 minutes',
      completion_event_id=$5, completion_started_at=now() where id=$1`,
      [agreement, sha256(bytes), bytes.length, hashSignerToken(grant), rows[0].id]);
  });

  it("GET /api/agreements/[id]/signed-pdf matches foreign and missing after completion", async () => {
    session = owner;
    const allowed = await signedPdf(req(), id(agreement));
    expect(allowed.status).toBe(200);
    expect(sha256(new Uint8Array(await allowed.arrayBuffer()))).toBe(sha256(bytes));
    session = outsider;
    const foreign = await signedPdf(req(), id(agreement));
    const absent = await signedPdf(req(), id(missing));
    expect([foreign.status, absent.status]).toEqual([404, 404]);
    expect(await foreign.text()).toBe(await absent.text());
  });

  it("retains the signed PDF only for an agreement completed before certificates", async () => {
    session = owner;
    for (const file of ["certificate", "combined", "original"]) {
      const request = new Request(`http://localhost:3000/?file=${file}`);
      expect((await signedPdf(request, id(agreement))).status).toBe(404);
      expect((await download(request, secret(grant))).status).toBe(404);
    }
    expect((await signedPdf(req(), id(agreement))).status).toBe(200);
  });

  it("GET /download/[token] accepts only a download grant and serves the canonical bytes across sessions", async () => {
    session = outsider;
    const allowed = await download(req(), secret(grant));
    expect(allowed.status).toBe(200);
    expect(sha256(new Uint8Array(await allowed.arrayBuffer()))).toBe(sha256(bytes));
    const invitation = await download(req(), secret(token));
    const absent = await download(req(), secret(invalidToken));
    expect([invitation.status, absent.status]).toEqual([404, 404]);
    expect(await invitation.text()).toBe(await absent.text());
  });
});
