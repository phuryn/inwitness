alter table public.agreements
  add column deadline_days integer not null default 30 check (deadline_days between 1 and 365),
  add column reminder_days integer not null default 3 check (reminder_days between 0 and 365),
  add column expires_at timestamptz,
  drop constraint agreements_status_check,
  add constraint agreements_status_check check (status in ('draft', 'waiting', 'completed', 'declined', 'voided', 'expired')),
  drop constraint agreements_closed_check,
  add constraint agreements_closed_check check (
    (closed_by_name is not null) = (closed_at is not null and status in ('declined', 'voided'))
    and (status not in ('declined', 'expired') or closed_at is not null)
    and (closed_at is null or (status in ('declined', 'voided', 'expired') and completion_event_id is null))
  );

-- Use elapsed days. UTC arithmetic gives the same instant across DST transitions.
update public.agreements set expires_at = sent_at + deadline_days * interval '24 hours'
 where status = 'waiting' and sent_at is not null;

create function public.set_agreement_deadline()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.sent_at is not null and (old.sent_at is null or new.deadline_days is distinct from old.deadline_days) then
    new.expires_at := new.sent_at + new.deadline_days * interval '24 hours';
  end if;
  return new;
end;
$$;

create trigger agreement_sets_deadline before update of sent_at, deadline_days on public.agreements
  for each row execute function public.set_agreement_deadline();

create index agreements_expiry_due_idx on public.agreements (expires_at, id)
  where status = 'waiting' and completion_event_id is null;

alter table public.agreement_signers
  add column identity_version integer not null default 0,
  add column link_seed text check (link_seed ~ '^[0-9a-f]{48}$'),
  add column invited_at timestamptz,
  add column bounced_at timestamptz,
  add column last_reminder_at timestamptz,
  add column last_manual_reminder_at timestamptz;

create index agreement_signers_reminder_candidates_idx on public.agreement_signers
  (greatest(last_reminder_at, invited_at), agreement_id, position)
  where signed_at is null and bounced_at is null and invited_at is not null;

alter table public.agreement_signing_drafts add column identity_version integer not null default 0;

create table public.revoked_signing_links (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  workspace_id uuid not null,
  agreement_id uuid not null,
  foreign key (workspace_id, agreement_id) references public.agreements (workspace_id, id) on delete cascade
);
alter table public.revoked_signing_links enable row level security;
revoke all on public.revoked_signing_links from public, anon, authenticated, service_role;
grant select, insert on public.revoked_signing_links to service_role;

alter table public.agreement_events
  add column identity_version integer not null default 0,
  add column signer_name text,
  add column signer_email text,
  add column previous_name text,
  add column previous_email text,
  drop constraint agreement_events_kind_check,
  add constraint agreement_events_kind_check check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'field_filled', 'signed',
    'completed', 'emailed', 'copy_requested', 'order_set', 'declined', 'voided',
    'expired', 'reminded', 'corrected', 'bounced'
  )),
  drop constraint agreement_events_email_check,
  add constraint agreement_events_email_check check (
    (kind in ('emailed', 'reminded') and email_receipt_id is not null and email_kind is not null
      and email_kind in ('signing_request', 'signer_signed', 'completion', 'agreement_declined',
        'agreement_voided', 'signing_reminder', 'agreement_expired', 'invitation_bounced')
      and num_nonnulls(signer_id, email_member_id, email_copy_recipient_id) = 1)
    or num_nonnulls(email_receipt_id, email_kind, email_member_id, email_copy_recipient_id, provider_message_id) = 0
  );

drop index public.agreement_events_signer_lifecycle_once_idx;
create unique index agreement_events_signer_lifecycle_once_idx
  on public.agreement_events (workspace_id, agreement_id, signer_id, kind, identity_version)
  where kind in ('opened', 'consented', 'signed');

alter table public.email_outbox
  add column identity_version integer not null default 0,
  add column manual_reminder boolean not null default false,
  alter column event_id drop not null,
  add constraint email_outbox_agreement_fkey foreign key (workspace_id, agreement_id)
    references public.agreements (workspace_id, id) on delete cascade,
  add constraint email_outbox_event_required check ((kind = 'signing_reminder') = (event_id is null)),
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in (
    'signing_request', 'signer_signed', 'completion', 'agreement_declined', 'agreement_voided',
    'signing_reminder', 'agreement_expired', 'invitation_bounced'
  )),
  drop constraint email_outbox_recipient_check,
  add constraint email_outbox_recipient_check check (
    num_nonnulls(signer_id, member_id, copy_recipient_id) = 1
    and (kind not in ('signing_request', 'signing_reminder') or signer_id is not null)
    and (kind not in ('signer_signed', 'agreement_declined', 'invitation_bounced') or member_id is not null)
    and (kind <> 'agreement_voided' or member_id is null)
  );

create index email_invitation_provider_id_idx on public.email_outbox (provider_message_id)
  where kind = 'signing_request' and provider_message_id is not null;
create unique index email_reminder_in_flight_idx on public.email_outbox (workspace_id, agreement_id, signer_id)
  where kind = 'signing_reminder' and status in ('pending', 'sending');

update public.agreement_signers s set invited_at = m.sent_at
  from public.email_outbox m
 where m.workspace_id = s.workspace_id and m.agreement_id = s.agreement_id and m.signer_id = s.id
   and m.kind = 'signing_request' and m.status = 'sent'
   -- The old production receipt scrubbed its URL. The development mailbox kept it.
   and (m.mailbox_message is not null or s.member_id is not null);

-- Preserve the existing Send API for the deployed app during the migration.
create function public.send_scheduled_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_revision integer,
  p_deliveries jsonb, p_ip inet, p_user_agent text, p_deadline_days integer, p_reminder_days integer
)
returns public.agreements language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
begin
  if p_deadline_days is null or p_deadline_days not between 1 and 365
      or p_reminder_days is null or p_reminder_days not between 0 and 365 then
    raise exception 'invalid_schedule' using errcode = 'PT400';
  end if;

  v_agreement := public.send_agreement(
    p_workspace_id, p_member_id, p_agreement_id, p_revision, p_deliveries, p_ip, p_user_agent
  );
  update public.agreements a set deadline_days = p_deadline_days, reminder_days = p_reminder_days
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id returning a.* into v_agreement;
  update public.agreement_signers s set link_seed = d.link_seed
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, link_seed text)
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = d.signer_id;
  return v_agreement;
end;
$$;

create function public.update_agreement_schedule(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_deadline_days integer, p_reminder_days integer
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= clock_timestamp() then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;
  if p_deadline_days is null or p_deadline_days not between v_agreement.deadline_days and 365
      or p_reminder_days is null or p_reminder_days not between 0 and 365 then
    raise exception 'invalid_schedule' using errcode = 'PT400';
  end if;
  update public.agreements a set deadline_days = p_deadline_days, reminder_days = p_reminder_days
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id;
  if p_reminder_days = 0 then
    update public.email_outbox m
       set status = 'failed', last_failure = 'reminders_disabled', message = null, claim_token = null, claimed_at = null
     where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.kind = 'signing_reminder'
       and not m.manual_reminder and m.status in ('pending', 'sending');
  end if;
end;
$$;

-- Call while holding the agreement's lock, before taking any outbox row lock.
create function public.stop_signing_delivery(p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_reason text)
returns void language sql security invoker set search_path = '' as $$
  update public.email_outbox m
     set status = 'failed', last_failure = p_reason, message = null, claim_token = null, claimed_at = null
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
     and (p_signer_id is null or m.signer_id = p_signer_id)
     and m.kind in ('signing_request', 'signing_reminder') and m.status in ('held', 'pending', 'sending');
$$;

create function public.queue_signer_reminder(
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
    if v_signer.last_manual_reminder_at + interval '24 hours' > v_now then return false; end if;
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

create function public.expire_due_agreement(p_workspace_id uuid, p_agreement_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.agreements a set status = 'expired', closed_at = a.expires_at, revision = a.revision + 1
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.status = 'waiting'
     and a.completion_event_id is null and a.expires_at <= clock_timestamp();
  if not found then return false; end if;
  insert into public.agreement_events (workspace_id, agreement_id, kind, at)
  values (p_workspace_id, p_agreement_id, 'expired', clock_timestamp());
  return true;
end;
$$;

create function public.run_agreement_schedule()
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

  for v_due in select a.workspace_id, a.id, a.sender_id, s.id as signer_id
        from public.agreements a join public.agreement_signers s on s.workspace_id = a.workspace_id and s.agreement_id = a.id
       where a.status = 'waiting' and a.completion_event_id is null and a.expires_at > v_now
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

create function public.correct_agreement_signer(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_signer_id text, p_identity_version integer,
  p_name text, p_email text, p_display_email text, p_old_name text, p_old_email text, p_new_member_id uuid,
  p_token_hash text, p_link_seed text, p_message jsonb, p_ip inet, p_user_agent text
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_event_id uuid;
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
    invited_at = null, bounced_at = null, last_reminder_at = null
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, actor_method, actor_member_id, ip, user_agent,
    at, identity_version, signer_name, signer_email, previous_name, previous_email
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'corrected', 'member', p_member_id, p_ip, p_user_agent,
    clock_timestamp(), v_signer.identity_version + 1, p_name, p_display_email,
    coalesce(v_signer.name, p_old_name), coalesce(v_signer.display_email, v_signer.email, p_old_email))
  returning id into v_event_id;
  insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id, status, message, identity_version)
  values (p_workspace_id, p_agreement_id, v_event_id, p_signer_id,
    case when v_agreement.sign_in_order and exists (
      select 1 from public.agreement_signers s where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
        and s.position < v_signer.position and s.signed_at is null
    ) then 'held' else 'pending' end, p_message, v_signer.identity_version + 1);
end;
$$;

-- The provider ID is the only externally supplied lookup key. Scope all writes
-- to the workspace, agreement and signer version of that one invitation.
create function public.mark_invitation_bounced(p_receipt_id uuid, p_agreement_id uuid, p_workspace_id uuid)
returns public.agreements language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_receipt public.email_outbox;
  v_signer public.agreement_signers;
  v_event_id uuid;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for no key update;
  if not found then return null; end if;
  select m.* into v_receipt from public.email_outbox m
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.id = p_receipt_id
     and m.kind = 'signing_request';
  if not found then return null; end if;
  update public.agreement_signers s set bounced_at = clock_timestamp()
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = v_receipt.signer_id
     and s.identity_version = v_receipt.identity_version and s.bounced_at is null
   returning s.* into v_signer;
  if not found then return null; end if;
  perform public.stop_signing_delivery(p_workspace_id, p_agreement_id, v_signer.id, 'invitation_bounced');
  insert into public.agreement_events (
    workspace_id, agreement_id, kind, signer_id, at, identity_version, signer_name, signer_email
  ) values (p_workspace_id, p_agreement_id, 'bounced', v_signer.id, v_signer.bounced_at,
    v_signer.identity_version, v_signer.name, v_signer.display_email)
  returning id into v_event_id;
  insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, member_id)
  values (p_workspace_id, p_agreement_id, v_event_id, 'invitation_bounced', v_agreement.sender_id);
  return v_agreement;
end;
$$;

create function public.record_postmark_bounce(p_provider_message_id text)
returns public.agreements language plpgsql security invoker set search_path = '' as $$
declare
  v_receipt public.email_outbox;
begin
  select m.* into strict v_receipt from public.email_outbox m
   where m.provider_message_id = p_provider_message_id and m.kind = 'signing_request' and m.status = 'sent';
  return public.mark_invitation_bounced(v_receipt.id, v_receipt.agreement_id, v_receipt.workspace_id);
exception when no_data_found or too_many_rows then
  return null;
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
  else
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
    on conflict do nothing;
  end if;

  return new;
end;
$$;

create function public.stop_closed_signing_delivery()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.kind = 'expired' then
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, member_id)
    select a.workspace_id, a.id, new.id, 'agreement_expired', a.sender_id
      from public.agreements a where a.workspace_id = new.workspace_id and a.id = new.agreement_id;
    -- The spec's expiry email goes to the sender. Invited signers see the
    -- dated closure notice at their original link.
  end if;
  perform public.stop_signing_delivery(new.workspace_id, new.agreement_id,
    case when new.kind = 'signed' then new.signer_id end,
    case when new.kind = 'signed' then 'signer_finished' else 'agreement_closed' end);
  return new;
end;
$$;

create trigger agreement_stops_signing_delivery after insert on public.agreement_events for each row
  when (new.kind in ('signed', 'declined', 'voided', 'expired', 'completed'))
  execute function public.stop_closed_signing_delivery();


-- Snapshot the identity that performed each action. A correction starts a new
-- consent and draft lifecycle while keeping the original person's events.
create function public.snapshot_event_signer()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.signer_id is not null and new.kind not in ('corrected', 'bounced') then
    select s.identity_version, s.name, coalesce(s.display_email, s.email)
      into new.identity_version, new.signer_name, new.signer_email from public.agreement_signers s
     where s.workspace_id = new.workspace_id and s.agreement_id = new.agreement_id and s.id = new.signer_id;
  end if;
  return new;
end;
$$;

create trigger agreement_event_snapshots_signer before insert on public.agreement_events
  for each row execute function public.snapshot_event_signer();

create or replace function public.lock_waiting_signer(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text
)
returns public.agreement_signers
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for no key update;
  if not found or v_agreement.status = 'draft' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if v_agreement.status <> 'waiting' or (v_agreement.completion_event_id is null
      and v_agreement.expires_at <= clock_timestamp()) then
    raise exception 'agreement_closed' using errcode = 'PT410';
  end if;
  if v_agreement.sign_in_order and v_signer.signed_at is null and exists (
    select 1 from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
       and s.position < v_signer.position and s.signed_at is null
  ) then
    raise exception 'not_your_turn' using errcode = 'PT423';
  end if;
  return v_signer;
end;
$$;

drop function public.close_agreement(uuid, uuid, text, text, uuid, text, text, inet, text);
create function public.close_agreement(
  p_workspace_id uuid, p_agreement_id uuid, p_kind text, p_signer_id text, p_actor_member_id uuid,
  p_actor_name text, p_reason text, p_ip inet, p_user_agent text, p_identity_version integer default 0
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_closed_at timestamptz;
  v_reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
begin
  if p_kind is null or p_kind not in ('declined', 'voided')
      or v_reason is null or char_length(v_reason) not between 1 and 500 then
    raise exception 'invalid_closure' using errcode = 'PT400';
  end if;

  if p_kind = 'declined' then
    v_signer := public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
    if v_signer.identity_version is distinct from p_identity_version then
      raise exception 'signer_changed' using errcode = 'PT410';
    end if;
    if v_signer.member_id is not null and v_signer.member_id is distinct from p_actor_member_id then
      raise exception 'not_found' using errcode = 'PT404';
    end if;
    if v_signer.signed_at is not null then
      raise exception 'already_signed' using errcode = 'PT409';
    end if;
  end if;

  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
     and (p_kind = 'declined' or (a.sender_id = p_actor_member_id and p_signer_id is null))
   for no key update;
  if not found or v_agreement.status = 'draft' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  -- The last Finish claims completion before publication. That signature wins.
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= clock_timestamp() then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;

  v_closed_at := clock_timestamp();
  update public.agreements a
     set status = p_kind, closed_at = v_closed_at,
         closed_by_name = coalesce(v_signer.name, nullif(btrim(p_actor_name), '')),
         revision = a.revision + 1
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id returning a.* into v_agreement;
  insert into public.agreement_events (
    workspace_id, agreement_id, kind, signer_id, at, ip, user_agent, actor_method, actor_member_id, closure_reason
  ) values (
    p_workspace_id, p_agreement_id, p_kind, p_signer_id, v_closed_at, p_ip, p_user_agent,
    case when p_actor_member_id is null then 'email_link' else 'member' end, p_actor_member_id, v_reason
  );
  return v_agreement;
end;
$$;

drop function public.record_signer_activity(uuid, uuid, text, text, inet, text, uuid, integer);
create function public.record_signer_activity(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_kind text,
  p_ip inet, p_user_agent text, p_actor_member_id uuid default null, p_consent_version integer default 1, p_identity_version integer default 0
)
returns void
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_member_id uuid;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT410';
  end if;
  if p_kind is null or p_kind not in ('opened', 'consented') then
    raise exception 'invalid_signer_activity' using errcode = 'PT400';
  end if;
  if v_signer.signed_at is not null then
    return;
  end if;
  if p_kind = 'consented' and not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.identity_version = v_signer.identity_version and e.kind = 'opened'
  ) then
    raise exception 'signer_has_not_opened' using errcode = 'PT409';
  end if;

  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id, consent_version
  ) values (p_workspace_id, p_agreement_id, p_signer_id, p_kind, clock_timestamp(), p_ip, p_user_agent,
    case when v_member_id is null then 'email_link' else 'member' end, v_member_id,
    case when p_kind = 'consented' then p_consent_version end)
  on conflict (workspace_id, agreement_id, signer_id, kind, identity_version)
    where kind in ('opened', 'consented', 'signed') do nothing;
end;
$$;

drop function public.save_signing_draft(uuid, uuid, text, integer, jsonb, text, inet, text, uuid);
create function public.save_signing_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_style text, p_ip inet default null, p_user_agent text default null,
  p_actor_member_id uuid default null, p_identity_version integer default 0
)
returns public.agreement_signing_drafts
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_draft public.agreement_signing_drafts;
  v_member_id uuid;
  v_evidence jsonb;
  v_fields jsonb;
  v_style jsonb;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT410';
  end if;
  if v_signer.signed_at is not null then
    raise exception 'signer_already_signed' using errcode = 'PT409';
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.identity_version = v_signer.identity_version and e.kind = 'consented'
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
  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  v_evidence := jsonb_build_object('at', clock_timestamp(), 'ip', p_ip, 'user_agent', p_user_agent,
    'actor_method', case when v_member_id is null then 'email_link' else 'member' end, 'actor_member_id', v_member_id);
  select coalesce(jsonb_object_agg(v.key, case
      when v.value is distinct from v_draft.field_values -> v.key then v_evidence
      else v_draft.field_evidence -> v.key end) filter (
        where v.value is distinct from v_draft.field_values -> v.key or v_draft.field_evidence ? v.key
      ), '{}'::jsonb)
    into v_fields from jsonb_each(p_values) as v(key, value);
  v_style := case when p_style is null then null
    when p_style is distinct from v_draft.adopted_style then v_evidence else v_draft.style_evidence end;

  insert into public.agreement_signing_drafts (
    workspace_id, agreement_id, signer_id, revision, field_values, adopted_style, field_evidence, style_evidence, identity_version
  ) values (p_workspace_id, p_agreement_id, p_signer_id, p_revision + 1, p_values, p_style, v_fields, v_style,
    v_signer.identity_version)
  on conflict (workspace_id, agreement_id, signer_id) do update
    set revision = excluded.revision, field_values = excluded.field_values, adopted_style = excluded.adopted_style,
        field_evidence = excluded.field_evidence, style_evidence = excluded.style_evidence
  returning * into v_draft;
  return v_draft;
end;
$$;

drop function public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text, uuid);
create function public.finish_signing(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text,
  p_actor_member_id uuid default null, p_identity_version integer default 0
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
  v_member_id uuid;
  v_actor_method text;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT410';
  end if;
  if v_signer.signed_at is not null then
    return query select v_signer.signed_at, false;
    return;
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.identity_version = v_signer.identity_version and e.kind = 'consented'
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
  if exists (select 1 from public.agreements a where a.workspace_id = p_workspace_id and a.id = p_agreement_id
      and a.completion_event_id is null and a.expires_at <= v_signed_at) then
    raise exception 'agreement_closed' using errcode = 'PT410';
  end if;
  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  v_actor_method := case when v_member_id is null then 'email_link' else 'member' end;

  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id,
    field_id, field_type, field_label, field_page, field_source
  )
  select f.workspace_id, f.agreement_id, f.signer_id, 'field_filled',
         coalesce((e.context ->> 'at')::timestamptz, v_signed_at),
         case when e.context is null then p_ip else (e.context ->> 'ip')::inet end,
         case when e.context is null then p_user_agent else e.context ->> 'user_agent' end,
         coalesce(e.context ->> 'actor_method', v_actor_method),
         case when e.context is null then v_member_id else (e.context ->> 'actor_member_id')::uuid end,
         f.id, f.type, f.label, f.page,
         case when e.context is not null then 'save'
           when f.type in ('full_name', 'email', 'date_signed') then 'finish' else 'legacy_commit' end
    from public.agreement_fields f
    cross join lateral (select case
      when f.type in ('signature', 'initials') then v_draft.style_evidence
      else v_draft.field_evidence -> f.id end as context) e
   where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id and f.signer_id = p_signer_id
     and p_values ? f.id and p_values -> f.id not in ('""'::jsonb, 'false'::jsonb);

  update public.agreement_fields f set value = p_values -> f.id, filled_at = v_signed_at
   where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
     and f.signer_id = p_signer_id and p_values ? f.id;
  update public.agreement_signers s set signed_at = v_signed_at, adopted_style = v_draft.adopted_style
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  delete from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'signed', v_signed_at, p_ip, p_user_agent,
    v_actor_method, v_member_id)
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

create function public.claim_agreement_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_invitations boolean, p_completion_proof boolean, p_closures boolean, p_schedules boolean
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
  p_invitations boolean, p_completion_proof boolean, p_closures boolean
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer, unanswered boolean,
  message jsonb, kind text, event_id uuid, signer_id text, member_id uuid, copy_recipient_id text
)
language sql security invoker
set search_path = ''
as $$
  select * from public.claim_agreement_email(p_workspace_id, p_member_id, p_agreement_id,
    p_invitations, p_completion_proof, p_closures, false);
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

  if v_success then
    insert into public.agreement_events (
      workspace_id, agreement_id, kind, signer_id, at, actor_method, email_receipt_id,
      email_kind, email_member_id, email_copy_recipient_id, provider_message_id
    ) values (p_workspace_id, p_agreement_id, case when v_receipt.kind = 'signing_reminder' then 'reminded' else 'emailed' end, v_receipt.signer_id, v_receipt.sent_at, 'system',
      v_receipt.id, v_receipt.kind, v_receipt.member_id, v_receipt.copy_recipient_id, v_receipt.provider_message_id);
  end if;
  return true;
end;
$$;

revoke all on function public.set_agreement_deadline(),
  public.send_scheduled_agreement(uuid, uuid, uuid, integer, jsonb, inet, text, integer, integer),
  public.update_agreement_schedule(uuid, uuid, uuid, integer, integer),
  public.stop_signing_delivery(uuid, uuid, text, text),
  public.queue_signer_reminder(uuid, uuid, uuid, text, boolean),
  public.expire_due_agreement(uuid, uuid),
  public.run_agreement_schedule(),
  public.correct_agreement_signer(uuid, uuid, uuid, text, integer, text, text, text, text, text, uuid, text, text, jsonb, inet, text),
  public.mark_invitation_bounced(uuid, uuid, uuid),
  public.record_postmark_bounce(text),
  public.stop_closed_signing_delivery(),
  public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean, boolean, boolean),
  public.snapshot_event_signer(),
  public.close_agreement(uuid, uuid, text, text, uuid, text, text, inet, text, integer),
  public.record_signer_activity(uuid, uuid, text, text, inet, text, uuid, integer, integer),
  public.save_signing_draft(uuid, uuid, text, integer, jsonb, text, inet, text, uuid, integer),
  public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.set_agreement_deadline(),
  public.send_scheduled_agreement(uuid, uuid, uuid, integer, jsonb, inet, text, integer, integer),
  public.update_agreement_schedule(uuid, uuid, uuid, integer, integer),
  public.stop_signing_delivery(uuid, uuid, text, text),
  public.queue_signer_reminder(uuid, uuid, uuid, text, boolean),
  public.expire_due_agreement(uuid, uuid),
  public.run_agreement_schedule(),
  public.correct_agreement_signer(uuid, uuid, uuid, text, integer, text, text, text, text, text, uuid, text, text, jsonb, inet, text),
  public.mark_invitation_bounced(uuid, uuid, uuid),
  public.record_postmark_bounce(text),
  public.stop_closed_signing_delivery(),
  public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean, boolean, boolean),
  public.snapshot_event_signer(),
  public.close_agreement(uuid, uuid, text, text, uuid, text, text, inet, text, integer),
  public.record_signer_activity(uuid, uuid, text, text, inet, text, uuid, integer, integer),
  public.save_signing_draft(uuid, uuid, text, integer, jsonb, text, inet, text, uuid, integer),
  public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text, uuid, integer)
  to service_role;
