alter table public.agreement_limit_defaults
  add column daily_recipient_limit integer not null default 250 check (daily_recipient_limit >= 0),
  add column daily_completed_copy_limit integer not null default 20 check (daily_completed_copy_limit >= 0);

alter table public.workspace_agreement_limits
  add column daily_recipient_limit integer check (daily_recipient_limit >= 0),
  add column daily_completed_copy_limit integer check (daily_completed_copy_limit >= 0);

-- Keep short-lived counters independent of agreement deletion and signer correction.
create table public.agreement_recipient_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  utc_day date not null,
  address_hash bytea not null,
  primary key (workspace_id, utc_day, address_hash)
);

create table public.completed_copy_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  utc_day date not null,
  agreement_id uuid not null,
  address_hash bytea not null,
  requested_at timestamptz not null,
  primary key (workspace_id, utc_day, agreement_id, address_hash, requested_at)
);
create index agreement_recipient_usage_utc_day_idx on public.agreement_recipient_usage (utc_day);
create index completed_copy_usage_requested_at_idx on public.completed_copy_usage (requested_at);

alter table public.agreement_recipient_usage enable row level security;
alter table public.completed_copy_usage enable row level security;
revoke all on public.agreement_recipient_usage, public.completed_copy_usage from public, anon, authenticated, service_role;
grant select, insert, delete on public.agreement_recipient_usage, public.completed_copy_usage to service_role;

-- Start with surviving sends from this UTC day. Legacy copy rows have no verified
-- member identity, so include them in the transition day's recipient count.
insert into public.agreement_recipient_usage (workspace_id, utc_day, address_hash)
select a.workspace_id, (a.sent_at at time zone 'UTC')::date, sha256(convert_to(lower(btrim(r.email)), 'UTF8'))
  from public.agreements a
 cross join lateral (
    select s.email from public.agreement_signers s
     where s.workspace_id = a.workspace_id and s.agreement_id = a.id and s.member_id is null
    union all
    select c.email from public.agreement_copy_recipients c
     where c.workspace_id = a.workspace_id and c.agreement_id = a.id and c.requested_by_member_id is null
 ) r
 where not a.is_sample and (a.sent_at at time zone 'UTC')::date = (statement_timestamp() at time zone 'UTC')::date
   and r.email is not null
on conflict do nothing;

insert into public.completed_copy_usage (workspace_id, utc_day, agreement_id, address_hash, requested_at)
select e.workspace_id, (e.at at time zone 'UTC')::date, e.agreement_id,
       sha256(convert_to(lower(btrim(c.email)), 'UTF8')), e.at
  from public.agreement_events e join public.agreement_copy_recipients c
    on c.workspace_id = e.workspace_id and c.agreement_id = e.agreement_id and c.id = e.requested_copy_recipient_id
 where e.kind = 'copy_requested' and e.at > statement_timestamp() - interval '24 hours'
on conflict do nothing;

create or replace function public.queue_completed_agreement_copy(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid,
  p_name text, p_email text, p_ip inet, p_user_agent text
)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_copy text := gen_random_uuid()::text;
  v_event uuid;
  v_now timestamptz;
  v_day date;
  v_limit integer;
  v_usage public.agreement_usage;
  v_address bytea := sha256(convert_to(lower(btrim(p_email)), 'UTF8'));
begin
  perform 1 from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
     and a.sender_id = p_member_id and a.status = 'completed' and a.certificate_required
     and not a.is_sample
   for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if exists (
    select 1 from public.workspace_agreement_limits l where l.workspace_id = p_workspace_id and l.pause_reason is not null
  ) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;

  v_now := clock_timestamp();
  v_usage := public.read_workspace_agreement_usage(p_workspace_id, v_now);
  if v_usage.daily_limit = 0 or v_usage.monthly_limit = 0 then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  select coalesce(l.daily_completed_copy_limit, d.daily_completed_copy_limit) into strict v_limit
    from public.agreement_limit_defaults d
    left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;
  v_day := (v_now at time zone 'UTC')::date;
  if exists (select 1 from public.completed_copy_usage u
     where u.workspace_id = p_workspace_id and u.agreement_id = p_agreement_id
       and u.utc_day >= ((v_now - interval '24 hours') at time zone 'UTC')::date
       and u.address_hash = v_address and u.requested_at > v_now - interval '24 hours') then
    raise exception 'completed_copy_already_requested' using errcode = 'PT429';
  end if;
  if (select count(*) from public.completed_copy_usage u
       where u.workspace_id = p_workspace_id and u.utc_day = v_day) >= v_limit then
    return false;
  end if;

  insert into public.completed_copy_usage (workspace_id, utc_day, agreement_id, address_hash, requested_at)
    values (p_workspace_id, v_day, p_agreement_id, v_address, v_now);

  insert into public.agreement_copy_recipients (workspace_id, agreement_id, id, position,
    name, email, display_email, requested_by_member_id)
  select p_workspace_id, p_agreement_id, v_copy, coalesce(max(c.position), 0) + 1,
    p_name, lower(p_email), p_email, p_member_id
    from public.agreement_copy_recipients c
   where c.workspace_id = p_workspace_id and c.agreement_id = p_agreement_id;

  insert into public.agreement_events (workspace_id, agreement_id, kind, at, ip,
    user_agent, actor_method, actor_member_id, requested_copy_recipient_id)
  values (p_workspace_id, p_agreement_id, 'copy_requested', v_now, p_ip,
    p_user_agent, 'member', p_member_id, v_copy)
  returning id into v_event;

  insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, copy_recipient_id)
  values (p_workspace_id, p_agreement_id, v_event, 'completion', v_copy);
  return true;
end;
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
  v_recipient_day date;
  v_recipient_limit integer;
  v_new_recipients integer;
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
     set token_hash = d.token_hash,
       member_id = case when d.outside_email is not null then null else coalesce(s.member_id, d.member_id,
         case when d.clerk_user_id is not null then
           (public.ensure_workspace_member(p_workspace_id, d.clerk_user_id)).id
         end) end,
       name = coalesce(d.outside_name, s.name),
       email = coalesce(d.outside_email, s.email),
       display_email = coalesce(d.outside_display_email, s.display_email)
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, token_hash text, member_id uuid, clerk_user_id text,
      outside_name text, outside_email text, outside_display_email text)
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
     and s.id = d.signer_id and d.token_hash ~ '^[0-9a-f]{64}$'
     and (num_nonnulls(d.outside_name, d.outside_email, d.outside_display_email) = 0
       or (num_nonnulls(d.outside_name, d.outside_email, d.outside_display_email) = 3
           and s.member_id = p_member_id and d.member_id is null and d.clerk_user_id is null
           and not v_agreement.is_sample));
  get diagnostics v_delivery_count = row_count;
  if v_delivery_count <> v_signer_count or jsonb_array_length(p_deliveries) <> v_signer_count then
    raise exception 'signer_deliveries_do_not_match' using errcode = 'PT400';
  end if;

  if not v_agreement.is_sample then
    v_recipient_day := (v_sent_at at time zone 'UTC')::date;
    select coalesce(l.daily_recipient_limit, d.daily_recipient_limit) into strict v_recipient_limit
      from public.agreement_limit_defaults d
      left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;

    insert into public.agreement_recipient_usage (workspace_id, utc_day, address_hash)
    select p_workspace_id, v_recipient_day, sha256(convert_to(recipient.email, 'UTF8'))
    from (
      select lower(btrim(s.email)) as email
        from public.agreement_signers s
       where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
         and s.member_id is null and s.email is not null
      union
      select lower(btrim(c.email)) from public.agreement_copy_recipients c
       where c.workspace_id = p_workspace_id and c.agreement_id = p_agreement_id
         and not coalesce((p_deliveries -> 0 -> 'verified_member_copy_emails') ? lower(btrim(c.email)), false)
    ) recipient
    on conflict do nothing;
    get diagnostics v_new_recipients = row_count;

    if v_new_recipients > 0 and
       (select count(*) from public.agreement_recipient_usage u
         where u.workspace_id = p_workspace_id and u.utc_day = v_recipient_day) > v_recipient_limit then
      raise exception 'daily_recipient_limit' using errcode = 'PT429';
    end if;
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
