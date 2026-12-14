alter table public.templates
  add column format text not null default 'pdf',
  alter column language drop not null,
  alter column file_name drop not null,
  alter column page_count drop not null,
  alter column byte_size drop not null,
  alter column sha256 drop not null,
  add constraint templates_format_check check (
    (format = 'pdf' and language is not null and file_name is not null and page_count is not null
      and byte_size is not null and sha256 is not null)
    or (format = 'markdown' and revision between 1 and 50 and language is null and file_name is null
      and original_name is null and page_count is null and byte_size is null and sha256 is null)
  ),
  add unique (workspace_id, id);

create table public.markdown_template_versions (
  workspace_id uuid not null,
  template_id uuid not null,
  version integer not null check (version between 1 and 50),
  author_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 255),
  source bytea not null check (octet_length(source) between 1 and 102400),
  definition jsonb not null check (jsonb_typeof(definition) = 'object'),
  warnings jsonb not null check (jsonb_typeof(warnings) = 'array'),
  created_at timestamptz not null,
  primary key (workspace_id, template_id, version),
  foreign key (workspace_id, template_id) references public.templates(workspace_id, id) on delete cascade,
  foreign key (workspace_id, author_id) references public.workspace_members(workspace_id, id) on delete cascade
);

-- Keep the retry key after template deletion without retaining any source or parser output.
create table public.markdown_template_save_requests (
  workspace_id uuid not null,
  member_id uuid not null,
  request_id uuid not null,
  template_id uuid not null,
  version integer not null check (version between 1 and 50),
  intent_hash text not null check (intent_hash ~ '^[0-9a-f]{64}$'),
  primary key (workspace_id, member_id, request_id),
  foreign key (workspace_id, member_id) references public.workspace_members(workspace_id, id) on delete cascade
);

alter table public.markdown_template_versions enable row level security;
alter table public.markdown_template_save_requests enable row level security;
revoke all on public.markdown_template_versions, public.markdown_template_save_requests from public, anon, authenticated, service_role;
grant select on public.markdown_template_versions, public.markdown_template_save_requests to service_role;

create function public.save_markdown_template_version(
  p_workspace_id uuid, p_member_id uuid, p_edit_all boolean, p_author_name text,
  p_template_id uuid, p_request_id uuid, p_intent_hash text, p_name text,
  p_source bytea, p_definition jsonb, p_warnings jsonb
) returns public.markdown_template_versions
language plpgsql security definer set search_path = '' as $$
declare
  v_template public.templates;
  v_version public.markdown_template_versions;
  v_receipt public.markdown_template_save_requests;
  v_now timestamptz;
begin
  -- Serialize retries across template IDs and take the workspace lock before the template lock.
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found or not exists (
    select 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.id = p_member_id
  ) then raise exception 'template_not_found' using errcode = 'PT404'; end if;

  select * into v_receipt from public.markdown_template_save_requests
    where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id;
  if found then
    if v_receipt.intent_hash is distinct from p_intent_hash then
      raise exception 'request_conflict' using errcode = 'PT409';
    end if;
    select * into v_version from public.markdown_template_versions
      where workspace_id = p_workspace_id and template_id = v_receipt.template_id and version = v_receipt.version;
    if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
    return v_version;
  end if;

  if p_template_id is null then
    v_now := clock_timestamp();
    insert into public.templates (id, workspace_id, author_id, author_name, editor_name, name,
      format, definition, revision, created_at, updated_at)
    values (gen_random_uuid(), p_workspace_id, p_member_id, p_author_name, p_author_name, p_name,
      'markdown', p_definition, 1, v_now, v_now) returning * into v_template;
  else
    select * into v_template from public.templates
      where workspace_id = p_workspace_id and id = p_template_id for update;
    if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
    if v_template.format <> 'markdown' then raise exception 'template_not_markdown' using errcode = 'PT400'; end if;
    if v_template.author_id <> p_member_id and p_edit_all is not true then
      raise exception 'template_not_found' using errcode = 'PT404';
    end if;
    if v_template.revision >= 50 then raise exception 'template_version_limit' using errcode = 'PT409'; end if;
    v_now := clock_timestamp();
    update public.templates set name = p_name, editor_name = p_author_name, definition = p_definition,
      revision = revision + 1, updated_at = v_now
      where workspace_id = p_workspace_id and id = p_template_id returning * into v_template;
  end if;

  insert into public.markdown_template_versions (
    workspace_id, template_id, version, author_id, name, source, definition, warnings, created_at
  ) values (
    p_workspace_id, v_template.id, v_template.revision, p_member_id,
    p_name, p_source, p_definition, p_warnings, v_now
  ) returning * into v_version;
  insert into public.markdown_template_save_requests (workspace_id, member_id, request_id, template_id, version, intent_hash)
    values (p_workspace_id, p_member_id, p_request_id, v_template.id, v_template.revision, p_intent_hash);
  return v_version;
end;
$$;

-- Use the rendered-draft transaction, adding template provenance so the usual
-- Send trigger records usage. The draft keeps its own copy of the populated PDF.
create function public.start_mcp_markdown_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_request_id uuid, p_intent_hash text,
  p_document jsonb, p_draft jsonb, p_ip inet, p_user_agent text,
  p_template_id uuid, p_template_version integer
) returns public.agreements
language plpgsql security invoker set search_path = '' as $$
declare
  v_revision integer;
  v_draft public.agreements;
begin
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
  if exists (select 1 from public.mcp_send_requests
    where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id
  ) then raise exception 'mcp_request_exists' using errcode = 'PT409'; end if;
  select revision into v_revision from public.templates
    where workspace_id = p_workspace_id and id = p_template_id and format = 'markdown' for share;
  if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
  if v_revision is distinct from p_template_version then raise exception 'stale_draft' using errcode = 'PT409'; end if;

  v_draft := public.start_mcp_render_agreement(p_workspace_id, p_member_id, p_request_id, p_intent_hash,
    p_document, p_draft, p_ip, p_user_agent);
  update public.agreements set source_template_id = p_template_id
    where workspace_id = p_workspace_id and sender_id = p_member_id and id = v_draft.id returning * into v_draft;
  return v_draft;
end;
$$;

revoke all on function public.save_markdown_template_version(uuid, uuid, boolean, text, uuid, uuid, text, text, bytea, jsonb, jsonb),
  public.start_mcp_markdown_template_agreement(uuid, uuid, uuid, text, jsonb, jsonb, inet, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.save_markdown_template_version(uuid, uuid, boolean, text, uuid, uuid, text, text, bytea, jsonb, jsonb),
  public.start_mcp_markdown_template_agreement(uuid, uuid, uuid, text, jsonb, jsonb, inet, text, uuid, integer)
  to service_role;
