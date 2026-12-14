import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET as templateFile } from "@/app/templates/[id]/file/route";
import { en } from "@/i18n/en";
import * as memberSession from "@/lib/auth/session";
import { setSessionVerifierForTesting, type MemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import {
  copyMemberAgreement, readAgreement, sendMemberDraft, startTemplateDraft, updateMemberDraft, voidMemberAgreement,
} from "@/lib/data/real/agreements";
import { generateAgreementReference } from "@/lib/data/real/agreement-reference";
import { readFinalObject } from "@/lib/data/real/completion";
import { copyFrozenDocument, DOCUMENT_BUCKET, saveUploadedDocument, sha256, stagedPath } from "@/lib/data/real/documents";
import { editFolder } from "@/lib/data/real/library";
import { consentToSigning, finishSigning, markSigningOpened, requireMemberSigner, saveSigning } from "@/lib/data/real/signing";
import {
  createTemplate, deleteTemplate, editTemplate, fromAgreementDocument, listTemplates, requireOwnedDocument, requireTemplate,
} from "@/lib/data/real/templates";
import type { TemplateSettings } from "@/lib/domain/templates";
import { MCP_RENDER_LIMIT, RENDER_LIFETIME_SECONDS } from "@/lib/mcp/document-render";
import { tools } from "@/lib/mcp/tools";
import { makeSealTestIdentity, startSealTestTsa } from "../fixtures/seal-test-ca.mjs";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

const { afterJobs } = vi.hoisted(() => ({ afterJobs: [] as Array<() => unknown> }));
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (job: () => unknown) => afterJobs.push(job),
}));
beforeEach(() => { afterJobs.length = 0; });

let db: Client;
let owner: VerifiedMemberAuth;
let colleague: VerifiedMemberAuth;
let admin: VerifiedMemberAuth;
let foreign: VerifiedMemberAuth;
let active: VerifiedMemberAuth;
const workspaces: string[] = [];
const objectPaths = new Set<string>();
const headers = new Headers();
const renderBudgetKey = (workspace: string) => sha256(Buffer.from(workspace));

function profile(auth: VerifiedMemberAuth): MemberProfile {
  return {
    member: {
      id: auth.memberId, orgId: auth.workspaceId, name: "Template Sender", firstName: "Template", initials: "TS",
      email: "sender@example.test", emailVerified: true, savedSignatureStyle: null,
      savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
    },
    organization: { id: auth.workspaceId, name: "Template fixture", initials: "TF", logoKind: "monogram", timezone: "UTC" },
  };
}

async function member(workspace?: VerifiedMemberAuth, role = "org:member") {
  const clerkOrgId = workspace?.clerkOrgId ?? `org_${randomUUID().replaceAll("-", "")}`;
  const clerkUserId = `user_${randomUUID().replaceAll("-", "")}`;
  const workspaceId = workspace?.workspaceId ?? (await db.query("select id from public.ensure_workspace($1)", [clerkOrgId])).rows[0].id;
  if (!workspace) workspaces.push(workspaceId);
  const { rows: [{ id: memberId }] } = await db.query("select id from public.ensure_workspace_member($1,$2)", [workspaceId, clerkUserId]);
  return { kind: "active", clerkOrgId, clerkUserId, memberId, workspaceId, orgRole: role, workspaceTimezone: "UTC" } satisfies VerifiedMemberAuth;
}

beforeAll(async () => {
  db = await connectDevDb();
  owner = await member();
  colleague = await member(owner);
  admin = await member(owner, "org:admin");
  foreign = await member();
  active = owner;
  setSessionVerifierForTesting({ verifySession: async () => active, getMemberProfile: async (auth) => profile(auth) });
});

afterAll(async () => {
  setSessionVerifierForTesting(null);
  if (!db) return;
  try {
    const { rows } = await db.query<{ workspace_id: string; id: string }>(
      "select workspace_id, id from public.documents where workspace_id = any($1::uuid[])", [workspaces],
    );
    for (const { workspace_id, id } of rows) trackPdf(`${workspace_id}/${id}`);
    if (objectPaths.size) {
      expect((await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET).remove([...objectPaths])).error).toBeNull();
    }
    await db.query("delete from public.workspaces where id = any($1::uuid[])", [workspaces]);
    await db.query("delete from public.mcp_budgets where scope = 'render' and bucket_key = any($1::text[])",
      [[...workspaces, ...workspaces.map(renderBudgetKey)]]);
  } finally { await db.end(); }
});

function trackPdf(prefix: string) {
  objectPaths.add(`${prefix}/frozen.pdf`);
  objectPaths.add(`${prefix}/original.pdf`);
}

async function fixture({ auth = owner, signInOrder = false,
  valueRect = { page: 1, x: 30, y: 160, width: 180, height: 28 },
} = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 300]);
  const upload = await saveUploadedDocument(auth, "Template source.pdf", new Uint8Array(await pdf.save()));
  const file = fromAgreementDocument(await requireOwnedDocument(auth, upload.id));
  const folderId = await editFolder(auth, "create", null, null, "Clients");
  const saveFolderId = await editFolder(auth, "create", null, folderId, "To sign");
  const settings: TemplateSettings = {
    name: "Reusable service contract", language: "Polish", folderId, saveFolderId,
    definition: {
      signInOrder,
      roles: [{ id: "signer", label: "Contractor", kind: "signer",
        defaultPerson: { name: "Template Sender", email: "sender@example.test" } }],
      fields: [{ id: "signature", signerId: "signer", type: "signature", required: true,
        rect: { page: 1, x: 30, y: 30, width: 130, height: 28 } }],
      values: [{ id: "rate", label: "Rate", rect: valueRect }],
    },
  };
  const id = await createTemplate(auth, profile(auth).member.name, file, settings);
  trackPdf(`${auth.workspaceId}/library/${id}`);
  return { id, settings, file };
}

function fileRoute(id: string) {
  return templateFile(new Request(`http://localhost:3000/templates/${id}/file`), { params: Promise.resolve({ id }) });
}

it("refuses Send when a persisted signer field overlaps a sender value", async () => {
  const { id, settings } = await fixture();
  const draft = await startTemplateDraft(owner, profile(owner), id, {
    revision: 0, people: {}, values: { rate: "EUR 500" },
  }, headers);
  const changed = await updateMemberDraft(owner, profile(owner), draft.id, draft.revision!, {
    fields: [{ ...draft.fields[0], label: "Client signature", rect: settings.definition.values[0].rect }],
  }, headers);

  await expect(sendMemberDraft(owner, profile(owner), draft.id, changed.revision!, headers))
    .rejects.toThrow(/Rate.*Client signature.*page 1/);
  const saved = await readAgreement(draft.id, owner, profile(owner));
  expect(saved).toMatchObject({ status: "draft", document: { id: draft.document.id } });
  expect(await requireTemplate(owner, id)).toMatchObject({ used_count: 0 });
  expect((await db.query("select id from public.email_outbox where agreement_id = $1", [draft.id])).rowCount).toBe(0);
});

it("shares the template and its file inside the workspace and denies guessed IDs from outside it", async () => {
  const { id, settings, file } = await fixture();
  const use = { revision: 0, people: {}, values: { rate: "€4,200" } };
  expect(await listTemplates(colleague)).toEqual(expect.arrayContaining([expect.objectContaining({ id, editable: false })]));
  expect(await listTemplates(foreign)).toEqual([]);
  active = colleague;
  const response = await fileRoute(id);
  expect(response.status).toBe(200);
  expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(file.sha256);
  active = foreign;
  expect((await fileRoute(id)).status).toBe(404);
  await expect(requireTemplate(foreign, id)).rejects.toMatchObject({ status: 404 });
  await expect(startTemplateDraft(foreign, profile(foreign), id, use, headers)).rejects.toMatchObject({ status: 404 });
  await expect(editTemplate(foreign, "Foreign member", id, 0, settings)).rejects.toMatchObject({ status: 404 });
  await expect(deleteTemplate(foreign, id, 0)).rejects.toMatchObject({ status: 404 });
  const guessed = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/public/${DOCUMENT_BUCKET}/${owner.workspaceId}/library/${id}/frozen.pdf`);
  expect([400, 401, 403, 404]).toContain(guessed.status);
  const sharedDraft = await startTemplateDraft(colleague, profile(colleague), id, use, headers);
  expect(sharedDraft.folderId).toBe(settings.saveFolderId);
});

it("checks author or admin at the edit read and at edit and delete entry points", async () => {
  const { id, settings } = await fixture();
  await expect(requireTemplate(colleague, id, true)).rejects.toMatchObject({ status: 404 });
  await expect(editTemplate(colleague, "Colleague", id, 0, { ...settings, name: "Denied" })).rejects.toMatchObject({ status: 404 });
  await expect(deleteTemplate(colleague, id, 0)).rejects.toMatchObject({ status: 404 });
  await editTemplate(admin, "Admin", id, 0, { ...settings, name: "Approved rename" });
  expect(await requireTemplate(owner, id, true)).toMatchObject({ name: "Approved rename", revision: 1 });
  await editTemplate(owner, "Author", id, 1, settings);
  await deleteTemplate(admin, id, 2);
  await expect(requireTemplate(owner, id)).rejects.toMatchObject({ status: 404 });
});

it("counts a committed Send once and keeps draft and sent copies after template edits and deletion", async () => {
  const { id, settings } = await fixture();
  const use = { revision: 0, people: {}, values: {} };
  const first = await startTemplateDraft(owner, profile(owner), id, use, headers);
  const second = await startTemplateDraft(owner, profile(owner), id, { ...use, folderId: null }, headers);
  expect(first.folderId).toBe(settings.saveFolderId);
  expect(second.folderId).toBeNull();
  expect(await requireTemplate(owner, id)).toMatchObject({ used_count: 0, last_used_at: null });
  await expect(sendMemberDraft(owner, profile(owner), first.id, first.revision!, headers)).rejects.toThrow("Rate");
  expect(await requireTemplate(owner, id)).toMatchObject({ used_count: 0, last_used_at: null });
  const filled = await updateMemberDraft(owner, profile(owner), first.id, first.revision!, {}, headers, { rate: "€4,200" });
  const sent = await sendMemberDraft(owner, profile(owner), filled.id, filled.revision!, headers);
  expect(sent.status).toBe("waiting");
  expect(afterJobs).toHaveLength(1);
  expect(sent.document.sha256).not.toBe(first.document.sha256);
  const used = await requireTemplate(owner, id);
  expect(used.used_count).toBe(1);
  expect(new Date(used.last_used_at!).toISOString()).toBe(new Date(sent.sentAt!).toISOString());
  await expect(sendMemberDraft(owner, profile(owner), filled.id, filled.revision!, headers)).rejects.toThrow();
  expect(await requireTemplate(owner, id)).toMatchObject({ used_count: 1, last_used_at: used.last_used_at });

  const moved = { ...settings, name: "Edited template", saveFolderId: null };
  await editTemplate(owner, "Author", id, 0, moved);
  expect(await requireTemplate(owner, id)).toMatchObject({ used_count: 1, last_used_at: used.last_used_at });
  const snapshot = await readAgreement(sent.id, owner, profile(owner));
  const draftSnapshot = await readAgreement(second.id, owner, profile(owner));
  expect(draftSnapshot).toMatchObject({ title: settings.name, folderId: null, document: second.document });
  await deleteTemplate(owner, id, 1);
  active = owner;
  expect((await fileRoute(id)).status).toBe(404);
  expect(await readAgreement(sent.id, owner, profile(owner))).toEqual(snapshot);
  expect(await readAgreement(second.id, owner, profile(owner))).toEqual(draftSnapshot);
  const stored = await createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET)
    .download(`${owner.workspaceId}/${sent.document.id}/frozen.pdf`);
  expect(stored.error).toBeNull();
  expect(sha256(new Uint8Array(await stored.data!.arrayBuffer()))).toBe(sent.document.sha256);
});

it("sends an MCP template once, replays its receipt, and refuses changed or incomplete input", async () => {
  vi.stubEnv("EMAIL_TRANSPORT", "mailbox");
  vi.stubEnv("APP_BASE_URL", "https://example.test");
  vi.stubEnv("DEV_PREVIEW_ORIGIN", undefined);
  try {
    const auth = await member();
    // Ordering queues an invitation for the verified sender without an external signer lookup.
    const { id: templateId } = await fixture({ auth, signInOrder: true });
    const { name, email } = profile(auth).member;
    const input = { template_id: templateId, request_id: randomUUID(), people: { signer: { name, email } } };
    const send = (values: Record<string, string>) => tools.send_from_template.run({ auth, headers }, { ...input, values });
    const agreements = () => db.query("select id, status from public.agreements where workspace_id = $1", [auth.workspaceId]);
    const receipts = () => db.query<{ request_id: string; agreement_id: string; sent_at: Date }>(
      "select request_id, agreement_id, sent_at from public.mcp_send_requests where workspace_id = $1", [auth.workspaceId],
    );
    const invitations = () => db.query(`select id, agreement_id from public.email_outbox
      where workspace_id = $1 and kind = 'signing_request'`, [auth.workspaceId]);

    const incompleteValues: Record<string, string>[] = [{}, { rate: "   " }];
    for (const values of incompleteValues) {
      await expect(send(values)).rejects.toMatchObject({
        code: "sender_value_required", message: en["templates.mcpValuesRequired"],
      });
      expect((await agreements()).rows).toEqual([]);
      expect((await receipts()).rows).toEqual([]);
    }

    const values = { rate: "EUR 500" };
    const sent = await send(values);
    expect(sent.url).toBe(`https://example.test/agreements/${sent.agreement_id}`);
    const originalInvitations = (await invitations()).rows;
    expect(originalInvitations).toEqual([{ id: expect.any(String), agreement_id: sent.agreement_id }]);
    expect(afterJobs).toHaveLength(1);

    expect(await send(values)).toEqual(sent);
    await expect(send({ rate: "EUR 600" })).rejects.toMatchObject({ status: 409, code: "request_conflict" });
    expect((await invitations()).rows).toEqual(originalInvitations);
    expect(afterJobs).toHaveLength(1);
    expect((await agreements()).rows).toEqual([{ id: sent.agreement_id, status: "waiting" }]);
    expect((await receipts()).rows).toEqual([{
      request_id: input.request_id, agreement_id: sent.agreement_id, sent_at: new Date(sent.sent_at),
    }]);
    expect(await requireTemplate(auth, templateId)).toMatchObject({ used_count: 1 });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("keeps renders behind RLS and enforces a rolling render budget per workspace under concurrent calls", async () => {
  const { rows } = await db.query(`
    select c.relrowsecurity as rls,
      has_table_privilege('anon', c.oid, 'select') as anonymous_read,
      has_table_privilege('authenticated', c.oid, 'select') as authenticated_read,
      to_regprocedure('public.spend_mcp_render_budget(uuid,integer)') is null as old_signature_removed,
      has_function_privilege('authenticated', 'public.spend_mcp_render_budget(uuid,text,integer)', 'execute') as authenticated_spend,
      has_function_privilege('anon', 'public.start_mcp_render_agreement(uuid,uuid,uuid,text,jsonb,jsonb,inet,text)', 'execute') as anonymous_send
    from pg_class c where c.oid = 'public.mcp_document_renders'::regclass
  `);
  expect(rows).toEqual([{
    rls: true, anonymous_read: false, authenticated_read: false,
    old_signature_removed: true, authenticated_spend: false, anonymous_send: false,
  }]);
  const auth = await member();
  const spend = async (workspace: string, client = db) => (await client.query<{ retry: number }>(
    "select public.spend_mcp_render_budget($1, $2, $3) as retry", [workspace, renderBudgetKey(workspace), MCP_RENDER_LIMIT],
  )).rows[0].retry;
  await db.query("insert into public.mcp_budgets values ('render', $1, clock_timestamp(), 1)", [auth.workspaceId]);
  for (let count = 1; count < MCP_RENDER_LIMIT - 1; count++) expect(await spend(auth.workspaceId)).toBe(0);
  const concurrent = await connectDevDb();
  try {
    const results = await Promise.all([spend(auth.workspaceId), spend(auth.workspaceId, concurrent)]);
    expect(results.sort((a, b) => a - b)).toEqual([0, expect.any(Number)]);
    expect(results[1]).toBeGreaterThan(0);
    expect(results[1]).toBeLessThanOrEqual(600);
  } finally { await concurrent.end(); }
  const keys = await db.query(
    "select distinct bucket_key from public.mcp_budgets where scope = 'render' and bucket_key in ($1, $2)",
    [auth.workspaceId, renderBudgetKey(auth.workspaceId)],
  );
  expect(keys.rows).toEqual([{ bucket_key: renderBudgetKey(auth.workspaceId) }]);
  expect(await spend(foreign.workspaceId)).toBe(0);
  await db.query(`
    update public.mcp_budgets set minute = clock_timestamp() - interval '10 minutes 1 second'
     where scope = 'render' and bucket_key = $1 and minute = (
       select min(minute) from public.mcp_budgets where scope = 'render' and bucket_key = $1
     )
  `, [renderBudgetKey(auth.workspaceId)]);
  expect(await spend(auth.workspaceId)).toBe(0);
});

it("sends the stored bytes as a workspace colleague and shares a committed-send burst with template sends", async () => {
  vi.stubEnv("EMAIL_TRANSPORT", "mailbox");
  vi.stubEnv("APP_BASE_URL", "https://example.test");
  vi.stubEnv("DEV_PREVIEW_ORIGIN", undefined);
  const lookup = vi.spyOn(memberSession, "findWorkspaceMembersByEmail").mockResolvedValue(new Map());
  try {
    const creator = await member();
    const auth = await member(creator);
    const adminDb = createAdminSupabaseForTest();
    const bucket = adminDb.storage.from(DOCUMENT_BUCKET);
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText("The agreement as previewed.");
    const bytes = await pdf.save();
    const renderId = randomUUID();
    const path = stagedPath(auth.workspaceId, renderId, "pdf");
    objectPaths.add(path);
    expect((await bucket.upload(path, bytes, { contentType: "application/pdf", upsert: false })).error).toBeNull();
    const rect = { page: 1, x: 50, y: 180, width: 198, height: 45 };
    const definition = {
      workspace_id: auth.workspaceId, creator_id: creator.memberId, id: renderId,
      title: "Agreement from Markdown", sign_in_order: true, paper: "letter" as const, page_count: 1,
      byte_size: bytes.length, pdf_sha256: sha256(bytes), source_sha256: sha256(Buffer.from("Markdown")),
      intent_hash: sha256(Buffer.from("Intent")), warnings: [],
      roles: [{ id: "signer", label: "Signer", kind: "signer" as const }, { id: "records", label: "Records", kind: "copy" as const }],
      fields: [{ id: "signature", signerId: "signer", type: "signature" as const, label: "Signature", required: true, rect }],
    };
    const register = (id: string) => adminDb.rpc("register_mcp_document_render", {
      p_render: { ...definition, id }, p_lifetime_seconds: RENDER_LIFETIME_SECONDS,
    });
    const staged = await register(renderId);
    expect(staged.error).toBeNull();
    expect(staged.data).toMatchObject(definition);
    expect(Date.parse(staged.data!.expires_at) - Date.parse(staged.data!.created_at)).toBe(30 * 60_000);
    expect((await register(randomUUID())).data).toEqual(staged.data);

    const { name, email } = profile(auth).member;
    const signer = { name, email };
    const input = {
      request_id: randomUUID(), render_id: renderId, deadline_days: 14, message: "Please review and sign.",
      people: { signer, records: { name: "Records Person", email: "records@example.test" } },
    };
    // A sent render refuses a new request, so each new request sends its own render of the same bytes.
    const renders = new Map<string, string>([[input.request_id, renderId]]);
    const renderFor = async (request_id: string) => {
      const known = renders.get(request_id);
      if (known) return known;
      const id = randomUUID();
      const freshPath = stagedPath(auth.workspaceId, id, "pdf");
      objectPaths.add(freshPath);
      expect((await bucket.upload(freshPath, bytes, { contentType: "application/pdf", upsert: false })).error).toBeNull();
      const fresh = await adminDb.rpc("register_mcp_document_render", {
        p_render: { ...definition, id, intent_hash: sha256(Buffer.from(id)) }, p_lifetime_seconds: RENDER_LIFETIME_SECONDS,
      });
      expect(fresh.error).toBeNull();
      renders.set(request_id, id);
      return id;
    };
    const sendDocument = async (request_id: string) =>
      tools.send_document.run({ auth, headers }, { ...input, request_id, render_id: await renderFor(request_id) });
    await expect(tools.send_document.run({ auth: foreign, headers }, input)).rejects.toMatchObject({ code: "render_not_found" });
    const first = await sendDocument(input.request_id);
    const sent = await readAgreement(first.agreement_id, auth, profile(auth));
    expect(sent).toMatchObject({
      status: "waiting", signInOrder: true, title: definition.title, document: { sha256: definition.pdf_sha256 },
      fields: [{ id: "signature", signerId: "signer", type: "signature", label: "Signature", rect, required: true }],
      copyRecipients: [{ id: "records", name: "Records Person", email: "records@example.test" }],
    });
    const persisted = await bucket.download(`${auth.workspaceId}/${sent.document.id}/frozen.pdf`);
    expect(persisted.error).toBeNull();
    expect(Buffer.from(await persisted.data!.arrayBuffer())).toEqual(Buffer.from(bytes));
    await expect(tools.send_document.run({ auth, headers }, { ...input, request_id: randomUUID() }))
      .rejects.toMatchObject({ code: "render_already_sent" });

    const { id: template_id } = await fixture({ auth, signInOrder: true });
    const sendTemplate = (request_id: string) => tools.send_from_template.run({ auth, headers }, {
      template_id, request_id, people: { signer }, values: { rate: "EUR 500" },
    });
    const templateRequestId = randomUUID();
    await sendTemplate(templateRequestId);
    await sendDocument(randomUUID());
    await sendDocument(randomUUID());
    const racingIds = [randomUUID(), randomUUID()];
    const results = await Promise.allSettled([sendDocument(racingIds[0]), sendTemplate(racingIds[1])]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected");
    expect(refused).toMatchObject({ reason: { code: "mcp_send_limit", retryAt: expect.any(String) } });
    expect(Date.parse(refused!.reason.retryAt) - Date.now()).toBeGreaterThan(0);
    const sentAndQueued = () => db.query(`
      select (select count(*)::int from public.mcp_send_requests where workspace_id = $1 and sent_at is not null) as sends,
        (select count(*)::int from public.email_outbox where workspace_id = $1 and kind = 'signing_request') as invitations
    `, [auth.workspaceId]);
    expect((await sentAndQueued()).rows).toEqual([{ sends: 5, invitations: 5 }]);
    const blockedId = randomUUID();
    await expect(sendDocument(blockedId)).rejects.toMatchObject({ code: "mcp_send_limit" });
    expect((await db.query("select request_id from public.mcp_send_requests where workspace_id = $1 and request_id = $2",
      [auth.workspaceId, blockedId])).rowCount).toBe(0);
    expect(await sendDocument(input.request_id)).toEqual(first);
    const blocked = results[0].status === "rejected" ? () => sendDocument(racingIds[0]) : () => sendTemplate(racingIds[1]);
    await expect(blocked()).rejects.toMatchObject({ code: "mcp_send_limit" });
    await db.query(`
      update public.mcp_send_requests set sent_at = clock_timestamp() - interval '10 minutes 1 second'
       where workspace_id = $1 and request_id = $2
    `, [auth.workspaceId, input.request_id]);
    await blocked();
    expect((await sentAndQueued()).rows).toEqual([{ sends: 6, invitations: 6 }]);

    await db.query(`
      update public.mcp_document_renders set created_at = now() - interval '31 minutes', expires_at = now() - interval '1 minute'
       where id = $1 and workspace_id = $2
    `, [renderId, auth.workspaceId]);
    await db.query(`
      update public.mcp_send_requests set sent_at = clock_timestamp() - interval '10 minutes 1 second'
       where workspace_id = $1 and request_id = $2
    `, [auth.workspaceId, templateRequestId]);
    await expect(tools.send_document.run({ auth, headers }, { ...input, request_id: randomUUID() }))
      .rejects.toMatchObject({ code: "render_not_found" });
    expect(afterJobs).toHaveLength(6);
  } finally {
    lookup.mockRestore();
    vi.unstubAllEnvs();
  }
}, 60_000);

it("copies a sent template agreement after template deletion and signs only the changed value", async () => {
  const [{ env }, tsa] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
  for (const [name, value] of Object.entries({ ...env, SEAL_TSA_URLS: tsa.url, EMAIL_TRANSPORT: "mailbox" })) {
    vi.stubEnv(name, value);
  }
  try {
    const sender = profile(owner);
    const valueRect = { page: 1, x: 0, y: 0, width: 420, height: 24 };
    const { id: templateId, settings } = await fixture({ valueRect });
    const oldRate = "EUR 4,200";
    const newRate = "EUR 5,600";
    const original = await startTemplateDraft(owner, sender, templateId, {
      revision: 0, people: {}, values: { rate: oldRate },
    }, headers);
    const sent = await sendMemberDraft(owner, sender, original.id, original.revision!, headers);
    expect(sent.document.sha256).not.toBe(original.document.sha256);
    await voidMemberAgreement(owner, sender, sent.id, "Correct the rate", headers);
    await deleteTemplate(owner, templateId, 0);

    // The deployed caller copies the populated file and uses the original RPC signature.
    const legacyDocumentId = randomUUID();
    objectPaths.add(await copyFrozenDocument(owner.workspaceId, sent.document.id, legacyDocumentId));
    const { data: legacy, error } = await createAdminSupabaseForTest().rpc("copy_agreement_draft", {
      p_workspace_id: owner.workspaceId, p_agreement_id: sent.id, p_member_id: owner.memberId,
      p_document_id: legacyDocumentId, p_reference: generateAgreementReference(),
      p_ip: null, p_user_agent: null,
    });
    expect(error).toBeNull();
    expect(legacy).toMatchObject({ status: "draft", source_template_id: null, sender_values: [] });
    expect((await readAgreement(legacy!.id, owner, sender)).document.sha256).toBe(sent.document.sha256);

    const id = await copyMemberAgreement(owner, sent.id, headers);
    const copy = await readAgreement(id, owner, sender);
    expect(copy).toMatchObject({
      status: "draft", sourceTemplateId: templateId, copiedFromId: sent.id, folderId: settings.saveFolderId,
      senderValues: [{ id: "rate", label: "Rate", value: oldRate }],
      document: { sha256: original.document.sha256 },
    });
    expect(copy.document.id).not.toBe(original.document.id);
    const changed = await updateMemberDraft(owner, sender, id, copy.revision!, {}, headers, { rate: newRate });
    const resent = await sendMemberDraft(owner, sender, id, changed.revision!, headers);
    const signer = await requireMemberSigner(resent.id, owner);
    await markSigningOpened(signer, headers);
    await consentToSigning(signer, headers);
    const styled = await saveSigning(signer, 0, { kind: "style", style: "serif" }, headers);
    expect(styled.revision).toBe(1);
    const { row } = await finishSigning(signer, styled.revision!, headers);
    const proofPrefix = `${owner.workspaceId}/${row.document_id}`;
    objectPaths.add(`${proofPrefix}/signed-${row.id}.pdf`);
    objectPaths.add(`${proofPrefix}/certificate-${row.id}.pdf`);
    expect(row.status).toBe("completed");
    const task = getDocument({ data: await readFinalObject(row), useSystemFonts: false });
    try {
      const pdf = await task.promise;
      const { items } = await (await pdf.getPage(1)).getTextContent();
      const content = items.flatMap((item) => "str" in item ? [item.str] : []).join(" ");
      expect(content).toContain(newRate);
      expect(content).not.toContain(oldRate);
      const footer = items.find((item) => "str" in item && item.str.endsWith("Page 1 of 1"));
      if (!footer || !("str" in footer)) throw new Error("Missing footer");
      expect(footer.transform[5]).toBeGreaterThan(valueRect.height);
    } finally { await task.destroy(); }
  } finally {
    vi.unstubAllEnvs();
    await tsa.close();
  }
}, 60_000); // Includes real Storage, database and signature publication round trips.
