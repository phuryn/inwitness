-- Stage B1: workspaces and workspace_members
-- RLS is enabled with zero policies (deny-all for anon/authenticated).
-- Only the app server's secret key (service_role) accesses these tables and functions.

-- 1. Tables

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  clerk_org_id text not null unique,
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(),
  constraint workspaces_clerk_org_id_format
    check (clerk_org_id ~ '^org_[A-Za-z0-9]+$'),
  constraint workspaces_timezone_nonempty
    check (length(trim(timezone)) > 0)
);

create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  clerk_user_id text not null,
  saved_signature_style text,
  saved_signature_picked_at timestamptz,
  add_self_as_signer_by_default boolean not null default true,
  created_at timestamptz not null default now(),
  constraint workspace_members_workspace_user_unique
    unique (workspace_id, clerk_user_id),
  constraint workspace_members_clerk_user_id_format
    check (clerk_user_id ~ '^user_[A-Za-z0-9]+$'),
  constraint workspace_members_signature_style_valid
    check (saved_signature_style is null or saved_signature_style in ('script', 'serif', 'print')),
  constraint workspace_members_signature_picked_at_consistent
    check (saved_signature_style is not null or saved_signature_picked_at is null)
);

-- 2. Row-level security: enabled, zero policies (deny-all backstop)

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;

-- 3. Revoke grants and default privileges (including global EXECUTE on functions from PUBLIC)

revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on tables from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from public, anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

grant select, insert, update, delete on public.workspaces to service_role;
grant select, insert, update, delete on public.workspace_members to service_role;

-- 4. Idempotent workspace and member functions (security invoker, empty search_path)

create or replace function public.ensure_workspace(p_clerk_org_id text)
returns public.workspaces
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace public.workspaces;
begin
  if p_clerk_org_id is null or p_clerk_org_id !~ '^org_[A-Za-z0-9]+$' then
    raise exception 'invalid_clerk_org_id' using errcode = 'PT400';
  end if;

  insert into public.workspaces (clerk_org_id)
  values (p_clerk_org_id)
  on conflict (clerk_org_id) do nothing;

  select *
    into strict v_workspace
    from public.workspaces
   where clerk_org_id = p_clerk_org_id;

  return v_workspace;
end;
$$;

revoke all on function public.ensure_workspace(text) from public, anon, authenticated;
grant execute on function public.ensure_workspace(text) to service_role;

create or replace function public.ensure_workspace_member(
  p_workspace_id uuid,
  p_clerk_user_id text
)
returns public.workspace_members
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_member public.workspace_members;
begin
  if p_workspace_id is null then
    raise exception 'workspace_not_found' using errcode = 'PT404';
  end if;

  if p_clerk_user_id is null or p_clerk_user_id !~ '^user_[A-Za-z0-9]+$' then
    raise exception 'invalid_clerk_user_id' using errcode = 'PT400';
  end if;

  if not exists (
    select 1 from public.workspaces w where w.id = p_workspace_id
  ) then
    raise exception 'workspace_not_found' using errcode = 'PT404';
  end if;

  insert into public.workspace_members (workspace_id, clerk_user_id)
  values (p_workspace_id, p_clerk_user_id)
  on conflict (workspace_id, clerk_user_id) do nothing;

  select *
    into strict v_member
    from public.workspace_members
   where workspace_id = p_workspace_id
     and clerk_user_id = p_clerk_user_id;

  return v_member;
end;
$$;

revoke all on function public.ensure_workspace_member(uuid, text) from public, anon, authenticated;
grant execute on function public.ensure_workspace_member(uuid, text) to service_role;

create or replace function public.save_member_signature_style(
  p_workspace_id uuid,
  p_clerk_user_id text,
  p_style text
)
returns public.workspace_members
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_member public.workspace_members;
begin
  if p_workspace_id is null then
    raise exception 'workspace_not_found' using errcode = 'PT404';
  end if;

  if p_clerk_user_id is null or p_clerk_user_id !~ '^user_[A-Za-z0-9]+$' then
    raise exception 'invalid_clerk_user_id' using errcode = 'PT400';
  end if;

  if p_style is null or p_style not in ('script', 'serif', 'print') then
    raise exception 'invalid_signature_style' using errcode = 'PT400';
  end if;

  if not exists (
    select 1 from public.workspaces w where w.id = p_workspace_id
  ) then
    raise exception 'workspace_not_found' using errcode = 'PT404';
  end if;

  insert into public.workspace_members (
    workspace_id,
    clerk_user_id,
    saved_signature_style,
    saved_signature_picked_at
  )
  values (p_workspace_id, p_clerk_user_id, p_style, now())
  on conflict (workspace_id, clerk_user_id)
  do update set
    saved_signature_style = excluded.saved_signature_style,
    saved_signature_picked_at = now()
  returning * into strict v_member;

  return v_member;
end;
$$;

revoke all on function public.save_member_signature_style(uuid, text, text) from public, anon, authenticated;
grant execute on function public.save_member_signature_style(uuid, text, text) to service_role;
