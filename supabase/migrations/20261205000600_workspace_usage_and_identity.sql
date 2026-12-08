alter table public.workspaces
  add column company_address text check (char_length(company_address) between 1 and 500),
  add column company_number text check (char_length(company_number) between 1 and 80);

create table public.agreement_limit_defaults (
  singleton boolean primary key default true check (singleton),
  daily_limit integer not null check (daily_limit >= 0),
  monthly_limit integer not null check (monthly_limit >= 0)
);
insert into public.agreement_limit_defaults (daily_limit, monthly_limit) values (50, 500);

create table public.workspace_agreement_limits (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  daily_limit integer check (daily_limit >= 0),
  monthly_limit integer check (monthly_limit >= 0)
);

alter table public.agreement_limit_defaults enable row level security;
alter table public.workspace_agreement_limits enable row level security;
revoke all on public.agreement_limit_defaults, public.workspace_agreement_limits
  from public, anon, authenticated, service_role;
grant select on public.agreement_limit_defaults, public.workspace_agreement_limits to service_role;

create index agreements_workspace_usage_idx on public.agreements (workspace_id, sent_at)
  where sent_at is not null and not is_sample;

create type public.agreement_usage as (
  timezone text, daily_limit integer, monthly_limit integer, daily_count bigint, monthly_count bigint,
  daily_reset_at timestamptz, monthly_reset_at timestamptz, month_start date, has_sent boolean
);

create function public.read_workspace_agreement_usage(p_workspace_id uuid, p_at timestamptz default statement_timestamp())
returns public.agreement_usage language sql stable security invoker set search_path = '' as $$
  with settings as (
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
           select 1 from public.agreements a where a.workspace_id = p_workspace_id
             and not a.is_sample and a.sent_at < (s.local_month at time zone s.timezone)
         )
    from settings s
    cross join lateral (
      select count(*) filter (where a.sent_at >= (s.local_day at time zone s.timezone)
                              and a.sent_at < (s.local_day + interval '1 day') at time zone s.timezone) as today,
             count(*) as month
        from public.agreements a
       where a.workspace_id = p_workspace_id and not a.is_sample
         and a.sent_at >= (s.local_month at time zone s.timezone)
         and a.sent_at < (s.local_month + interval '1 month') at time zone s.timezone
         and a.sent_at <= p_at
    ) counts;
$$;

alter table public.email_outbox
  add column usage_month date,
  add column usage_count integer,
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in (
    'signing_request', 'signer_signed', 'completion', 'agreement_declined', 'agreement_voided',
    'signing_reminder', 'agreement_expired', 'invitation_bounced', 'usage_notice'
  )),
  drop constraint email_outbox_recipient_check,
  add constraint email_outbox_recipient_check check (
    case when kind = 'usage_notice' then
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

create unique index email_usage_milestone_idx on public.email_outbox (workspace_id, usage_month, usage_count)
  where kind = 'usage_notice' and member_id is null;

-- Fence expansion with the same receipt lease as delivery. Either every
-- recipient is queued and the milestone closes, or both changes roll back.
create function public.expand_usage_notice(
  p_workspace_id uuid, p_agreement_id uuid, p_receipt_id uuid, p_claim_token uuid, p_recipients jsonb
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_event_id uuid;
begin
  update public.email_outbox m
     set status = 'sent', sent_at = clock_timestamp(), message = null, claim_token = null, claimed_at = null
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
     and m.id = p_receipt_id and m.status = 'sending' and m.claim_token = p_claim_token
     and m.claimed_at > clock_timestamp() - interval '5 minutes'
     and m.kind = 'usage_notice' and m.member_id is null
  returning m.event_id into v_event_id;
  if not found then return false; end if;

  insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, member_id, message)
  select p_workspace_id, p_agreement_id, v_event_id, 'usage_notice', r.member_id, r.message
    from jsonb_to_recordset(p_recipients) r(member_id uuid, message jsonb)
  on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.read_workspace_agreement_usage(uuid, timestamptz),
  public.expand_usage_notice(uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.read_workspace_agreement_usage(uuid, timestamptz),
  public.expand_usage_notice(uuid, uuid, uuid, uuid, jsonb) to service_role;


-- Keep all deployed Send and claiming signatures callable.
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

  if not v_agreement.is_sample then
    -- Lock before reading usage and taking the timestamp. A sender waiting
    -- across local midnight is counted in the new period.
    perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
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
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, usage_month, usage_count, message)
    values (p_workspace_id, p_agreement_id, v_event_id, 'usage_notice', v_usage.month_start,
      v_usage.monthly_count + 1, jsonb_build_object(
        'count', v_usage.monthly_count + 1, 'limit', v_usage.monthly_limit,
        'reset_at', v_usage.monthly_reset_at, 'timezone', v_usage.timezone
      ))
    on conflict do nothing;
  end if;

  return v_agreement;
end;
$$;

create function public.claim_agreement_email(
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
       and (p_usage or m.kind <> 'usage_notice')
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

create or replace function public.claim_agreement_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_invitations boolean, p_completion_proof boolean, p_closures boolean, p_schedules boolean
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer, unanswered boolean,
  message jsonb, kind text, event_id uuid, signer_id text, member_id uuid, copy_recipient_id text
)
language sql security invoker set search_path = '' as $$
  select * from public.claim_agreement_email(p_workspace_id, p_member_id, p_agreement_id,
    p_invitations, p_completion_proof, p_closures, p_schedules, false);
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

  if v_success and v_receipt.kind <> 'usage_notice' then
    insert into public.agreement_events (
      workspace_id, agreement_id, kind, signer_id, at, actor_method, email_receipt_id,
      email_kind, email_member_id, email_copy_recipient_id, provider_message_id
    ) values (p_workspace_id, p_agreement_id, case when v_receipt.kind = 'signing_reminder' then 'reminded' else 'emailed' end, v_receipt.signer_id, v_receipt.sent_at, 'system',
      v_receipt.id, v_receipt.kind, v_receipt.member_id, v_receipt.copy_recipient_id, v_receipt.provider_message_id);
  end if;
  return true;
end;
$$;

create or replace function public.take_over_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_org_role text,
  p_previous_sender_id uuid, p_ip inet, p_user_agent text
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
begin
  if p_org_role is distinct from 'org:admin' then
    raise exception 'admin_required' using errcode = 'PT403';
  end if;
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
     and exists (select 1 from public.workspace_members m where m.workspace_id = a.workspace_id and m.id = p_member_id)
   for no key update;
  if not found or v_agreement.sent_at is null then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_agreement.sender_id is distinct from p_previous_sender_id or v_agreement.sender_id = p_member_id then
    raise exception 'sender_changed' using errcode = 'PT409';
  end if;
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= clock_timestamp() then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;

  update public.agreements set sender_id = p_member_id where workspace_id = p_workspace_id and id = p_agreement_id;

  -- Retarget queued updates. A provider may already have accepted an in-flight
  -- receipt. Close that lease and retain its original recipient in the receipt.
  update public.email_outbox set member_id = p_member_id, message = null
   where workspace_id = p_workspace_id and agreement_id = p_agreement_id
     and member_id = v_agreement.sender_id and kind <> 'usage_notice' and status = 'pending';
  update public.email_outbox
     set status = 'failed', last_failure = 'sender_changed', message = null, claim_token = null, claimed_at = null
   where workspace_id = p_workspace_id and agreement_id = p_agreement_id
     and member_id = v_agreement.sender_id and kind <> 'usage_notice' and status = 'sending';

  insert into public.agreement_events (
    workspace_id, agreement_id, kind, at, ip, user_agent, actor_method, actor_member_id, previous_sender_member_id
  ) values (
    p_workspace_id, p_agreement_id, 'sender_taken_over', clock_timestamp(), p_ip, p_user_agent,
    'member', p_member_id, v_agreement.sender_id
  );
end;
$$;

revoke all on function public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean, boolean, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean, boolean, boolean, boolean)
  to service_role;
