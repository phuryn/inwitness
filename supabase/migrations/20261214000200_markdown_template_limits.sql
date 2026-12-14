-- Callers hold the workspace row lock while checking and recording starts.
create or replace function public.assert_daily_document_upload_allowed(p_workspace_id uuid, p_day date)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_limit integer;
begin
  select coalesce(l.daily_upload_limit, d.daily_upload_limit) into strict v_limit
    from public.agreement_limit_defaults d
    left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;
  if (select count(*) from public.document_upload_usage u
       where u.workspace_id = p_workspace_id and u.utc_day = p_day) >= v_limit then
    raise exception 'daily_upload_limit' using errcode = 'PT429';
  end if;
end;
$$;
revoke all on function public.assert_daily_document_upload_allowed(uuid, date) from public, anon, authenticated, service_role;

-- Template page previews use the same storage check without reserving an upload start.
create or replace function public.assert_document_storage_allowed(p_workspace_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_limit bigint;
  v_prefix text := p_workspace_id::text || '/';
begin
  select coalesce(l.document_storage_limit_bytes, d.document_storage_limit_bytes) into strict v_limit
    from public.agreement_limit_defaults d
    left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;
  if (
    select coalesce(sum(case when o.metadata ->> 'size' ~ '^[0-9]+$'
                            then (o.metadata ->> 'size')::numeric else 0 end), 0)
      from storage.objects o
     where o.bucket_id in ('agreement-documents', 'agreement-proofs')
       and o.name like v_prefix || '%'
  ) >= v_limit then
    raise exception 'document_storage_limit' using errcode = 'PT429';
  end if;
end;
$$;
revoke all on function public.assert_document_storage_allowed(uuid) from public, anon, authenticated;
grant execute on function public.assert_document_storage_allowed(uuid) to service_role;

-- A null upload ID checks both allowances without spending a start.
create or replace function public.admit_document_upload(p_workspace_id uuid, p_upload_id uuid, p_conversion_slot integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_day date;
  v_conversion_limit integer;
  v_used boolean;
begin
  if p_conversion_slot is null or p_conversion_slot < 0 or (p_upload_id is null and p_conversion_slot > 0) then
    raise exception 'invalid_conversion_slot' using errcode = 'PT400';
  end if;
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_day := (clock_timestamp() at time zone 'UTC')::date;
  select coalesce(l.word_conversion_limit, d.word_conversion_limit)
    into strict v_conversion_limit
    from public.agreement_limit_defaults d
    left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;

  if p_conversion_slot > 0 then
    if p_conversion_slot > v_conversion_limit then
      raise exception 'word_conversion_limit' using errcode = 'PT429';
    end if;
    -- The first conversion on the upload's UTC day uses its existing start.
    select u.conversion_started into v_used from public.document_upload_usage u
     where u.workspace_id = p_workspace_id and u.utc_day = v_day and u.upload_id = p_upload_id;
    if found and not v_used then
      update public.document_upload_usage u set conversion_started = true
       where u.workspace_id = p_workspace_id and u.utc_day = v_day and u.upload_id = p_upload_id;
      return;
    end if;
  end if;

  perform public.assert_daily_document_upload_allowed(p_workspace_id, v_day);
  if p_conversion_slot = 0 then
    perform public.assert_document_storage_allowed(p_workspace_id);
  end if;
  if p_upload_id is not null then
    insert into public.document_upload_usage (workspace_id, utc_day, upload_id, conversion_started)
    values (p_workspace_id, v_day, case when v_used then gen_random_uuid() else p_upload_id end, p_conversion_slot > 0);
  end if;
end;
$$;

create or replace function public.save_markdown_template_version(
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
  v_day date;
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
    if (select count(*) from public.templates where workspace_id = p_workspace_id and format = 'markdown') >= 500 then
      raise exception 'template_limit' using errcode = 'PT409';
    end if;
  else
    select * into v_template from public.templates
      where workspace_id = p_workspace_id and id = p_template_id for update;
    if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
    if v_template.format <> 'markdown' then raise exception 'template_not_markdown' using errcode = 'PT400'; end if;
    if v_template.author_id <> p_member_id and p_edit_all is not true then
      raise exception 'template_not_found' using errcode = 'PT404';
    end if;
    if v_template.revision >= 50 then raise exception 'template_version_limit' using errcode = 'PT409'; end if;
  end if;

  -- The workspace lock is also held by document upload admission.
  v_now := clock_timestamp();
  v_day := (v_now at time zone 'UTC')::date;
  perform public.assert_daily_document_upload_allowed(p_workspace_id, v_day);
  insert into public.document_upload_usage (workspace_id, utc_day, upload_id, conversion_started)
  values (p_workspace_id, v_day, gen_random_uuid(), false);

  if p_template_id is null then
    insert into public.templates (id, workspace_id, author_id, author_name, editor_name, name,
      format, definition, revision, created_at, updated_at)
    values (gen_random_uuid(), p_workspace_id, p_member_id, p_author_name, p_author_name, p_name,
      'markdown', p_definition, 1, v_now, v_now) returning * into v_template;
  else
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
