import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  connectDevDb,
  loadTestEnvOnce,
  probePostgrestWithPublishableKey,
} from "./db-client";

const PINNED_SECURITY_DEFINER_FUNCTIONS = [
  "admit_document_upload(uuid,uuid,integer)", "admit_external_email(uuid,uuid,uuid,uuid,text)",
  "begin_workspace_erasure(uuid,uuid,text,text)", "erase_agreement(uuid,uuid,uuid,text,boolean)",
  "prune_closed_workspace_reports(timestamp with time zone)",
  "record_abuse_report(uuid,text,jsonb)", "record_workspace_final_export(uuid,uuid,text)",
  "retain_agreement_for_abuse_reports()",
  "save_markdown_template_version(uuid,uuid,boolean,text,uuid,uuid,text,text,bytea,jsonb,jsonb)", "stale_upload_objects()",
];
const PRODUCT_TABLES = [
  "workspaces", "workspace_members", "documents", "agreements", "agreement_signers",
  "agreement_copy_recipients", "agreement_fields", "agreement_events", "email_outbox", "agreement_signing_drafts",
  "revoked_signing_links", "folders", "library_documents", "templates",
  "agreement_limit_defaults", "workspace_agreement_limits",
  "abuse_reports", "agreement_retired_documents", "erased_agreement_usage", "erasure_jobs",
  "workspace_final_exports", "workspace_usage_milestones", "workspace_sample_sends", "workspace_correction_usage",
  "agreement_recipient_usage", "completed_copy_usage", "workspace_creation_usage", "abuse_report_tombstones",
  "document_upload_usage", "external_message_usage",
  "signup_source_counts",
  "mcp_send_requests", "mcp_budgets", "mcp_call_log", "mcp_document_renders", "markdown_template_versions", "markdown_template_save_requests",
];

describe("Schema catalog posture and deny-all backstop", () => {
  let db: Client;

  beforeAll(async () => {
    db = await connectDevDb();
  });

  afterAll(async () => {
    if (db) await db.end();
  });

  it("proves our product tables exist before running absence assertions", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      `select tablename
         from pg_tables
        where schemaname = 'public'
        order by tablename`
    );
    const names = rows.map((r) => r.tablename);
    expect(names).toEqual(expect.arrayContaining(PRODUCT_TABLES));
  });

  it("allows up to 1,000 stale objects per scheduled sweep", async () => {
    const { rows: [{ definition }] } = await db.query(
      "select pg_get_functiondef('public.stale_upload_objects()'::regprocedure) as definition");
    expect(definition).toMatch(/\blimit 1000\s*;/i);
  });

  it("keeps signup totals aggregate-only and the attribution RPC server-only", async () => {
    const columns = await db.query(`select column_name, data_type, is_nullable
      from information_schema.columns where table_schema = 'public' and table_name = 'signup_source_counts'
      order by ordinal_position`);
    expect(columns.rows).toEqual([
      { column_name: "day", data_type: "date", is_nullable: "NO" },
      { column_name: "source", data_type: "text", is_nullable: "NO" },
      { column_name: "count", data_type: "bigint", is_nullable: "NO" },
    ]);
    const grants = await db.query(`select
      has_table_privilege('service_role', 'public.signup_source_counts', 'SELECT') as service_read,
      has_table_privilege('service_role', 'public.signup_source_counts', 'INSERT') as service_insert,
      has_table_privilege('service_role', 'public.signup_source_counts', 'UPDATE') as service_update,
      has_table_privilege('service_role', 'public.signup_source_counts', 'DELETE, TRUNCATE') as service_delete,
      has_function_privilege('service_role', 'public.ensure_workspace(text,text,text)', 'EXECUTE') as service_exec,
      has_function_privilege('anon', 'public.ensure_workspace(text,text,text)', 'EXECUTE') as anon_exec,
      has_function_privilege('authenticated', 'public.ensure_workspace(text,text,text)', 'EXECUTE') as auth_exec`);
    expect(grants.rows).toEqual([{
      service_read: true, service_insert: true, service_update: true, service_delete: false,
      service_exec: true, anon_exec: false, auth_exec: false,
    }]);
  });

  it("sweeps old files from deleted library documents and keeps live, recent and template files", async () => {
    const [workspace, member, deleted, live, recent, template] = Array.from({ length: 6 }, randomUUID);
    await db.query("begin");
    try {
      await db.query("insert into public.workspaces (id, clerk_org_id) values ($1, $2)",
        [workspace, "org_" + workspace.replaceAll("-", "")]);
      await db.query("insert into public.workspace_members (id, workspace_id, clerk_user_id) values ($1, $2, $3)",
        [member, workspace, "user_" + member.replaceAll("-", "")]);
      await db.query(`insert into public.library_documents
          (id, workspace_id, version_id, name, original_name, extension, page_count, byte_size, sha256, deleted_at)
        select gen_random_uuid(), $1, v.version_id, 'Terms.pdf', 'Terms.pdf', 'pdf', 1, 512, repeat('0', 64),
               case when v.version_id <> $2 then now() end
          from unnest($3::uuid[]) as v(version_id)`, [workspace, live, [deleted, live, recent, template]]);
      await db.query(`insert into public.templates
          (id, workspace_id, author_id, author_name, editor_name, name, language, file_name, page_count, byte_size, sha256, definition)
        values ($1, $2, $3, 'Member', 'Member', 'Terms', 'English', 'Terms.pdf', 1, 512, repeat('0', 64), '{}')`,
      [template, workspace, member]);
      await db.query(`insert into storage.objects (bucket_id, name, created_at)
        select 'agreement-documents', $1::text || '/library/' || v.version_id || '/' || f.file_name,
               now() - case when v.version_id = $2::uuid then interval '23 hours' else interval '25 hours' end
          from unnest($3::uuid[]) as v(version_id)
          cross join unnest(array['frozen.pdf', 'original.pdf']) as f(file_name)`, [workspace, recent, [deleted, live, recent, template]]);

      await db.query("set local role service_role");
      const { rows } = await db.query<{ name: string }>(`select name from public.stale_upload_objects() as sweep(name)
        where name like $1 order by name`, [workspace + "/%"]);
      expect(rows.map(({ name }) => name)).toEqual([
        `${workspace}/library/${deleted}/frozen.pdf`, `${workspace}/library/${deleted}/original.pdf`,
      ]);
    } finally {
      await db.query("rollback");
    }
  });

  it("accepts a member signer without email and an invitee with a display email", async () => {
    const [workspace, member, document, agreement] = Array.from({ length: 4 }, randomUUID);
    await db.query("begin");
    try {
      await db.query("set local role service_role");
      await db.query("insert into public.workspaces (id, clerk_org_id) values ($1, $2)",
        [workspace, "org_" + workspace.replaceAll("-", "")]);
      await db.query("insert into public.workspace_members (id, workspace_id, clerk_user_id) values ($1, $2, $3)",
        [member, workspace, "user_" + member.replaceAll("-", "")]);
      await db.query(`insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
        values ($1, $2, $3, 'signer-catalog.pdf', 1, 1, repeat('0', 64))`, [document, workspace, member]);
      await db.query(`insert into public.agreements (id, workspace_id, sender_id, document_id, title, subject, message)
        values ($1, $2, $3, $4, 'Signer catalog', 'Signer catalog', '')`, [agreement, workspace, member, document]);
      const { rows } = await db.query(`insert into public.agreement_signers
        (workspace_id, agreement_id, id, member_id, position, color_slot, name, email, display_email)
        values ($1, $2, 'member', $3, 1, 1, null, null, null),
               ($1, $2, 'invitee', null, 2, 2, 'Ada Guest', 'ada@example.test', 'Ada@Example.test')
        returning id, member_id, email, display_email`, [workspace, agreement, member]);
      await db.query("set constraints all immediate");
      expect(rows).toEqual([
        { id: "member", member_id: member, email: null, display_email: null },
        { id: "invitee", member_id: null, email: "ada@example.test", display_email: "Ada@Example.test" },
      ]);
    } finally {
      await db.query("rollback");
    }
  });

  it("enables RLS with zero policies on every table in public", async () => {
    const tablesWithoutRls = await db.query<{ relname: string }>(
      `select c.relname
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relkind in ('r', 'p')
          and not c.relrowsecurity
        order by c.relname`
    );
    expect(tablesWithoutRls.rows).toEqual([]);

    const policies = await db.query<{
      tablename: string;
      policyname: string;
    }>(
      `select tablename, policyname
         from pg_policies
        where schemaname = 'public'
        order by tablename, policyname`
    );
    expect(policies.rows).toEqual([]);
  });

  it("[security migration] indexes the scoped queries and restricts correction and Finish grants", async () => {
    const names = [
      "agreement_fields_company_value_idx", "agreements_completion_retry_idx", "agreements_copy_source_idx",
      "library_documents_active_folder_idx", "library_documents_active_workspace_idx",
      "revoked_signing_links_agreement_idx", "templates_folder_updated_idx",
    ];
    const indexes = await db.query(
      "select indexname from pg_indexes where schemaname = 'public' and indexname = any($1::text[]) order by indexname", [names],
    );
    expect(indexes.rows.map(({ indexname }) => indexname)).toEqual(names);
    const columns = await db.query(`select data_type, is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'agreements' and column_name = 'completion_retry_at'`);
    expect(columns.rows).toEqual([{ data_type: "timestamp with time zone", is_nullable: "YES" }]);
    const grants = await db.query(`select
      has_table_privilege('service_role', 'public.workspace_correction_usage', 'SELECT') as service_read,
      has_table_privilege('service_role', 'public.workspace_correction_usage', 'INSERT') as service_insert,
      has_table_privilege('service_role', 'public.workspace_correction_usage', 'UPDATE, DELETE, TRUNCATE') as service_mutate,
      has_table_privilege('anon', 'public.workspace_correction_usage', 'SELECT, INSERT') as anon_access,
      has_table_privilege('authenticated', 'public.workspace_correction_usage', 'SELECT, INSERT') as auth_access`);
    expect(grants.rows).toEqual([{
      service_read: true, service_insert: true, service_mutate: false, anon_access: false, auth_access: false,
    }]);
    const finish = await db.query(`select p.prosecdef, p.proconfig,
      has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
      has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'finish_signing_with_identity'`);
    expect(finish.rows).toEqual([expect.objectContaining({
      prosecdef: false, proconfig: expect.arrayContaining(['search_path=""']),
      anon_exec: false, auth_exec: false, service_exec: true,
    })]);
  });

  it("[B1 migration] adds three nullable evidence columns and keeps the new functions service-only", async () => {
    const columns = await db.query(`
      select table_name, column_name, data_type, is_nullable,
             has_column_privilege('anon', ('public.' || table_name)::regclass, column_name, 'SELECT') as anon_read,
             has_column_privilege('authenticated', ('public.' || table_name)::regclass, column_name, 'SELECT') as auth_read,
             has_column_privilege('service_role', ('public.' || table_name)::regclass, column_name, 'SELECT') as service_read
        from information_schema.columns where table_schema = 'public'
         and (table_name, column_name) in (('agreement_events', 'signature_adoption'),
           ('agreement_signers', 'drawn_adoption'), ('agreement_signing_drafts', 'drawn_adoption'))
       order by table_name
    `);
    expect(columns.rows).toEqual([
      ["agreement_events", "signature_adoption"], ["agreement_signers", "drawn_adoption"],
      ["agreement_signing_drafts", "drawn_adoption"],
    ].map(([table_name, column_name]) => ({
      table_name, column_name, data_type: "jsonb", is_nullable: "YES", anon_read: false, auth_read: false, service_read: true,
    })));
    const { rows } = await db.query(`
      select p.proname, p.prosecdef, p.proconfig,
             has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
             has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = any($1::text[])
       order by p.proname
    `, [[
      "reject_signed_adoption_change", "save_signing_adoption_draft", "valid_drawn_adoption",
      "valid_drawn_mark", "valid_signature_style",
    ]]);
    expect(rows.map(({ proname }) => proname)).toEqual([
      "reject_signed_adoption_change", "save_signing_adoption_draft", "valid_drawn_adoption",
      "valid_drawn_mark", "valid_signature_style",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ prosecdef: false, anon_exec: false, auth_exec: false, service_exec: true });
      expect(row.proconfig).toContain('search_path=""');
    }
  });

  it("revokes table, sequence, and function privileges from PUBLIC, anon, and authenticated", async () => {
    const tableGrants = await db.query<{
      table_name: string;
      grantee: string;
      privilege_type: string;
    }>(
      `select table_name, grantee, privilege_type
         from information_schema.role_table_grants
        where table_schema = 'public'
          and grantee in ('PUBLIC', 'anon', 'authenticated')
        order by table_name, grantee, privilege_type`
    );
    expect(tableGrants.rows).toEqual([]);

    const routineGrants = await db.query<{
      routine_name: string;
      grantee: string;
      privilege_type: string;
    }>(
      `select routine_name, grantee, privilege_type
         from information_schema.role_routine_grants
        where routine_schema = 'public'
          and grantee in ('PUBLIC', 'anon', 'authenticated')
        order by routine_name, grantee, privilege_type`
    );
    expect(routineGrants.rows).toEqual([]);

    const seqGrants = await db.query<{
      object_name: string;
      grantee: string;
      privilege_type: string;
    }>(
      `select object_name, grantee, privilege_type
         from information_schema.role_usage_grants
        where object_schema = 'public'
          and object_type = 'SEQUENCE'
          and grantee in ('PUBLIC', 'anon', 'authenticated')`
    );
    expect(seqGrants.rows).toEqual([]);
  });

  it("revokes Postgres's global EXECUTE default on new functions from PUBLIC", async () => {
    const { rows } = await db.query(`
      with creator as (
        select proowner as owner from pg_proc where oid = 'public.ensure_workspace(text,text)'::regprocedure
      ), defaults as (
        select coalesce(d.defaclacl, acldefault('f', creator.owner)) as acl
        from creator left join pg_default_acl d
          on d.defaclrole = creator.owner and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
      )
      select privileges.grantee from defaults, lateral aclexplode(defaults.acl) privileges
      where privilege_type = 'EXECUTE'
        and grantee in (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
    `);
    expect(rows).toEqual([]);
  });

  it("keeps the document bucket private and storage objects denied by RLS", async () => {
    const bucket = await db.query(`select id, public, file_size_limit::int from storage.buckets
      where id in ('agreement-documents', 'agreement-proofs') order by id`);
    expect(bucket.rows).toEqual([
      { id: "agreement-documents", public: false, file_size_limit: 25_000_000 },
      { id: "agreement-proofs", public: false, file_size_limit: null },
    ]);
    const tables = await db.query(`
      select relname, relrowsecurity from pg_class where oid in ('storage.buckets'::regclass, 'storage.objects'::regclass)
      order by relname
    `);
    expect(tables.rows).toEqual([
      { relname: "buckets", relrowsecurity: true }, { relname: "objects", relrowsecurity: true },
    ]);
    const policies = await db.query(`select policyname from pg_policies
      where schemaname = 'storage' and tablename in ('buckets', 'objects')`);
    expect(policies.rows).toEqual([]);
  });

  it("denies public execution of every public-schema function, including the outbox trigger", async () => {
    const { rows } = await db.query(`
      select p.proname, p.proconfig,
             has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
    `);
    expect(rows.map((row) => row.proname)).toEqual(expect.arrayContaining([
      "save_agreement_draft", "send_agreement", "queue_signing_email", "claim_signing_email", "finish_signing_email",
      "initialize_workspace_timezone", "lock_waiting_signer", "record_signer_activity", "save_signing_draft",
      "finish_signing", "finish_signing_with_identity", "finalize_agreement", "queue_agreement_update_email", "claim_agreement_email",
      "prepare_agreement_update_email",
      "generate_agreement_reference", "reject_agreement_reference_change", "set_agreement_event_actor", "read_agreement_events",
      "edit_library_folder", "save_filed_agreement_draft", "start_library_agreement", "move_filed_agreement",
      "detach_replaced_library_source", "start_template_agreement", "update_template_agreement_draft",
      "send_template_agreement", "record_template_send",
      "spend_mcp_render_budget", "register_mcp_document_render", "start_mcp_render_agreement",
      "save_markdown_template_version", "start_mcp_markdown_template_agreement",
    ]));
    for (const row of rows) {
      expect(row).toMatchObject({ anon_exec: false, auth_exec: false });
      expect(row.proconfig).toContain('search_path=""');
    }
  });

  it("keeps every view security_invoker and pins all security definer functions in public", async () => {
    const definerViews = await db.query<{ relname: string }>(
      `select c.relname
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relkind = 'v'
          and not coalesce(
            (select (opt = 'security_invoker=true')
               from unnest(coalesce(c.reloptions, array[]::text[])) as opt
              where opt like 'security_invoker=%'
              limit 1),
            false
          )`
    );
    expect(definerViews.rows).toEqual([]);

    const definerFns = await db.query<{ signature: string }>(
      `select p.oid::regprocedure::text as signature
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.prosecdef = true
        order by signature`
    );
    expect(definerFns.rows.map((r) => r.signature)).toEqual(
      PINNED_SECURITY_DEFINER_FUNCTIONS
    );
  });

  it("denies the publishable browser key every table read and RPC call with SQLSTATE 42501", async () => {
    loadTestEnvOnce();
    expect(Boolean(process.env.SUPABASE_PUBLISHABLE_KEY?.trim()), "Publishable key is required for deny-all probes").toBe(true);

    // First confirm the publishable key is admitted by the gateway (not 401 Invalid API key).
    const rootProbe = await probePostgrestWithPublishableKey("/", {
      method: "GET",
    });
    // The OpenAPI root answers 401 "Secret API key required" to any valid
    // non-secret key (observed 2026-12-03); an invalid key says "Invalid API key".
    expect(
      String(rootProbe.body?.message ?? ""),
      "Gateway rejected SUPABASE_PUBLISHABLE_KEY (stale/wrong key?)"
    ).not.toMatch(/invalid api key/i);

    const tables = await db.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'");
    for (const { tablename: table } of tables.rows) {
      const res = await probePostgrestWithPublishableKey(
        `/${table}?select=*&limit=1`,
        { method: "GET" }
      );
      // PostgREST maps Postgres 42501 for anon to HTTP 401 (or 403 for authenticated).
      // Checking status + SQLSTATE 42501 + message proves Postgres denied it (not Kong).
      expect([401, 403], `Table ${table} HTTP status`).toContain(res.status);
      expect(res.body?.code, `Table ${table} SQLSTATE`).toBe("42501");
      expect(String(res.body?.message ?? "")).toMatch(/permission denied/i);
    }

    // Call each RPC with its real argument names so PGRST202 (missing signature)
    // can never masquerade as a database permission refusal.
    const missing = "00000000-0000-4000-8000-000000000000";
    const actor = { p_agreement_id: missing, p_workspace_id: missing, p_member_id: missing };
    const signing = { p_agreement_id: missing, p_workspace_id: missing, p_signer_id: "missing" };
    const evidence = { p_ip: null, p_user_agent: null };
    const rpcProbes: Array<{
      name: string;
      args: Record<string, unknown>;
    }> = [
      {
        name: "ensure_workspace",
        args: { p_clerk_org_id: "org_probeDenial123" },
      },
      {
        name: "ensure_workspace",
        args: { p_clerk_org_id: "org_probeDenial123", p_created_by: "user_probeDenial123", p_signup_source: "signed" },
      },
      {
        name: "ensure_workspace_member",
        args: {
          p_workspace_id: "00000000-0000-4000-8000-000000000000",
          p_clerk_user_id: "user_probeDenial123",
        },
      },
      {
        name: "save_member_signature_style",
        args: {
          p_workspace_id: "00000000-0000-4000-8000-000000000000",
          p_clerk_user_id: "user_probeDenial123",
          p_style: "script",
        },
      },
      { name: "save_agreement_draft", args: { ...actor, p_revision: 0, p_draft: {}, p_ip: null, p_user_agent: null } },
      { name: "send_agreement", args: { ...actor, p_revision: 0, p_deliveries: [], p_ip: null, p_user_agent: null } },
      { name: "claim_signing_email", args: actor },
      { name: "erase_agreement", args: { ...actor, p_org_role: "org:admin", p_confirmed: true } },
      { name: "begin_workspace_erasure", args: {
        p_workspace_id: missing, p_member_id: missing, p_clerk_org_id: "org_probe", p_org_role: "org:admin",
      } },
      { name: "workspace_export_fingerprint", args: { p_workspace_id: missing } },
      { name: "record_workspace_final_export", args: { p_workspace_id: missing, p_member_id: missing, p_fingerprint: "probe" } },
      { name: "record_abuse_report", args: { p_agreement_id: missing, p_reason: "phishing", p_message: {} } },
      { name: "edit_library_folder", args: {
        p_workspace_id: missing, p_member_id: missing, p_operation: "rename", p_id: missing, p_parent_id: null, p_name: "Denied",
      } },
      { name: "save_filed_agreement_draft", args: { ...actor, ...evidence, p_revision: 0, p_draft: {}, p_folder_id: null } },
      { name: "start_library_agreement", args: {
        p_workspace_id: missing, p_member_id: missing, p_source_id: missing, p_version_id: missing,
        p_document_id: missing, p_draft: {}, ...evidence,
      } },
      { name: "move_filed_agreement", args: { ...actor, p_folder_id: null } },
      { name: "start_template_agreement", args: {
        p_workspace_id: missing, p_member_id: missing, p_template_id: missing, p_template_revision: 0,
        p_document_id: missing, p_replacement: false, p_folder_override: false, p_folder_id: null,
        p_draft: {}, p_values: [], ...evidence,
      } },
      { name: "update_template_agreement_draft", args: {
        ...actor, ...evidence, p_revision: 0, p_folder_override: false, p_folder_id: null, p_draft: {}, p_values: [],
      } },
      { name: "send_template_agreement", args: {
        ...actor, ...evidence, p_revision: 0, p_pdf_id: missing, p_byte_size: 1, p_sha256: "0".repeat(64),
        p_deliveries: [], p_deadline_days: 30, p_reminder_days: 3,
      } },
      { name: "generate_agreement_reference", args: {} },
      { name: "read_agreement_events", args: { p_workspace_id: missing, p_agreement_id: missing } },
      { name: "initialize_workspace_timezone", args: { p_workspace_id: missing, p_member_id: missing, p_timezone: "UTC" } },
      { name: "lock_waiting_signer", args: signing },
      { name: "record_signer_activity", args: { ...signing, ...evidence, p_kind: "opened" } },
      { name: "save_signing_draft", args: { ...signing, p_revision: 0, p_values: {}, p_style: null } },
      { name: "finish_signing", args: {
        ...signing, ...evidence, p_revision: 0, p_values: {}, p_finish_download_token_hash: "0".repeat(64),
      } },
      { name: "finish_signing_with_identity", args: {
        ...signing, ...evidence, p_revision: 0, p_values: {}, p_finish_download_token_hash: "0".repeat(64),
        p_drawn_signer_name: "Fixture",
      } },
      { name: "finalize_agreement", args: {
        p_workspace_id: missing, p_agreement_id: missing, p_sha256: "0".repeat(64), p_byte_size: 1,
      } },
      { name: "claim_agreement_email", args: { ...actor, p_invitations: false } },
      { name: "prepare_agreement_update_email", args: {
        p_workspace_id: missing, p_agreement_id: missing, p_receipt_id: missing, p_claim_token: missing,
        p_message: {}, p_download_token_hash: null,
      } },
      { name: "finish_signing_email", args: {
        ...actor, p_receipt_id: missing, p_claim_token: missing, p_result: "mailbox",
        p_provider_message_id: null, p_failure: null,
      } },
    ];

    for (const probe of rpcProbes) {
      const res = await probePostgrestWithPublishableKey(`/rpc/${probe.name}`, {
        method: "POST",
        body: JSON.stringify(probe.args),
      });
      expect(
        res.body?.code,
        `RPC ${probe.name} must not return PGRST202 (missing signature)`
      ).not.toBe("PGRST202");
      expect([401, 403], `RPC ${probe.name} HTTP status`).toContain(res.status);
      expect(res.body?.code, `RPC ${probe.name} SQLSTATE`).toBe("42501");
      expect(String(res.body?.message ?? "")).toMatch(/permission denied/i);
    }
  });
});
