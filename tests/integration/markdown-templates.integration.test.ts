import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Database } from "@/lib/supabase/types";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

const source = readFileSync(new URL("../fixtures/agreement-markdown/nda.md", import.meta.url), "utf8");
const definition = { roles: [{ id: "signer", label: "Signer", kind: "signer" }], variables: [] };
type SaveArgs = Database["public"]["Functions"]["save_markdown_template_version"]["Args"];

let db: Client;
let workspaceId: string;
let memberId: string;
let colleagueId: string;
let admin: ReturnType<typeof createAdminSupabaseForTest>;

beforeAll(async () => {
  db = await connectDevDb();
  admin = createAdminSupabaseForTest();
  const { rows } = await db.query("select id from public.ensure_workspace($1)", [`org_markdown${randomUUID().replaceAll("-", "")}`]);
  workspaceId = rows[0].id;
  const member = async () => (await db.query("select id from public.ensure_workspace_member($1,$2)", [
    workspaceId, `user_markdown${randomUUID().replaceAll("-", "")}`,
  ])).rows[0].id as string;
  memberId = await member();
  colleagueId = await member();
});

afterAll(async () => {
  if (!db) return;
  try {
    if (workspaceId) await db.query("delete from public.workspaces where id = $1", [workspaceId]);
  } finally {
    await db.end();
  }
});

function saveArgs(template: string | null, revision: number): SaveArgs {
  const name = `Markdown ${revision}`;
  const markdown = source.replace(/^title: .*$/m, `title: ${name}`);
  return {
    p_workspace_id: workspaceId, p_member_id: memberId, p_edit_all: false, p_author_name: "Template author",
    p_template_id: template, p_name: name, p_source: "\\x" + Buffer.from(markdown).toString("hex"),
    p_request_id: randomUUID(), p_intent_hash: createHash("sha256").update(JSON.stringify([template, markdown])).digest("hex"),
    p_definition: definition, p_warnings: [],
  };
}

async function save(args: SaveArgs) {
  const { data, error } = await admin.rpc("save_markdown_template_version", args);
  if (error || !data) throw error ?? new Error("Expected a saved version");
  return data;
}

async function dailyStarts() {
  const { rows } = await db.query(`select count(*)::int as starts from public.document_upload_usage
    where workspace_id = $1 and utc_day = (clock_timestamp() at time zone 'UTC')::date`, [workspaceId]);
  return rows[0].starts as number;
}

it("counts a new template and each new version once even with concurrent retries", async () => {
  const before = await dailyStarts();
  const create = saveArgs(null, 1);
  const [first, replay] = await Promise.all([save(create), save(create)]);
  expect(replay).toEqual(first);
  expect(await dailyStarts()).toBe(before + 1);
  const revise = saveArgs(first.template_id, 2);
  const second = await save(revise);
  expect(await save(revise)).toEqual(second);
  expect(await dailyStarts()).toBe(before + 2);
});

it("shares the daily limit with uploads and refuses a new template or version without writing", async () => {
  const args = saveArgs(null, 1);
  const first = await save(args);
  const starts = await dailyStarts();
  const savedCounts = () => db.query(`select
    (select count(*)::int from public.templates where workspace_id = $1) as templates,
    (select count(*)::int from public.markdown_template_versions where workspace_id = $1) as versions`, [workspaceId]);
  const { rows: before } = await savedCounts();
  await db.query(`insert into public.workspace_agreement_limits (workspace_id, daily_upload_limit) values ($1,$2)`,
    [workspaceId, starts + 1]);
  try {
    const upload = await admin.rpc("admit_document_upload", {
      p_workspace_id: workspaceId, p_upload_id: randomUUID(), p_conversion_slot: 0,
    });
    expect(upload.error).toBeNull();
    const rejected = [saveArgs(null, 1), saveArgs(first.template_id, 2)];
    for (const attempt of rejected) {
      await expect(save(attempt)).rejects.toMatchObject({ code: "PT429", message: "daily_upload_limit" });
    }
    expect(await save(args)).toEqual(first);
    expect(await dailyStarts()).toBe(starts + 1);
    expect((await savedCounts()).rows).toEqual(before);
    expect((await db.query(`select revision from public.templates where id = $1`, [first.template_id])).rows)
      .toEqual([{ revision: 1 }]);
    expect((await db.query(`select version from public.markdown_template_versions where workspace_id = $1 and template_id = $2`,
      [workspaceId, first.template_id])).rows).toEqual([{ version: 1 }]);
    expect((await db.query(`select request_id from public.markdown_template_save_requests
      where workspace_id = $1 and request_id = any($2::uuid[])`, [workspaceId, rejected.map(({ p_request_id }) => p_request_id)])).rows)
      .toEqual([]);
    const checkStorage = () => admin.rpc("assert_document_storage_allowed", { p_workspace_id: workspaceId });
    expect((await checkStorage()).error).toBeNull();
    await db.query("update public.workspace_agreement_limits set document_storage_limit_bytes = 0 where workspace_id = $1", [workspaceId]);
    expect((await checkStorage()).error).toMatchObject({ code: "PT429", message: "document_storage_limit" });
    expect(await dailyStarts()).toBe(starts + 1);
  } finally {
    await db.query("delete from public.workspace_agreement_limits where workspace_id = $1", [workspaceId]);
  }
});

it("allows 500 Markdown templates, refuses another, and allows a new version at the cap", async () => {
  await db.query(`insert into public.templates
    (id, workspace_id, author_id, author_name, editor_name, name, format, definition, revision)
    select gen_random_uuid(), $1, $2, 'Fixture author', 'Fixture author', 'Cap fixture', 'markdown', $3, 1
    from generate_series(1, 499 - (select count(*)::int from public.templates where workspace_id = $1 and format = 'markdown'))`,
  [workspaceId, memberId, definition]);
  try {
    const first = await save(saveArgs(null, 1));
    const before = await dailyStarts();
    await expect(save(saveArgs(null, 1))).rejects.toMatchObject({ code: "PT409", message: "template_limit" });
    expect(await dailyStarts()).toBe(before);
    expect(await save(saveArgs(first.template_id, 2))).toMatchObject({ template_id: first.template_id, version: 2 });
    const { rows } = await db.query("select count(*)::int as total from public.templates where workspace_id = $1 and format = 'markdown'",
      [workspaceId]);
    expect(rows[0].total).toBe(500);
  } finally {
    await db.query("delete from public.templates where workspace_id = $1 and name = 'Cap fixture'", [workspaceId]);
  }
});

it("keeps numbered sources with their authors, replays the original save and erases history with the template", async () => {
  const firstArgs = saveArgs(null, 1);
  const first = await save(firstArgs);
  const secondArgs = { ...saveArgs(first.template_id, 2), p_member_id: colleagueId };
  await expect(save(secondArgs)).rejects.toMatchObject({ code: "PT404", message: "template_not_found" });
  const second = await save({ ...secondArgs, p_edit_all: true });
  expect(second).toMatchObject({ version: 2, author_id: colleagueId, name: "Markdown 2", source: secondArgs.p_source });
  expect(await save(firstArgs)).toEqual(first);
  await expect(save({ ...firstArgs, p_intent_hash: secondArgs.p_intent_hash })).rejects.toMatchObject({
    code: "PT409", message: "request_conflict",
  });

  const versions = () => admin.from("markdown_template_versions").select("version,source,author_id,created_at")
    .eq("workspace_id", workspaceId).eq("template_id", first.template_id).order("version");
  expect(await versions()).toMatchObject({ error: null, data: [
    { version: 1, source: firstArgs.p_source, author_id: memberId, created_at: first.created_at },
    { version: 2, source: secondArgs.p_source, author_id: colleagueId, created_at: second.created_at },
  ] });
  const template = await admin.from("templates").select("id,format,revision,name,updated_at,sha256")
    .eq("workspace_id", workspaceId).eq("id", first.template_id).single();
  expect(template).toMatchObject({ data: {
    format: "markdown", revision: 2, name: "Markdown 2", updated_at: second.created_at, sha256: null,
  }, error: null });
  expect((await admin.from("templates").delete().eq("workspace_id", workspaceId).eq("id", first.template_id)).error).toBeNull();
  expect(await versions()).toMatchObject({ error: null, data: [] });
  await expect(save(firstArgs)).rejects.toMatchObject({ code: "PT404", message: "template_not_found" });
});

it("serializes concurrent version saves and concurrent retries", async () => {
  const first = await save(saveArgs(null, 1));
  const retry = saveArgs(first.template_id, 2);
  const [left, right, replay] = await Promise.all([
    save(retry), save(saveArgs(first.template_id, 3)), save(retry),
  ]);
  expect([left.version, right.version].sort()).toEqual([2, 3]);
  expect(replay).toEqual(left);
});

it("keeps all 50 versions and refuses the next new save under contention", async () => {
  const first = await save(saveArgs(null, 1));
  const revisions = Array.from({ length: 48 }, (_, index) => index + 2);
  for (let offset = 0; offset < revisions.length; offset += 8) {
    await Promise.all(revisions.slice(offset, offset + 8).map((version) => save(saveArgs(first.template_id, version))));
  }
  const competing = [saveArgs(first.template_id, 50), saveArgs(first.template_id, 51)];
  const results = await Promise.allSettled(competing.map(save));
  expect(results).toEqual(expect.arrayContaining([
    { status: "fulfilled", value: expect.objectContaining({ version: 50 }) },
    { status: "rejected", reason: expect.objectContaining({ code: "PT409", message: "template_version_limit" }) },
  ]));
  const winner = competing[results.findIndex(({ status }) => status === "fulfilled")];
  expect(await save(winner)).toMatchObject({ version: 50 });
  const history = await admin.from("markdown_template_versions").select("version").eq("workspace_id", workspaceId)
    .eq("template_id", first.template_id).order("version");
  expect(history).toMatchObject({ error: null, data: Array.from({ length: 50 }, (_, index) => ({ version: index + 1 })) });
}, 60_000);

it("creates the rendered draft and retry receipt with template provenance at the checked version", async () => {
  const first = await save(saveArgs(null, 1));
  const latest = await save(saveArgs(first.template_id, 2));
  const documentId = randomUUID();
  const args = {
    p_workspace_id: workspaceId, p_member_id: colleagueId, p_request_id: randomUUID(), p_intent_hash: "example-intent",
    p_template_id: first.template_id, p_template_version: first.version, p_ip: null, p_user_agent: null,
    p_document: { file_name: "Rendered agreement.pdf", page_count: 1, byte_size: 100, sha256: "a".repeat(64) },
    p_draft: {
      document_id: documentId, title: "Rendered agreement", subject: "Invitation", message: "", sign_in_order: true,
      signers: [{ id: "signer", self: true, color_slot: 1 }], copy_recipients: [],
      fields: [{ id: "signature", signer_id: "signer", type: "signature", label: "Signature", required: true,
        page: 1, x: 50, y: 120, width: 198, height: 45 }],
    },
  };
  expect(await admin.rpc("start_mcp_markdown_template_agreement", args)).toMatchObject({
    data: null, error: { code: "PT409", message: "stale_draft" },
  });
  const started = await admin.rpc("start_mcp_markdown_template_agreement", { ...args, p_template_version: latest.version });
  expect(started).toMatchObject({ error: null, data: {
    status: "draft", document_id: documentId, source_template_id: first.template_id, sender_values: [], sign_in_order: true,
  } });
  expect(await admin.rpc("start_mcp_markdown_template_agreement", args)).toMatchObject({
    data: null, error: { code: "PT409", message: "mcp_request_exists" },
  });
  const { rows } = await db.query(`select r.agreement_id, f.id as field_id from public.mcp_send_requests r
    join public.agreement_fields f on f.workspace_id = r.workspace_id and f.agreement_id = r.agreement_id
    where r.workspace_id = $1 and r.member_id = $2 and r.request_id = $3`, [workspaceId, colleagueId, args.p_request_id]);
  expect(rows).toEqual([{ agreement_id: started.data?.id, field_id: "signature" }]);
});

it("files the web Use draft with template provenance at the checked version", async () => {
  const first = await save(saveArgs(null, 1));
  const latest = await save(saveArgs(first.template_id, 2));
  const documentId = randomUUID();
  const args = {
    p_workspace_id: workspaceId, p_member_id: colleagueId, p_template_id: first.template_id, p_template_version: first.version,
    p_folder_id: null, p_ip: null, p_user_agent: null,
    p_document: { file_name: "Web agreement.pdf", page_count: 1, byte_size: 100, sha256: "b".repeat(64) },
    p_draft: {
      document_id: documentId, title: "Web agreement", subject: "Invitation", message: "", sign_in_order: false,
      signers: [{ id: "signer", self: true, color_slot: 1 }], copy_recipients: [],
      fields: [{ id: "signature", signer_id: "signer", type: "signature", label: "Signature", required: true,
        page: 1, x: 50, y: 120, width: 198, height: 45 }],
    },
  };
  expect(await admin.rpc("start_markdown_template_agreement", args)).toMatchObject({
    data: null, error: { code: "PT409", message: "stale_draft" },
  });
  const started = await admin.rpc("start_markdown_template_agreement", { ...args, p_template_version: latest.version });
  expect(started).toMatchObject({ error: null, data: {
    status: "draft", document_id: documentId, source_template_id: first.template_id, sign_in_order: false,
  } });
  const { rows } = await db.query(`select d.uploaded_by, f.id as field_id from public.documents d
    join public.agreement_fields f on f.workspace_id = d.workspace_id and f.agreement_id = $2
    where d.workspace_id = $1 and d.id = $3`, [workspaceId, started.data?.id, documentId]);
  expect(rows).toEqual([{ uploaded_by: colleagueId, field_id: "signature" }]);
  expect(await admin.rpc("start_markdown_template_agreement", { ...args, p_template_id: randomUUID() })).toMatchObject({
    data: null, error: { code: "PT404", message: "template_not_found" },
  });
});

it("denies browser roles all source access and execution of the save and rendered-draft functions", async () => {
  const { rows } = await db.query(`select c.relname, c.relrowsecurity,
    (select count(*)::int from pg_policy where polrelid = c.oid) as policies,
    has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_access,
    has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as authenticated_access,
    has_table_privilege('service_role', c.oid, 'SELECT') as service_read,
    has_table_privilege('service_role', c.oid, 'INSERT, UPDATE, DELETE') as service_write
    from pg_class c where c.oid in ('public.markdown_template_versions'::regclass, 'public.markdown_template_save_requests'::regclass)`);
  expect(rows).toHaveLength(2);
  for (const table of rows) {
    expect(table).toMatchObject({
      relrowsecurity: true, policies: 0, anon_access: false, authenticated_access: false, service_read: true, service_write: false,
    });
  }
  const grants = await db.query(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon_execute,
    has_function_privilege('authenticated', p.oid, 'execute') as authenticated_execute,
    has_function_privilege('service_role', p.oid, 'execute') as service_execute
    from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('save_markdown_template_version', 'start_mcp_markdown_template_agreement', 'start_markdown_template_agreement',
      'assert_daily_document_upload_allowed', 'assert_document_storage_allowed')`);
  expect(grants.rows).toHaveLength(5);
  for (const grant of grants.rows) {
    expect(grant).toMatchObject({ anon_execute: false, authenticated_execute: false,
      service_execute: grant.proname !== "assert_daily_document_upload_allowed" });
  }
});
