alter table public.workspaces
  add column if not exists timezone_initialized_at timestamptz;

alter table public.agreement_signers
  add column if not exists signed_at timestamptz,
  add column if not exists adopted_style text check (adopted_style in ('script', 'serif', 'print'));

alter table public.agreement_signers drop constraint if exists agreement_signers_signature_consistent;
alter table public.agreement_signers add constraint agreement_signers_signature_consistent
  check ((signed_at is null) = (adopted_style is null));

alter table public.agreement_fields
  add column if not exists value jsonb,
  add column if not exists filled_at timestamptz;

alter table public.agreement_fields drop constraint if exists agreement_fields_value_consistent;
alter table public.agreement_fields add constraint agreement_fields_value_consistent check (
  (value is null) = (filled_at is null)
  and (value is null or jsonb_typeof(value) = case when type = 'checkbox' then 'boolean' else 'string' end)
);

alter table public.agreements
  add column if not exists completion_event_id uuid,
  add column if not exists completion_started_at timestamptz,
  add column if not exists completed_at timestamptz,
  add column if not exists signed_pdf_sha256 text check (signed_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists signed_pdf_byte_size integer check (signed_pdf_byte_size > 0),
  add column if not exists finish_download_token_hash text check (finish_download_token_hash ~ '^[0-9a-f]{64}$'),
  add column if not exists finish_download_expires_at timestamptz;

alter table public.agreements drop constraint if exists agreements_completion_event_fkey;
alter table public.agreements add constraint agreements_completion_event_fkey
  foreign key (workspace_id, id, completion_event_id)
    references public.agreement_events (workspace_id, agreement_id, id) deferrable initially deferred;

alter table public.agreements drop constraint if exists agreements_completion_fields_consistent;
alter table public.agreements add constraint agreements_completion_fields_consistent check (
  (completion_event_id is null) = (completion_started_at is null)
  and (completion_event_id is null) = (finish_download_token_hash is null)
  and (completed_at is null) = (signed_pdf_sha256 is null)
  and (completed_at is null) = (signed_pdf_byte_size is null)
  and (completed_at is null) = (finish_download_expires_at is null)
  and (status = 'completed') = (completed_at is not null)
  and (completed_at is null or completion_event_id is not null)
);

create unique index if not exists agreements_finish_download_token_idx
  on public.agreements (finish_download_token_hash) where finish_download_token_hash is not null;

create index if not exists agreements_pending_completion_idx
  on public.agreements (completion_started_at) where status = 'waiting' and completion_started_at is not null;

create unique index if not exists agreement_events_signer_lifecycle_once_idx
  on public.agreement_events (workspace_id, agreement_id, signer_id, kind)
  where kind in ('opened', 'consented', 'signed');

create table if not exists public.agreement_signing_drafts (
  workspace_id uuid not null,
  agreement_id uuid not null,
  signer_id text not null,
  revision integer not null check (revision > 0),
  field_values jsonb not null check (jsonb_typeof(field_values) = 'object'),
  adopted_style text check (adopted_style in ('script', 'serif', 'print')),
  primary key (workspace_id, agreement_id, signer_id),
  foreign key (workspace_id, agreement_id, signer_id)
    references public.agreement_signers (workspace_id, agreement_id, id) on delete cascade
);

alter table public.agreement_signing_drafts enable row level security;
revoke all on public.agreement_signing_drafts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.agreement_signing_drafts to service_role;
grant update (value, filled_at) on public.agreement_fields to service_role;

create or replace function public.initialize_workspace_timezone(
  p_workspace_id uuid, p_member_id uuid, p_timezone text
)
returns text
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_timezone text;
begin
  if not exists (
    select 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.id = p_member_id
  ) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_timezone) then
    raise exception 'invalid_timezone' using errcode = 'PT400';
  end if;

  update public.workspaces w set timezone = p_timezone, timezone_initialized_at = clock_timestamp()
   where w.id = p_workspace_id and w.timezone = 'UTC' and w.timezone_initialized_at is null
   returning w.timezone into v_timezone;
  if not found then
    select w.timezone into strict v_timezone from public.workspaces w where w.id = p_workspace_id;
  end if;
  return v_timezone;
end;
$$;

-- Callers pass the identities resolved by requireSigner or member authorization.
-- Signing mutations lock the agreement first, in the same order as Send and completion.
create or replace function public.lock_waiting_signer(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text
)
returns public.agreement_signers
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_status text;
  v_signer public.agreement_signers;
begin
  select a.status into v_status from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for update;
  if not found or v_status = 'draft' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if v_status <> 'waiting' then
    raise exception 'agreement_closed' using errcode = 'PT410';
  end if;
  return v_signer;
end;
$$;

create or replace function public.record_signer_activity(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_kind text,
  p_ip inet, p_user_agent text
)
returns void
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if p_kind is null or p_kind not in ('opened', 'consented') then
    raise exception 'invalid_signer_activity' using errcode = 'PT400';
  end if;
  if v_signer.signed_at is not null then
    return;
  end if;
  if p_kind = 'consented' and not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.kind = 'opened'
  ) then
    raise exception 'signer_has_not_opened' using errcode = 'PT409';
  end if;

  insert into public.agreement_events (workspace_id, agreement_id, signer_id, kind, at, ip, user_agent)
  values (p_workspace_id, p_agreement_id, p_signer_id, p_kind, clock_timestamp(), p_ip, p_user_agent)
  on conflict (workspace_id, agreement_id, signer_id, kind)
    where kind in ('opened', 'consented', 'signed') do nothing;
end;
$$;

create or replace function public.save_signing_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_style text
)
returns public.agreement_signing_drafts
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_draft public.agreement_signing_drafts;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.signed_at is not null then
    raise exception 'signer_already_signed' using errcode = 'PT409';
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.kind = 'consented'
  ) then
    raise exception 'signer_has_not_consented' using errcode = 'PT409';
  end if;
  if jsonb_typeof(p_values) is distinct from 'object'
     or (p_style is not null and p_style not in ('script', 'serif', 'print')) then
    raise exception 'invalid_signing_draft' using errcode = 'PT400';
  end if;
  if exists (
    select 1 from jsonb_each(p_values) as v(key, value)
    left join public.agreement_fields f on f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
      and f.signer_id = p_signer_id and f.id = v.key
    where f.id is null or f.type in ('signature', 'initials', 'full_name', 'email', 'date_signed')
       or jsonb_typeof(v.value) <> case when f.type = 'checkbox' then 'boolean' else 'string' end
  ) then
    raise exception 'invalid_signing_draft' using errcode = 'PT400';
  end if;

  select d.* into v_draft from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  if coalesce(v_draft.revision, 0) is distinct from p_revision then
    raise exception 'stale_signing_draft' using errcode = 'PT409';
  end if;
  insert into public.agreement_signing_drafts (workspace_id, agreement_id, signer_id, revision, field_values, adopted_style)
  values (p_workspace_id, p_agreement_id, p_signer_id, p_revision + 1, p_values, p_style)
  on conflict (workspace_id, agreement_id, signer_id) do update
    set revision = excluded.revision, field_values = excluded.field_values, adopted_style = excluded.adopted_style
  returning * into v_draft;
  return v_draft;
end;
$$;

-- Node validates field content and computes the automatic values. The revision
-- fence ties that validation to the draft that is committed inside this lock.
create or replace function public.finish_signing(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text
)
returns table (signed_at timestamptz, needs_completion boolean)
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_draft public.agreement_signing_drafts;
  v_signed_at timestamptz;
  v_event_id uuid;
  v_last boolean;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.signed_at is not null then
    return query select v_signer.signed_at, false;
    return;
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.kind = 'consented'
  ) then
    raise exception 'signer_has_not_consented' using errcode = 'PT409';
  end if;
  select d.* into v_draft from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  if coalesce(v_draft.revision, 0) is distinct from p_revision then
    raise exception 'stale_signing_draft' using errcode = 'PT409';
  end if;
  if v_draft.adopted_style is null or jsonb_typeof(p_values) is distinct from 'object'
     or p_finish_download_token_hash is null or p_finish_download_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_finish' using errcode = 'PT400';
  end if;
  if exists (
    select 1 from jsonb_each(p_values) as v(key, value)
    left join public.agreement_fields f on f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
      and f.signer_id = p_signer_id and f.id = v.key
    where f.id is null or jsonb_typeof(v.value) <> case when f.type = 'checkbox' then 'boolean' else 'string' end
  ) or exists (
    select 1 from public.agreement_fields f
     where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id and f.signer_id = p_signer_id
       and ((f.required and (not (p_values ? f.id) or btrim(p_values ->> f.id) = ''
                            or (f.type = 'checkbox' and p_values -> f.id = 'false'::jsonb)))
            or (f.type in ('company', 'job_title', 'date', 'text', 'checkbox')
                and (p_values -> f.id) is distinct from (v_draft.field_values -> f.id)))
  ) then
    raise exception 'invalid_finish' using errcode = 'PT400';
  end if;

  v_signed_at := clock_timestamp();
  update public.agreement_fields f set value = p_values -> f.id, filled_at = v_signed_at
   where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
     and f.signer_id = p_signer_id and p_values ? f.id;
  update public.agreement_signers s set signed_at = v_signed_at, adopted_style = v_draft.adopted_style
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  delete from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  insert into public.agreement_events (workspace_id, agreement_id, signer_id, kind, at, ip, user_agent)
  values (p_workspace_id, p_agreement_id, p_signer_id, 'signed', v_signed_at, p_ip, p_user_agent)
  returning id into v_event_id;

  select not exists (
    select 1 from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.signed_at is null
  ) into v_last;
  if v_last then
    update public.agreements a
       set completion_event_id = v_event_id, completion_started_at = v_signed_at,
           finish_download_token_hash = p_finish_download_token_hash
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id;
  end if;
  return query select v_signed_at, v_last;
end;
$$;

-- The caller has already written or recovered the immutable Storage object.
-- Publication and the completed event commit together, with the final signer's evidence.
create or replace function public.finalize_agreement(
  p_workspace_id uuid, p_agreement_id uuid, p_sha256 text, p_byte_size integer
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_byte_size is null or p_byte_size <= 0 then
    raise exception 'invalid_signed_pdf' using errcode = 'PT400';
  end if;
  if v_agreement.status = 'completed' then
    if v_agreement.signed_pdf_sha256 <> p_sha256 or v_agreement.signed_pdf_byte_size <> p_byte_size then
      raise exception 'signed_pdf_mismatch' using errcode = 'PT409';
    end if;
    return v_agreement;
  end if;
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is null then
    raise exception 'agreement_not_ready_to_complete' using errcode = 'PT409';
  end if;

  update public.agreements a
     set status = 'completed', completed_at = clock_timestamp(), signed_pdf_sha256 = p_sha256,
         signed_pdf_byte_size = p_byte_size, finish_download_expires_at = clock_timestamp() + interval '15 minutes'
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id returning a.* into v_agreement;
  insert into public.agreement_events (workspace_id, agreement_id, kind, at, ip, user_agent)
  select e.workspace_id, e.agreement_id, 'completed', v_agreement.completed_at, e.ip, e.user_agent
    from public.agreement_events e
   where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id and e.id = v_agreement.completion_event_id;
  return v_agreement;
end;
$$;

revoke all on function public.initialize_workspace_timezone(uuid, uuid, text),
  public.lock_waiting_signer(uuid, uuid, text),
  public.record_signer_activity(uuid, uuid, text, text, inet, text),
  public.save_signing_draft(uuid, uuid, text, integer, jsonb, text),
  public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text),
  public.finalize_agreement(uuid, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.initialize_workspace_timezone(uuid, uuid, text),
  public.lock_waiting_signer(uuid, uuid, text),
  public.record_signer_activity(uuid, uuid, text, text, inet, text),
  public.save_signing_draft(uuid, uuid, text, integer, jsonb, text),
  public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text),
  public.finalize_agreement(uuid, uuid, text, integer) to service_role;
