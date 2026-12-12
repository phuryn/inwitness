alter table public.agreement_limit_defaults
  add column daily_upload_limit integer not null default 200 check (daily_upload_limit >= 0),
  add column word_conversion_limit integer not null default 2 check (word_conversion_limit >= 0),
  add column document_storage_limit_bytes bigint not null default 5000000000 check (document_storage_limit_bytes >= 0),
  add column daily_messages_per_recipient_limit integer not null default 20 check (daily_messages_per_recipient_limit >= 0),
  add column daily_external_message_limit integer not null default 1000 check (daily_external_message_limit >= 0);

alter table public.workspace_agreement_limits
  add column daily_upload_limit integer check (daily_upload_limit >= 0),
  add column word_conversion_limit integer check (word_conversion_limit >= 0),
  add column document_storage_limit_bytes bigint check (document_storage_limit_bytes >= 0),
  add column daily_messages_per_recipient_limit integer check (daily_messages_per_recipient_limit >= 0),
  add column daily_external_message_limit integer check (daily_external_message_limit >= 0);

create table public.document_upload_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  utc_day date not null,
  upload_id uuid not null,
  conversion_started boolean not null,
  primary key (workspace_id, utc_day, upload_id)
);
create index document_upload_usage_day_idx on public.document_upload_usage (utc_day);

create table public.external_message_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  utc_day date not null,
  address_hash bytea not null check (octet_length(address_hash) = 32),
  messages integer not null check (messages > 0),
  primary key (workspace_id, utc_day, address_hash)
);
create index external_message_usage_day_idx on public.external_message_usage (utc_day);

alter table public.document_upload_usage enable row level security;
alter table public.external_message_usage enable row level security;
revoke all on public.document_upload_usage, public.external_message_usage from public, anon, authenticated, service_role;
grant select, delete on public.document_upload_usage, public.external_message_usage to service_role;

create function public.admit_document_upload(p_workspace_id uuid, p_upload_id uuid, p_conversion_slot integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_day date;
  v_upload_limit integer;
  v_storage_limit bigint;
  v_conversion_limit integer;
  v_used boolean;
  v_prefix text := p_workspace_id::text || '/';
begin
  if p_conversion_slot is null or p_conversion_slot < 0 then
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
  insert into public.document_upload_usage (workspace_id, utc_day, upload_id, conversion_started)
  values (p_workspace_id, v_day, case when v_used then gen_random_uuid() else p_upload_id end, p_conversion_slot > 0);
end;
$$;
revoke all on function public.admit_document_upload(uuid,uuid,integer) from public, anon, authenticated;
grant execute on function public.admit_document_upload(uuid,uuid,integer) to service_role;

alter table public.email_outbox add column handoff_claim_token uuid;
update public.email_outbox set handoff_claim_token = claim_token where status = 'sending';

create function public.admit_external_email(
  p_workspace_id uuid, p_agreement_id uuid, p_receipt_id uuid, p_claim_token uuid, p_address_hash text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_receipt public.email_outbox;
  v_agreement public.agreements;
  v_now timestamptz;
  v_day date;
  v_address bytea;
  v_workspace_limit integer;
  v_address_limit integer;
  v_workspace_messages bigint;
  v_address_messages integer;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for no key update;
  if not found then return 'stale'; end if;
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then return 'stale'; end if;
  select m.* into v_receipt from public.email_outbox m
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.id = p_receipt_id
     and m.status = 'sending' and m.claim_token = p_claim_token
     and m.handoff_claim_token is distinct from p_claim_token
     and m.kind not in ('usage_notice', 'abuse_report')
   for update;
  if not found then return 'stale'; end if;
  v_now := clock_timestamp();
  if v_receipt.claimed_at <= v_now - interval '2 minutes' then return 'stale'; end if;
  if v_receipt.kind in ('signing_request', 'signing_reminder') and (
    v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null or v_agreement.expires_at <= v_now
  ) then return 'stale'; end if;
  if public.mail_blocked_during_pause(v_receipt.kind, v_receipt.copy_recipient_id, v_receipt.event_id,
                                    p_workspace_id, p_agreement_id)
     and exists (select 1 from public.workspace_agreement_limits l
                  where l.workspace_id = p_workspace_id and l.pause_reason is not null) then
    update public.email_outbox
       set status = 'pending', attempts = attempts - 1, claim_token = null, claimed_at = null
     where id = p_receipt_id;
    return 'stale';
  end if;

  if p_address_hash is not null then
    v_address := decode(p_address_hash, 'hex');
    v_day := (v_now at time zone 'UTC')::date;
    select coalesce(l.daily_external_message_limit, d.daily_external_message_limit),
           coalesce(l.daily_messages_per_recipient_limit, d.daily_messages_per_recipient_limit)
      into strict v_workspace_limit, v_address_limit
      from public.agreement_limit_defaults d
      left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;
    select coalesce(sum(u.messages), 0), coalesce(max(u.messages) filter (where u.address_hash = v_address), 0)
      into v_workspace_messages, v_address_messages
      from public.external_message_usage u
     where u.workspace_id = p_workspace_id and u.utc_day = v_day;
    if v_workspace_messages >= v_workspace_limit or v_address_messages >= v_address_limit then
      update public.email_outbox
         set status = 'pending', next_at = (v_day + 1)::timestamp at time zone 'UTC',
             attempts = attempts - 1, claim_token = null, claimed_at = null
       where id = p_receipt_id;
      return 'held';
    end if;
    insert into public.external_message_usage as u (workspace_id, utc_day, address_hash, messages)
    values (p_workspace_id, v_day, v_address, 1)
    on conflict (workspace_id, utc_day, address_hash) do update set messages = u.messages + 1;
  end if;
  update public.email_outbox set handoff_claim_token = p_claim_token where id = p_receipt_id;
  return 'allowed';
end;
$$;
revoke all on function public.admit_external_email(uuid,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.admit_external_email(uuid,uuid,uuid,uuid,text) to service_role;

alter table public.abuse_reports drop constraint abuse_reports_workspace_fkey;
alter table public.abuse_report_tombstones
  drop constraint abuse_report_tombstones_workspace_id_fkey,
  add column closed_at timestamptz,
  add column clerk_org_id text,
  add column creator_hash bytea;
create index abuse_report_tombstones_workspace_idx on public.abuse_report_tombstones (workspace_id);
create index abuse_report_tombstones_closed_idx on public.abuse_report_tombstones (closed_at) where closed_at is not null;

-- A receipt follows the report's lifetime and can render from its agreement ID and reason alone.
update public.email_outbox m
   set message = coalesce(m.message, '{}'::jsonb) || jsonb_build_object('agreement_id', r.agreement_id, 'reason', r.reason)
  from public.abuse_reports r
 where m.abuse_report_id = r.id and m.status in ('pending', 'sending');

create or replace view public.abuse_report_subjects with (security_invoker = true) as
select id as agreement_id, workspace_id from public.agreements where sent_at is not null
union all
select agreement_id, workspace_id from public.abuse_report_tombstones
 where closed_at is null or closed_at > now() - interval '90 days';

create function public.prune_closed_workspace_reports(p_now timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
begin
  with expired as (
    delete from public.abuse_report_tombstones t where t.closed_at <= p_now - interval '90 days'
    returning workspace_id, agreement_id
  )
  delete from public.abuse_reports r using expired e
   where r.workspace_id = e.workspace_id and r.agreement_id = e.agreement_id;
end;
$$;
revoke all on function public.prune_closed_workspace_reports(timestamptz) from public, anon, authenticated;
grant execute on function public.prune_closed_workspace_reports(timestamptz) to service_role;

create or replace function public.begin_workspace_erasure(
  p_workspace_id uuid, p_member_id uuid, p_clerk_org_id text, p_org_role text
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_workspace public.workspaces;
  v_closed_at timestamptz;
begin
  if p_org_role is distinct from 'org:admin' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('erase:' || p_workspace_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_clerk_org_id, 0));
  perform 1 from public.agreements a where a.workspace_id = p_workspace_id order by a.id for update;
  select w.* into v_workspace from public.workspaces w
   where w.id = p_workspace_id and w.clerk_org_id = p_clerk_org_id for update;
  if not found or not exists (
    select 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.id = p_member_id
  ) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.workspace_agreement_limits l
      where l.workspace_id = p_workspace_id and l.pause_reason is not null) then
    raise exception 'workspace_closure_paused' using errcode = 'PT409';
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
  v_closed_at := clock_timestamp();
  update public.abuse_report_tombstones
     set closed_at = v_closed_at, clerk_org_id = p_clerk_org_id, deleted_at = null,
         creator_hash = sha256(convert_to(v_workspace.created_by_clerk_user_id, 'UTF8'))
   where workspace_id = p_workspace_id;
  update public.abuse_reports set title = null, sender_id = null, sent_at = null, reviewed_at = null
   where workspace_id = p_workspace_id;
  update public.email_outbox m
     set mailbox_message = null,
         message = case when m.status in ('pending', 'sending')
                   then jsonb_build_object('agreement_id', r.agreement_id, 'reason', r.reason) end
    from public.abuse_reports r
   where m.workspace_id = p_workspace_id and m.abuse_report_id = r.id;
  delete from public.templates where workspace_id = p_workspace_id;
  delete from public.library_documents where workspace_id = p_workspace_id;
  delete from public.folders where workspace_id = p_workspace_id;
  delete from public.workspaces where id = p_workspace_id;
  return true;
end;
$$;

create or replace function public.record_abuse_report(p_agreement_id uuid, p_reason text, p_message jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_workspace uuid;
  v_title text;
  v_sender uuid;
  v_sent_at timestamptz;
  v_closed_at timestamptz;
  v_report uuid;
begin
  select a.workspace_id, a.title, coalesce(sent.actor_member_id, a.sender_id), a.sent_at
    into v_workspace, v_title, v_sender, v_sent_at
    from public.agreements a
    left join lateral (
      select e.actor_member_id from public.agreement_events e
       where e.workspace_id = a.workspace_id and e.agreement_id = a.id and e.kind = 'sent'
       order by e.at, e.id limit 1
    ) sent on true
   where a.id = p_agreement_id and a.sent_at is not null for key share of a;
  if not found then
    select t.workspace_id, t.closed_at into v_workspace, v_closed_at
      from public.abuse_report_tombstones t
     where t.agreement_id = p_agreement_id
       and (t.closed_at is null or t.closed_at > clock_timestamp() - interval '90 days')
     for share;
    if not found then return false; end if;
    v_title := null;
    v_sender := null;
    v_sent_at := null;
  end if;
  insert into public.abuse_reports (workspace_id, agreement_id, reason, title, sender_id, sent_at)
    values (v_workspace, p_agreement_id, p_reason, v_title, v_sender, v_sent_at)
    on conflict (workspace_id, agreement_id, reason) do nothing returning id into v_report;
  if v_report is not null then
    insert into public.email_outbox (workspace_id, kind, abuse_report_id, message)
      values (v_workspace, 'abuse_report', v_report,
        (case when v_closed_at is null then coalesce(p_message, '{}'::jsonb) else '{}'::jsonb end)
        || jsonb_build_object('agreement_id', p_agreement_id, 'reason', p_reason));
  end if;
  return true;
end;
$$;

create or replace function public.correct_agreement_signer(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_signer_id text, p_identity_version integer,
  p_name text, p_email text, p_display_email text, p_old_name text, p_old_email text, p_new_member_id uuid,
  p_token_hash text, p_link_seed text, p_message jsonb, p_ip inet, p_user_agent text
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_event_id uuid;
  v_now timestamptz;
  v_usage public.agreement_usage;
  v_recipient_day date;
  v_recipient_limit integer;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= clock_timestamp() then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;
  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_signer.signed_at is not null then raise exception 'already_signed' using errcode = 'PT409'; end if;
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT409';
  end if;
  if (coalesce(v_signer.name, p_old_name), coalesce(v_signer.display_email, v_signer.email, p_old_email))
        is not distinct from (p_name, p_display_email) then
    raise exception 'signer_unchanged' using errcode = 'PT400';
  end if;
  if exists (select 1 from public.agreement_signers s where s.workspace_id = p_workspace_id
       and s.agreement_id = p_agreement_id and s.id <> p_signer_id
       and (s.email = p_email or s.member_id = p_new_member_id)) then
    raise exception 'duplicate_signer' using errcode = 'PT400';
  end if;
  -- Send and the operator pause take this same workspace row lock.
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if exists (
    select 1 from public.workspace_agreement_limits l where l.workspace_id = p_workspace_id and l.pause_reason is not null
  ) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  v_now := clock_timestamp();
  if v_agreement.expires_at <= v_now then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;
  if (select count(*) from public.agreement_events e
      where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
        and e.signer_id = p_signer_id and e.kind = 'corrected') >= 3 then
    raise exception 'signer_correction_limit' using errcode = 'PT429';
  end if;
  v_usage := public.read_workspace_agreement_usage(p_workspace_id, v_now);
  if (select count(*) from public.workspace_correction_usage u where u.workspace_id = p_workspace_id
      and u.corrected_at >= date_trunc('day', v_now, v_usage.timezone)
      and u.corrected_at < v_usage.daily_reset_at) >= v_usage.daily_limit then
    raise exception 'daily_correction_limit' using errcode = 'PT429';
  end if;
  if p_new_member_id is null and p_email is not null then
    v_recipient_day := (v_now at time zone 'UTC')::date;
    select coalesce(l.daily_recipient_limit, d.daily_recipient_limit) into strict v_recipient_limit
      from public.agreement_limit_defaults d
      left join public.workspace_agreement_limits l on l.workspace_id = p_workspace_id;
    if v_recipient_limit = 0 then
      raise exception 'daily_recipient_limit' using errcode = 'PT429';
    end if;
    insert into public.agreement_recipient_usage (workspace_id, utc_day, address_hash)
    values (p_workspace_id, v_recipient_day, sha256(convert_to(lower(btrim(p_email)), 'UTF8')))
    on conflict do nothing;
    if found and (select count(*) from public.agreement_recipient_usage u
        where u.workspace_id = p_workspace_id and u.utc_day = v_recipient_day) > v_recipient_limit then
      raise exception 'daily_recipient_limit' using errcode = 'PT429';
    end if;
  end if;
  if v_signer.token_hash is not null then
    insert into public.revoked_signing_links (workspace_id, agreement_id, token_hash)
    values (p_workspace_id, p_agreement_id, v_signer.token_hash);
  end if;
  perform public.stop_signing_delivery(p_workspace_id, p_agreement_id, p_signer_id, 'signer_corrected');
  delete from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  update public.agreement_signers s set
    name = p_name, email = p_email, display_email = p_display_email, member_id = p_new_member_id,
    token_hash = p_token_hash, link_seed = p_link_seed, identity_version = s.identity_version + 1,
    invited_at = null, bounced_at = null, last_reminder_at = null, last_manual_reminder_at = null
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, actor_method, actor_member_id, ip, user_agent,
    at, identity_version, signer_name, signer_email, previous_name, previous_email
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'corrected', 'member', p_member_id, p_ip, p_user_agent,
    v_now, v_signer.identity_version + 1, p_name, p_display_email,
    coalesce(v_signer.name, p_old_name), coalesce(v_signer.display_email, v_signer.email, p_old_email))
  returning id into v_event_id;
  insert into public.workspace_correction_usage (workspace_id, corrected_at, event_id)
  values (p_workspace_id, v_now, v_event_id);
  insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id, status, message, identity_version)
  values (p_workspace_id, p_agreement_id, v_event_id, p_signer_id,
    case when v_agreement.sign_in_order and exists (
      select 1 from public.agreement_signers s where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
        and s.position < v_signer.position and s.signed_at is null
    ) then 'held' else 'pending' end, p_message, v_signer.identity_version + 1);
end;
$$;

create or replace function public.mail_blocked_during_pause(
  p_kind text, p_copy_recipient_id text, p_event_id uuid, p_workspace_id uuid, p_agreement_id uuid
)
returns boolean language sql stable security invoker set search_path = '' as $$
  select p_kind in ('signing_request', 'signing_reminder', 'agreement_voided') or
    (p_kind = 'completion' and p_copy_recipient_id is not null);
$$;

create or replace function public.queue_signer_reminder(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_signer_id text, p_manual boolean
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_now timestamptz;
  v_id uuid;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if public.lock_workspace_sending_pause(p_workspace_id, not p_manual) then
    if not p_manual then return false; end if;
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  v_now := clock_timestamp();
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= v_now then return false; end if;
  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found or v_signer.signed_at is not null or v_signer.invited_at is null
      or v_signer.bounced_at is not null or (v_agreement.sign_in_order and exists (
    select 1 from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
       and s.position < v_signer.position and s.signed_at is null
  )) then return false; end if;
  if p_manual then
    if greatest(v_signer.last_manual_reminder_at, v_signer.invited_at) + interval '24 hours' > v_now then return false; end if;
  elsif v_agreement.reminder_days = 0
      or greatest(v_signer.last_reminder_at, v_signer.invited_at) + v_agreement.reminder_days * interval '24 hours' > v_now then
    return false;
  end if;
  insert into public.email_outbox (workspace_id, agreement_id, signer_id, kind, identity_version, manual_reminder)
  values (p_workspace_id, p_agreement_id, p_signer_id, 'signing_reminder', v_signer.identity_version, p_manual)
  on conflict do nothing returning id into v_id;
  if v_id is null then return false; end if;
  update public.agreement_signers s
     set last_reminder_at = v_now, last_manual_reminder_at = case when p_manual then v_now else s.last_manual_reminder_at end
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  return true;
end;
$$;

create or replace function public.queue_agreement_closure_email()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if new.kind = 'declined' then
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, member_id)
    select new.workspace_id, new.agreement_id, new.id, 'agreement_declined', a.sender_id
      from public.agreements a where a.workspace_id = new.workspace_id and a.id = new.agreement_id
    on conflict do nothing;
  elsif not public.lock_workspace_sending_pause(new.workspace_id) then
    -- A leased invitation may already be with the provider. Include its recipient.
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, signer_id)
    select new.workspace_id, new.agreement_id, new.id, 'agreement_voided', m.signer_id
      from public.email_outbox m
      join public.agreement_signers s on s.workspace_id = m.workspace_id and s.agreement_id = m.agreement_id
        and s.id = m.signer_id and s.identity_version = m.identity_version
     where m.workspace_id = new.workspace_id and m.agreement_id = new.agreement_id
       and m.kind = 'signing_request' and m.status in ('sending', 'sent')
    on conflict do nothing;

    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, copy_recipient_id)
    select new.workspace_id, new.agreement_id, new.id, 'agreement_voided', c.id
      from public.agreement_copy_recipients c
     where c.workspace_id = new.workspace_id and c.agreement_id = new.agreement_id
       and exists (
         select 1 from public.email_outbox m
          where m.workspace_id = c.workspace_id and m.agreement_id = c.agreement_id
            and m.copy_recipient_id = c.id and m.status = 'sent'
       )
    on conflict do nothing;
  end if;

  return new;
end;
$$;

create or replace function public.stale_upload_objects()
returns setof text language sql stable security definer set search_path = '' as $$
  with candidates as (
    select o.name, o.created_at, path.parts[1]::uuid as workspace_id,
           path.parts[2] is not null as library, path.parts[3]::uuid as version_id,
           path.parts[4] = 'incoming' as incoming
      from storage.objects o
     cross join lateral (select regexp_match(o.name,
       '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(?:(library)/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(incoming|frozen|original)\.(pdf|docx?)$'
     ) as parts) path
     where o.bucket_id = 'agreement-documents' and o.created_at < now() - interval '24 hours'
       and path.parts is not null
  )
  select c.name from candidates c
   where c.incoming
      or case when c.library then
        not exists (select 1 from public.library_documents d
          where d.workspace_id = c.workspace_id and d.version_id = c.version_id)
        and not exists (select 1 from public.templates t
          where t.workspace_id = c.workspace_id and t.id = c.version_id)
      else not exists (select 1 from public.documents d
        where d.workspace_id = c.workspace_id and d.id = c.version_id)
      end
   order by c.created_at, c.name
   limit 1000;
$$;

create or replace function public.run_agreement_schedule()
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_due record;
  v_expired integer := 0;
  v_reminded integer := 0;
begin
  for v_due in select a.workspace_id, a.id from public.agreements a
       where a.status = 'waiting' and a.completion_event_id is null and a.expires_at <= v_now
       order by a.expires_at, a.id limit 20 for no key update skip locked
  loop
    if public.expire_due_agreement(v_due.workspace_id, v_due.id) then
      v_expired := v_expired + 1;
    end if;
  end loop;

  delete from public.agreement_recipient_usage where utc_day < (v_now at time zone 'UTC')::date;
  delete from public.completed_copy_usage where requested_at <= v_now - interval '24 hours';
  delete from public.document_upload_usage where utc_day < (v_now at time zone 'UTC')::date;
  delete from public.external_message_usage where utc_day < (v_now at time zone 'UTC')::date;
  perform public.prune_closed_workspace_reports(v_now);

  for v_due in select a.workspace_id, a.id, a.sender_id, s.id as signer_id
        from public.agreements a join public.agreement_signers s on s.workspace_id = a.workspace_id and s.agreement_id = a.id
       where a.status = 'waiting' and a.completion_event_id is null and a.expires_at > v_now
         and not exists (select 1 from public.workspace_agreement_limits l
           where l.workspace_id = a.workspace_id and l.pause_reason is not null)
         and a.reminder_days > 0 and s.signed_at is null and s.bounced_at is null and s.invited_at is not null
         and greatest(s.last_reminder_at, s.invited_at) + a.reminder_days * interval '24 hours' <= v_now
         and (not a.sign_in_order or not exists (
           select 1 from public.agreement_signers p where p.workspace_id = s.workspace_id and p.agreement_id = s.agreement_id
             and p.position < s.position and p.signed_at is null
         ))
         and not exists (select 1 from public.email_outbox m where m.workspace_id = s.workspace_id
           and m.agreement_id = s.agreement_id and m.signer_id = s.id
           and m.kind = 'signing_reminder' and m.status in ('pending', 'sending'))
       order by greatest(s.last_reminder_at, s.invited_at), s.agreement_id, s.position
       limit 20 for no key update of a skip locked
  loop
    if public.queue_signer_reminder(v_due.workspace_id, v_due.sender_id, v_due.id, v_due.signer_id, false) then
      v_reminded := v_reminded + 1;
    end if;
  end loop;
  return jsonb_build_object('expired', v_expired, 'reminders', v_reminded);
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
  v_paused boolean;
begin
  if p_agreement_id is not null then
    select a.* into v_agreement from public.agreements a
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
     for no key update;
    if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
    v_paused := public.lock_workspace_sending_pause(p_workspace_id);
  else
    v_paused := false;
  end if;
  return query
  with due as (
    select m.id, m.status = 'sending' and
      (m.handoff_claim_token is not null or m.kind in ('usage_notice', 'abuse_report')) as unanswered
      from public.email_outbox m
     where m.workspace_id = p_workspace_id
       and (m.agreement_id = p_agreement_id or (p_agreement_id is null and m.agreement_id is null))
       and (not v_paused or not public.mail_blocked_during_pause(m.kind, m.copy_recipient_id, m.event_id,
         m.workspace_id, m.agreement_id))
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
         handoff_claim_token = case when due.unanswered then m.handoff_claim_token end,
         claimed_at = clock_timestamp(), attempts = m.attempts + 1
    from due where m.id = due.id
  returning m.id, m.claim_token, m.claimed_at, m.attempts, due.unanswered,
            m.message, m.kind, m.event_id, m.signer_id, m.member_id, m.copy_recipient_id;
end;
$$;
