drop function public.spend_mcp_render_budget(uuid, integer);

create function public.spend_mcp_render_budget(p_workspace_id uuid, p_bucket_key text, p_limit integer)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_window constant interval := interval '10 minutes';
  v_now timestamptz;
  v_oldest timestamptz;
  v_count bigint;
begin
  if p_bucket_key is null or p_bucket_key !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_bucket_key' using errcode = 'PT400';
  end if;
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_now := clock_timestamp();
  -- Preserve the current window when a workspace first uses its opaque key.
  update public.mcp_budgets b set bucket_key = p_bucket_key
    where b.scope = 'render' and b.bucket_key = p_workspace_id::text;
  select min(b.minute), coalesce(sum(b.calls), 0) into v_oldest, v_count
    from public.mcp_budgets b where b.scope = 'render' and b.bucket_key = p_bucket_key
      and b.minute > v_now - v_window;
  if v_count >= p_limit then
    return greatest(1, ceil(extract(epoch from v_oldest + v_window - v_now))::integer);
  end if;
  insert into public.mcp_budgets as b (scope, bucket_key, minute, calls)
  values ('render', p_bucket_key, v_now, 1)
  on conflict (scope, bucket_key, minute) do update set calls = b.calls + 1;
  return 0;
end;
$$;

revoke all on function public.spend_mcp_render_budget(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.spend_mcp_render_budget(uuid, text, integer) to service_role;

-- A null upload ID checks both allowances without spending a start.
create or replace function public.admit_document_upload(p_workspace_id uuid, p_upload_id uuid, p_conversion_slot integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_day date;
  v_upload_limit integer;
  v_storage_limit bigint;
  v_conversion_limit integer;
  v_used boolean;
  v_prefix text := p_workspace_id::text || '/';
begin
  if p_conversion_slot is null or p_conversion_slot < 0 or (p_upload_id is null and p_conversion_slot > 0) then
    raise exception 'invalid_conversion_slot' using errcode = 'PT400';
  end if;
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_day := (clock_timestamp() at time zone 'UTC')::date;
  select coalesce(l.daily_upload_limit, d.daily_upload_limit),
         coalesce(l.document_storage_limit_bytes, d.document_storage_limit_bytes),
         coalesce(l.word_conversion_limit, d.word_conversion_limit)
    into strict v_upload_limit, v_storage_limit, v_conversion_limit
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

  if (select count(*) from public.document_upload_usage u
       where u.workspace_id = p_workspace_id and u.utc_day = v_day) >= v_upload_limit then
    raise exception 'daily_upload_limit' using errcode = 'PT429';
  end if;
  if p_conversion_slot = 0 and (
    select coalesce(sum(case when o.metadata ->> 'size' ~ '^[0-9]+$'
                            then (o.metadata ->> 'size')::numeric else 0 end), 0)
      from storage.objects o
     where o.bucket_id in ('agreement-documents', 'agreement-proofs')
       and o.name like v_prefix || '%'
  ) >= v_storage_limit then
    raise exception 'document_storage_limit' using errcode = 'PT429';
  end if;
  if p_upload_id is not null then
    insert into public.document_upload_usage (workspace_id, utc_day, upload_id, conversion_started)
    values (p_workspace_id, v_day, case when v_used then gen_random_uuid() else p_upload_id end, p_conversion_slot > 0);
  end if;
end;
$$;
