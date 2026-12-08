alter table public.workspaces add column created_by_clerk_user_id text;

-- Retain only a creator hash and count when a workspace closes, so closing
-- and creating another workspace cannot reset the provisioning allowance.
create table public.workspace_creation_usage (
  creator_hash bytea primary key,
  created_count integer not null check (created_count between 1 and 3)
);
alter table public.workspace_creation_usage enable row level security;
revoke all on public.workspace_creation_usage from public, anon, authenticated, service_role;
grant select, insert, update on public.workspace_creation_usage to service_role;

drop function public.ensure_workspace(text);
create function public.ensure_workspace(p_clerk_org_id text, p_created_by text default null)
returns public.workspaces language plpgsql security invoker set search_path = '' as $$
declare
  v_workspace public.workspaces;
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
      where u.created_count < 3;
    if not found then raise exception 'workspace_creation_limit' using errcode = 'PT429'; end if;
  end if;
  insert into public.workspaces (clerk_org_id, created_by_clerk_user_id)
    values (p_clerk_org_id, p_created_by) returning * into v_workspace;
  return v_workspace;
end;
$$;

revoke all on function public.ensure_workspace(text,text) from public, anon, authenticated;
grant execute on function public.ensure_workspace(text,text) to service_role;
