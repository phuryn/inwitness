create table public.signup_source_counts (
  day date not null,
  source text collate "C" not null check (source ~ '^[a-z0-9][a-z0-9.-]{0,47}$' and source !~ '^[0-9.-]+$'),
  count bigint not null check (count > 0),
  primary key (day, source)
);
alter table public.signup_source_counts enable row level security;
revoke all on public.signup_source_counts from public, anon, authenticated, service_role;
grant select, insert, update on public.signup_source_counts to service_role;

create function public.ensure_workspace(p_clerk_org_id text, p_created_by text, p_signup_source text)
returns public.workspaces language plpgsql security invoker set search_path = '' as $$
declare
  v_workspace public.workspaces;
  v_created_count integer := 1;
  v_source text := lower(btrim(p_signup_source) collate "C");
begin
  if p_clerk_org_id is null or p_clerk_org_id !~ '^org_[A-Za-z0-9]+$' then
    raise exception 'invalid_clerk_org_id' using errcode = 'PT400';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_clerk_org_id, 0));
  if exists (select 1 from public.erasure_jobs j where j.clerk_org_hash = encode(sha256(convert_to(p_clerk_org_id, 'UTF8')), 'hex')) then
    raise exception 'workspace_closing' using errcode = 'PT410';
  end if;
  select * into v_workspace from public.workspaces where clerk_org_id = p_clerk_org_id;
  if found then return v_workspace; end if;
  if p_created_by is not null then
    insert into public.workspace_creation_usage as u (creator_hash, created_count)
      values (sha256(convert_to(p_created_by, 'UTF8')), 1)
      on conflict (creator_hash) do update set created_count = u.created_count + 1
      where u.created_count < 3
      returning created_count into v_created_count;
    if not found then raise exception 'workspace_creation_limit' using errcode = 'PT429'; end if;
  end if;
  insert into public.workspaces (clerk_org_id, created_by_clerk_user_id)
    values (p_clerk_org_id, p_created_by) returning * into v_workspace;

  -- The existing creator allowance also identifies a recorded first workspace.
  -- A null source means an older caller supplies no attribution.
  if p_signup_source is not null and v_created_count = 1 then
    if v_source collate "C" !~ '^[a-z0-9][a-z0-9.-]{0,47}$' or v_source collate "C" ~ '^[0-9.-]+$' then
      v_source := 'direct';
    end if;
    insert into public.signup_source_counts as s (day, source, count)
      values ((now() at time zone 'Europe/Warsaw')::date, v_source, 1)
      on conflict (day, source) do update set count = s.count + 1;
  end if;
  return v_workspace;
end;
$$;

revoke all on function public.ensure_workspace(text,text,text) from public, anon, authenticated;
grant execute on function public.ensure_workspace(text,text,text) to service_role;

-- Preserve the existing signature for callers during the migration/deploy window.
create or replace function public.ensure_workspace(p_clerk_org_id text, p_created_by text default null)
returns public.workspaces language sql security invoker set search_path = '' as $$
  select public.ensure_workspace(p_clerk_org_id, p_created_by, null::text);
$$;

revoke all on function public.ensure_workspace(text,text) from public, anon, authenticated;
grant execute on function public.ensure_workspace(text,text) to service_role;
