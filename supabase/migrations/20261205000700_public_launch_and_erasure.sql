-- Usage survives erasure without keeping an agreement ID or any participant data.
create table public.erased_agreement_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  sent_at timestamptz not null
);
create index erased_agreement_usage_workspace_sent_idx on public.erased_agreement_usage (workspace_id, sent_at);

create table public.workspace_usage_milestones (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  usage_month date not null,
  usage_count integer not null check (usage_count in (400, 500)),
  primary key (workspace_id, usage_month, usage_count)
);
insert into public.workspace_usage_milestones (workspace_id, usage_month, usage_count)
  select workspace_id, usage_month, usage_count from public.email_outbox
  where kind = 'usage_notice' and member_id is null;

alter table public.workspace_agreement_limits
  add column pause_reason text check (char_length(btrim(pause_reason)) between 1 and 500),
  add column previous_daily_limit integer check (previous_daily_limit >= 0),
  add check (pause_reason is null or daily_limit is not distinct from 0);

create function public.pause_workspace_sending(p_workspace_id uuid, p_reason text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if nullif(btrim(p_reason), '') is null then
    raise exception 'pause_reason_required' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  insert into public.workspace_agreement_limits (workspace_id, daily_limit, pause_reason)
    values (p_workspace_id, 0, btrim(p_reason))
  on conflict (workspace_id) do update set daily_limit = 0, pause_reason = excluded.pause_reason,
    previous_daily_limit = case when public.workspace_agreement_limits.pause_reason is not null
      then public.workspace_agreement_limits.previous_daily_limit else public.workspace_agreement_limits.daily_limit end;
end;
$$;

create function public.unpause_workspace_sending(p_workspace_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  update public.workspace_agreement_limits
    set daily_limit = previous_daily_limit, previous_daily_limit = null, pause_reason = null
    where workspace_id = p_workspace_id and pause_reason is not null;
end;
$$;
revoke all on function public.pause_workspace_sending(uuid,text), public.unpause_workspace_sending(uuid)
  from public, anon, authenticated, service_role;

create table public.agreement_retired_documents (
  workspace_id uuid not null,
  agreement_id uuid not null,
  document_id uuid not null,
  primary key (workspace_id, agreement_id, document_id),
  foreign key (workspace_id, agreement_id) references public.agreements(workspace_id, id) on delete cascade
);
create index agreement_retired_documents_document_idx on public.agreement_retired_documents (workspace_id, document_id);
create function public.track_retired_agreement_document()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.agreement_retired_documents (workspace_id, agreement_id, document_id)
    values (old.workspace_id, old.id, old.document_id) on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.track_retired_agreement_document() from public, anon, authenticated;
create trigger agreement_retired_document after update of document_id on public.agreements
  for each row when (old.document_id is distinct from new.document_id)
  execute function public.track_retired_agreement_document();

-- Independent from a deleted workspace so Storage and Clerk failures can be retried.
create table public.erasure_jobs (
  id uuid primary key,
  workspace_id uuid not null,
  paths text[] not null,
  clerk_org_id text,
  clerk_org_hash text,
  next_at timestamptz not null default now(),
  resweep_at timestamptz,
  check (clerk_org_id is null or clerk_org_hash is not null)
);
create index erasure_jobs_due_idx on public.erasure_jobs (next_at);
create index erasure_jobs_workspace_idx on public.erasure_jobs (workspace_id);
create unique index erasure_jobs_org_idx on public.erasure_jobs (clerk_org_hash) where clerk_org_hash is not null;

create table public.workspace_final_exports (
  workspace_id uuid not null,
  member_id uuid not null,
  fingerprint text not null,
  primary key (workspace_id, member_id),
  foreign key (workspace_id, member_id) references public.workspace_members(workspace_id, id) on delete cascade
);

create table public.abuse_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agreement_id uuid not null,
  reason text not null check (reason in ('unexpected', 'phishing', 'harassment', 'other')),
  created_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz,
  unique (workspace_id, agreement_id, reason),
  foreign key (workspace_id, agreement_id) references public.agreements(workspace_id, id) on delete cascade
);

alter table public.erased_agreement_usage enable row level security;
alter table public.workspace_usage_milestones enable row level security;
alter table public.agreement_retired_documents enable row level security;
alter table public.erasure_jobs enable row level security;
alter table public.workspace_final_exports enable row level security;
alter table public.abuse_reports enable row level security;
revoke all on public.erased_agreement_usage, public.workspace_usage_milestones, public.agreement_retired_documents,
  public.erasure_jobs, public.workspace_final_exports, public.abuse_reports
  from public, anon, authenticated, service_role;
grant select on public.erased_agreement_usage, public.abuse_reports to service_role;
grant select, insert on public.workspace_usage_milestones, public.agreement_retired_documents to service_role;
grant select, update, delete on public.erasure_jobs to service_role;

-- A finalized upload ticket can be replayed until it expires. An erased
-- prefix must stay unclaimed until the second Storage sweep clears it.
create function public.reject_document_reuse_during_erasure()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if exists (
    select 1 from public.erasure_jobs j where j.workspace_id = new.workspace_id
      and (new.workspace_id::text || '/' || new.id::text || '/') = any(j.paths)
  ) then
    raise exception 'document_erased' using errcode = 'PT410';
  end if;
  return new;
end;
$$;
revoke all on function public.reject_document_reuse_during_erasure() from public, anon, authenticated;
create trigger document_erasure_fence after insert on public.documents
  for each row execute function public.reject_document_reuse_during_erasure();

-- A surviving copy owns independent files. Release its provenance reference when its source is erased.
alter table public.agreements drop constraint agreements_copy_source_fkey,
  add constraint agreements_copy_source_fkey foreign key (workspace_id, copied_from_id)
    references public.agreements(workspace_id, id) on delete set null (copied_from_id) deferrable initially deferred;

create function public.erase_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_org_role text, p_confirmed boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  target public.agreements;
  candidates uuid[];
  document_ids uuid[];
  paths text[];
begin
  if p_org_role is null or p_org_role not in ('org:admin', 'org:member')
     or not exists (select 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.id = p_member_id) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  -- The last erasure of a shared document owns its file cleanup.
  perform pg_advisory_xact_lock(hashtextextended('erase:' || p_workspace_id::text, 0));
  select a.* into target from public.agreements a where a.workspace_id = p_workspace_id and a.id = p_agreement_id for update;
  if not found or (target.sender_id <> p_member_id and (p_org_role <> 'org:admin' or target.status = 'draft')) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if target.status = 'waiting' then
    raise exception 'void_before_delete' using errcode = 'PT409';
  end if;
  if target.status <> 'draft' and p_confirmed is not true then
    raise exception 'delete_confirmation_required' using errcode = 'PT409';
  end if;
  if target.sent_at is not null and not target.is_sample then
    insert into public.erased_agreement_usage (workspace_id, sent_at) values (p_workspace_id, target.sent_at);
  end if;
  select array(select r.document_id from public.agreement_retired_documents r
    where r.workspace_id = p_workspace_id and r.agreement_id = p_agreement_id)
    || array[target.document_id, target.template_base_document_id] into candidates;
  delete from public.agreements where workspace_id = p_workspace_id and id = p_agreement_id;
  with removed as (
    delete from public.documents d
      where d.workspace_id = p_workspace_id and d.id = any(candidates)
        and not exists (
          select 1 from public.agreements a where a.workspace_id = d.workspace_id
            and d.id in (a.document_id, a.template_base_document_id)
        ) and not exists (
          select 1 from public.agreement_retired_documents r where r.workspace_id = d.workspace_id and r.document_id = d.id
        )
      returning d.id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into document_ids from removed;
  select array(select p_workspace_id::text || '/' || id::text || '/' from unnest(document_ids) as id) into paths;
  if not (target.document_id = any(document_ids)) then
    paths := paths || array(
      select p_workspace_id::text || '/' || target.document_id::text || '/' || kind || '-' || target.id::text || '.pdf'
      from unnest(array['signed', 'certificate', 'combined']) as kind
    );
  end if;
  insert into public.erasure_jobs (id, workspace_id, paths) values (p_agreement_id, p_workspace_id, paths);
  return true;
end;
$$;

create function public.workspace_export_fingerprint(p_workspace_id uuid)
returns text language sql stable security invoker set search_path = '' as $$
  select encode(sha256(convert_to(coalesce(string_agg(a.id::text || ':' || coalesce(a.signed_pdf_sha256, ''), ',' order by a.id), ''), 'UTF8')), 'hex')
  from public.agreements a where a.workspace_id = p_workspace_id and a.status = 'completed';
$$;

create function public.record_workspace_final_export(p_workspace_id uuid, p_member_id uuid, p_fingerprint text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if public.workspace_export_fingerprint(p_workspace_id) is distinct from p_fingerprint then
    return false;
  end if;
  insert into public.workspace_final_exports (workspace_id, member_id, fingerprint)
    values (p_workspace_id, p_member_id, p_fingerprint)
    on conflict (workspace_id, member_id) do update set fingerprint = excluded.fingerprint;
  return true;
end;
$$;

create or replace function public.ensure_workspace(p_clerk_org_id text)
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
  insert into public.workspaces (clerk_org_id) values (p_clerk_org_id)
    on conflict (clerk_org_id) do nothing;
  select * into strict v_workspace from public.workspaces where clerk_org_id = p_clerk_org_id;
  return v_workspace;
end;
$$;

create function public.begin_workspace_erasure(
  p_workspace_id uuid, p_member_id uuid, p_clerk_org_id text, p_org_role text
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_org_role is distinct from 'org:admin' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('erase:' || p_workspace_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_clerk_org_id, 0));
  perform 1 from public.agreements a where a.workspace_id = p_workspace_id order by a.id for update;
  perform 1 from public.workspaces w where w.id = p_workspace_id and w.clerk_org_id = p_clerk_org_id for update;
  if not found or not exists (
    select 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.id = p_member_id
  ) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if not exists (
    select 1 from public.workspace_final_exports e where e.workspace_id = p_workspace_id and e.member_id = p_member_id
      and e.fingerprint = public.workspace_export_fingerprint(p_workspace_id)
  ) or exists (
    select 1 from public.agreements a where a.workspace_id = p_workspace_id and a.status = 'waiting'
      and a.completion_event_id is not null
  ) then
    raise exception 'workspace_export_required' using errcode = 'PT409';
  end if;
  insert into public.erasure_jobs (id, workspace_id, paths, clerk_org_id, clerk_org_hash)
    values (p_workspace_id, p_workspace_id, array[p_workspace_id::text || '/'], p_clerk_org_id,
      encode(sha256(convert_to(p_clerk_org_id, 'UTF8')), 'hex'));
  delete from public.agreements where workspace_id = p_workspace_id;
  delete from public.templates where workspace_id = p_workspace_id;
  delete from public.library_documents where workspace_id = p_workspace_id;
  delete from public.folders where workspace_id = p_workspace_id;
  delete from public.workspaces where id = p_workspace_id;
  return true;
end;
$$;

alter table public.email_outbox
  add column abuse_report_id uuid references public.abuse_reports(id) on delete cascade,
  drop constraint email_outbox_event_required,
  add constraint email_outbox_event_required check ((kind in ('signing_reminder', 'abuse_report')) = (event_id is null)),
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in (
    'signing_request', 'signer_signed', 'completion', 'agreement_declined', 'agreement_voided',
    'signing_reminder', 'agreement_expired', 'invitation_bounced', 'usage_notice', 'abuse_report'
  )),
  drop constraint email_outbox_recipient_check,
  add constraint email_outbox_recipient_check check (
    (kind = 'abuse_report') = (abuse_report_id is not null)
    and case when kind = 'abuse_report' then
      num_nonnulls(signer_id, member_id, copy_recipient_id, usage_month, usage_count) = 0
    when kind = 'usage_notice' then
      signer_id is null and copy_recipient_id is null and
      ((member_id is null and usage_month is not null and usage_count in (400, 500) and usage_count is not null)
       or (member_id is not null and usage_month is null and usage_count is null))
    else usage_month is null and usage_count is null
      and num_nonnulls(signer_id, member_id, copy_recipient_id) = 1
      and (kind not in ('signing_request', 'signing_reminder') or signer_id is not null)
      and (kind not in ('signer_signed', 'agreement_declined', 'invitation_bounced') or member_id is not null)
      and (kind <> 'agreement_voided' or member_id is null)
    end
  );
create unique index email_outbox_abuse_report_idx on public.email_outbox (abuse_report_id) where abuse_report_id is not null;

create function public.record_abuse_report(p_agreement_id uuid, p_reason text, p_message jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  target public.agreements;
  report uuid;
begin
  select a.* into target from public.agreements a where a.id = p_agreement_id and a.sent_at is not null for update;
  if not found then return false; end if;
  insert into public.abuse_reports (workspace_id, agreement_id, reason)
    values (target.workspace_id, target.id, p_reason)
    on conflict (workspace_id, agreement_id, reason) do nothing returning id into report;
  if report is not null then
    insert into public.email_outbox (workspace_id, agreement_id, kind, abuse_report_id, message)
      values (target.workspace_id, target.id, 'abuse_report', report, p_message);
  end if;
  return true;
end;
$$;

-- Support only the trusted backend. Keep the existing RPC parameter names and overloads.
revoke all on function public.erase_agreement(uuid,uuid,uuid,text,boolean),
  public.workspace_export_fingerprint(uuid), public.record_workspace_final_export(uuid,uuid,text),
  public.begin_workspace_erasure(uuid,uuid,text,text), public.record_abuse_report(uuid,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.erase_agreement(uuid,uuid,uuid,text,boolean),
  public.workspace_export_fingerprint(uuid), public.record_workspace_final_export(uuid,uuid,text),
  public.begin_workspace_erasure(uuid,uuid,text,text), public.record_abuse_report(uuid,text,jsonb)
  to service_role;


create or replace function public.read_workspace_agreement_usage(p_workspace_id uuid, p_at timestamptz default statement_timestamp())
returns public.agreement_usage language sql stable security invoker set search_path = '' as $$
  with sends as not materialized (
    select a.workspace_id, a.sent_at from public.agreements a where a.sent_at is not null and not a.is_sample
    union all
    select u.workspace_id, u.sent_at from public.erased_agreement_usage u
  ), settings as (
    select w.timezone, coalesce(o.daily_limit, d.daily_limit) as daily_limit,
           coalesce(o.monthly_limit, d.monthly_limit) as monthly_limit,
           date_trunc('day', p_at at time zone w.timezone) as local_day,
           date_trunc('month', p_at at time zone w.timezone) as local_month
      from public.workspaces w
      cross join public.agreement_limit_defaults d
      left join public.workspace_agreement_limits o on o.workspace_id = w.id
     where w.id = p_workspace_id
  )
  select s.timezone, s.daily_limit, s.monthly_limit, counts.today, counts.month,
         (s.local_day + interval '1 day') at time zone s.timezone,
         (s.local_month + interval '1 month') at time zone s.timezone,
         s.local_month::date,
         counts.month > 0 or exists (
           select 1 from sends a where a.workspace_id = p_workspace_id
             and a.sent_at < (s.local_month at time zone s.timezone)
         )
    from settings s
    cross join lateral (
      select count(*) filter (where a.sent_at >= (s.local_day at time zone s.timezone)
                              and a.sent_at < (s.local_day + interval '1 day') at time zone s.timezone) as today,
             count(*) as month
        from sends a
       where a.workspace_id = p_workspace_id
         and a.sent_at >= (s.local_month at time zone s.timezone)
         and a.sent_at < (s.local_month + interval '1 month') at time zone s.timezone
         and a.sent_at <= p_at
    ) counts;
$$;

create or replace function public.send_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_revision integer,
  p_deliveries jsonb, p_ip inet, p_user_agent text
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
  v_event_id uuid;
  v_signer_count integer;
  v_delivery_count integer;
  v_sent_at timestamptz;
  v_usage public.agreement_usage;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
   for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if v_agreement.status <> 'draft' then
    raise exception 'agreement_already_sent' using errcode = 'PT409';
  end if;
  if v_agreement.revision is distinct from p_revision then
    raise exception 'stale_draft' using errcode = 'PT409';
  end if;

  select count(*) into v_signer_count from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id;

  if v_signer_count = 0 or exists (
    select 1 from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
       and not exists (
         select 1 from public.agreement_fields f
          where f.workspace_id = s.workspace_id and f.agreement_id = s.agreement_id
            and f.signer_id = s.id and f.type = 'signature' and f.required
       )
  ) then
    raise exception 'missing_signature_fields' using errcode = 'PT400';
  end if;

  -- Lock before checking the pause, reading usage and taking the timestamp.
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if exists (
    select 1 from public.workspace_agreement_limits l where l.workspace_id = p_workspace_id and l.pause_reason is not null
  ) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  if not v_agreement.is_sample then
    v_sent_at := clock_timestamp();
    v_usage := public.read_workspace_agreement_usage(p_workspace_id, v_sent_at);
    if v_usage.monthly_count >= v_usage.monthly_limit then
      raise exception 'monthly_agreement_limit' using errcode = 'PT429',
        detail = jsonb_build_object('reset_at', v_usage.monthly_reset_at, 'timezone', v_usage.timezone)::text;
    end if;
    if v_usage.daily_count >= v_usage.daily_limit then
      raise exception 'daily_agreement_limit' using errcode = 'PT429',
        detail = jsonb_build_object('reset_at', v_usage.daily_reset_at, 'timezone', v_usage.timezone)::text;
    end if;
  else
    v_sent_at := clock_timestamp();
  end if;

  -- Counting the updated signers also catches duplicate or unknown delivery IDs.
  update public.agreement_signers s
     set token_hash = d.token_hash, member_id = coalesce(s.member_id, d.member_id,
       case when d.clerk_user_id is not null then
         (public.ensure_workspace_member(p_workspace_id, d.clerk_user_id)).id
       end)
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, token_hash text, member_id uuid, clerk_user_id text)
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
     and s.id = d.signer_id and d.token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics v_delivery_count = row_count;
  if v_delivery_count <> v_signer_count or jsonb_array_length(p_deliveries) <> v_signer_count then
    raise exception 'signer_deliveries_do_not_match' using errcode = 'PT400';
  end if;

  update public.agreements a
     set status = 'waiting', sent_at = v_sent_at, revision = a.revision + 1
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
   returning a.* into v_agreement;

  insert into public.agreement_events (workspace_id, agreement_id, kind, at, ip, user_agent)
  values (p_workspace_id, p_agreement_id, 'sent', v_sent_at, p_ip, p_user_agent)
  returning id into v_event_id;

  -- The old sender supplied no message for a self-signing sample.
  if v_agreement.is_sample then
    insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id)
    select p_workspace_id, p_agreement_id, v_event_id, s.id
      from public.agreement_signers s
      join jsonb_to_recordset(p_deliveries) d(signer_id text, message jsonb) on d.signer_id = s.id
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
       and s.member_id = p_member_id and jsonb_typeof(d.message) = 'object'
    on conflict do nothing;
  end if;

  update public.email_outbox m
     set message = d.message
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, message jsonb)
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
     and m.event_id = v_event_id and m.signer_id = d.signer_id
     and jsonb_typeof(d.message -> 'subject') = 'string'
     and jsonb_typeof(d.message -> 'text') = 'string'
     and jsonb_typeof(d.message -> 'html') = 'string'
     and jsonb_typeof(d.message -> 'signing_url') = 'string';

  if exists (
    select 1 from public.email_outbox m
     where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
       and m.event_id = v_event_id and m.message is null
  ) then
    raise exception 'missing_signing_email' using errcode = 'PT400';
  end if;

  if v_agreement.sign_in_order then
    insert into public.agreement_events (
      workspace_id, agreement_id, kind, at, ip, user_agent, actor_method, actor_member_id, signing_order_names
    )
    select p_workspace_id, p_agreement_id, 'order_set', clock_timestamp(), p_ip, p_user_agent,
           'member', p_member_id, array_agg(d.signer_name order by s.position)
      from public.agreement_signers s
      join jsonb_to_recordset(p_deliveries) as d(signer_id text, signer_name text) on d.signer_id = s.id
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id;
  end if;

  if not v_agreement.is_sample and v_usage.monthly_count + 1 in (400, 500) then
    with milestone as (
      insert into public.workspace_usage_milestones (workspace_id, usage_month, usage_count)
      values (p_workspace_id, v_usage.month_start, v_usage.monthly_count + 1)
      on conflict do nothing returning usage_month, usage_count
    )
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, usage_month, usage_count, message)
    select p_workspace_id, p_agreement_id, v_event_id, 'usage_notice', milestone.usage_month,
      milestone.usage_count, jsonb_build_object(
        'count', milestone.usage_count, 'limit', v_usage.monthly_limit,
        'reset_at', v_usage.monthly_reset_at, 'timezone', v_usage.timezone
      )
    from milestone;
  end if;

  return v_agreement;
end;
$$;

create or replace function public.claim_agreement_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_invitations boolean, p_completion_proof boolean, p_closures boolean, p_schedules boolean, p_usage boolean
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer, unanswered boolean,
  message jsonb, kind text, event_id uuid, signer_id text, member_id uuid, copy_recipient_id text
)
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
   for no key update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  return query
  with due as (
    select m.id, m.status = 'sending' as unanswered
      from public.email_outbox m
     where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
       and (m.kind = 'signing_request') = p_invitations
       and (m.kind not in ('signing_request', 'signing_reminder') or (
         v_agreement.status = 'waiting' and v_agreement.completion_event_id is null
         and (v_agreement.expires_at is null or v_agreement.expires_at > clock_timestamp())
       ))
       and (p_usage or m.kind not in ('usage_notice', 'abuse_report'))
       and (p_closures or m.kind not in ('agreement_declined', 'agreement_voided'))
       and (p_schedules or m.kind not in ('signing_reminder', 'agreement_expired', 'invitation_bounced'))
       and (m.message is not null or not p_invitations)
       and (m.kind <> 'completion' or not v_agreement.certificate_required
            or (p_completion_proof and v_agreement.certificate_sha256 is not null))
       and ((m.status = 'pending' and m.next_at <= now())
            or (m.status = 'sending' and m.claimed_at <= now() - interval '5 minutes'))
     order by m.next_at, m.id
     limit 1 for update of m skip locked
  )
  update public.email_outbox m
     set status = 'sending', claim_token = gen_random_uuid(),
         claimed_at = clock_timestamp(), attempts = m.attempts + 1
    from due where m.id = due.id
  returning m.id, m.claim_token, m.claimed_at, m.attempts, due.unanswered,
            m.message, m.kind, m.event_id, m.signer_id, m.member_id, m.copy_recipient_id;
end;
$$;

create or replace function public.finish_signing_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_receipt_id uuid, p_claim_token uuid, p_result text, p_provider_message_id text, p_failure text
)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_receipt public.email_outbox;
  v_success boolean := p_result in ('sent', 'mailbox');
begin
  if p_result is null or p_result not in ('sent', 'mailbox', 'retry', 'failed') then
    raise exception 'invalid_email_result' using errcode = 'PT400';
  end if;
  if p_result = 'sent' and nullif(btrim(p_provider_message_id), '') is null then
    raise exception 'missing_provider_message_id' using errcode = 'PT400';
  end if;
  perform 1 from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  update public.email_outbox m
     set status = case when v_success then 'sent'
                       when p_result = 'failed' or m.attempts >= 8 then 'failed'
                       else 'pending' end,
         sent_at = case when v_success then clock_timestamp() end,
         provider_message_id = case when p_result = 'sent' then p_provider_message_id end,
         last_failure = case when not v_success then p_failure end,
         mailbox_message = case when p_result = 'mailbox' then m.message end,
         message = case when p_result = 'retry' and m.attempts < 8 then m.message end,
         next_at = case when p_result = 'retry' then
           now() + make_interval(secs => least(3600, 30 * power(2, least(7, m.attempts - 1))))
           else m.next_at end,
         claim_token = null, claimed_at = null
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.id = p_receipt_id
     and m.status = 'sending' and m.claim_token = p_claim_token
     and m.claimed_at > clock_timestamp() - interval '5 minutes'
   returning m.* into v_receipt;

  if not found then
    return false;
  end if;

  if v_receipt.kind = 'signing_request' then
    if v_success then
      update public.agreement_signers s set invited_at = v_receipt.sent_at
       where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = v_receipt.signer_id
         and s.identity_version = v_receipt.identity_version
         and (p_result = 'mailbox' or s.link_seed is not null or s.member_id is not null);
    elsif p_result = 'failed' and p_failure = 'postmark_406' then
      perform public.mark_invitation_bounced(v_receipt.id, p_agreement_id, p_workspace_id);
    end if;
  elsif v_success and v_receipt.kind = 'signing_reminder' then
    update public.agreement_signers s set last_reminder_at = greatest(s.last_reminder_at, v_receipt.sent_at)
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = v_receipt.signer_id
       and s.identity_version = v_receipt.identity_version;
  end if;

  if v_success and v_receipt.kind not in ('usage_notice', 'abuse_report') then
    insert into public.agreement_events (
      workspace_id, agreement_id, kind, signer_id, at, actor_method, email_receipt_id,
      email_kind, email_member_id, email_copy_recipient_id, provider_message_id
    ) values (p_workspace_id, p_agreement_id, case when v_receipt.kind = 'signing_reminder' then 'reminded' else 'emailed' end, v_receipt.signer_id, v_receipt.sent_at, 'system',
      v_receipt.id, v_receipt.kind, v_receipt.member_id, v_receipt.copy_recipient_id, v_receipt.provider_message_id);
  end if;
  return true;
end;
$$;
