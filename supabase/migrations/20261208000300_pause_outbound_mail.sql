-- Agreement actions take the agreement lock first, as Send does. A scheduler
-- batch skips a busy workspace rather than waiting while holding other locks.
create function public.lock_workspace_sending_pause(p_workspace_id uuid, p_skip_locked boolean default false)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_skip_locked then
    perform 1 from public.workspaces where id = p_workspace_id for no key update skip locked;
  else
    perform 1 from public.workspaces where id = p_workspace_id for no key update;
  end if;
  if not found then return true; end if;
  return exists (select 1 from public.workspace_agreement_limits
    where workspace_id = p_workspace_id and pause_reason is not null);
end;
$$;

create function public.mail_blocked_during_pause(
  p_kind text, p_copy_recipient_id text, p_event_id uuid, p_workspace_id uuid, p_agreement_id uuid
)
returns boolean language sql stable security invoker set search_path = '' as $$
  select p_kind in ('signing_request', 'signing_reminder', 'agreement_voided') or
    (p_kind = 'completion' and p_copy_recipient_id is not null and exists (
       select 1 from public.agreement_events e where e.workspace_id = p_workspace_id
         and e.agreement_id = p_agreement_id and e.id = p_event_id and e.kind = 'copy_requested'
    ));
$$;

revoke all on function public.lock_workspace_sending_pause(uuid,boolean),
  public.mail_blocked_during_pause(text,text,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.lock_workspace_sending_pause(uuid,boolean),
  public.mail_blocked_during_pause(text,text,uuid,uuid,uuid) to service_role;

-- Paused receipts must not take up every slot of the cron drain.
create view public.deliverable_email_outbox with (security_invoker = true) as
select m.id, m.workspace_id, m.agreement_id, m.status, m.next_at, m.claimed_at, m.claim_token
  from public.email_outbox m
 where not public.mail_blocked_during_pause(m.kind, m.copy_recipient_id, m.event_id, m.workspace_id, m.agreement_id)
    or not exists (select 1 from public.workspace_agreement_limits l
         where l.workspace_id = m.workspace_id and l.pause_reason is not null);
revoke all on public.deliverable_email_outbox from public, anon, authenticated, service_role;
grant select on public.deliverable_email_outbox to service_role;

create or replace function public.update_agreement_schedule(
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
  if public.lock_workspace_sending_pause(p_workspace_id) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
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

create or replace function public.retry_ordered_invitation(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_signer_id text,
  p_receipt_id uuid, p_identity_version integer, p_message jsonb, p_token_hash text, p_link_seed text
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_now timestamptz;
  v_replace_link boolean;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if public.lock_workspace_sending_pause(p_workspace_id) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  v_now := clock_timestamp();
  if not v_agreement.sign_in_order or v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= v_now then return false; end if;

  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found or v_signer.identity_version is distinct from p_identity_version
      or v_signer.signed_at is not null or v_signer.invited_at is not null or v_signer.bounced_at is not null
      or v_signer.last_manual_reminder_at + interval '24 hours' > v_now
      or exists (
        select 1 from public.agreement_signers s
         where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
           and s.position < v_signer.position and s.signed_at is null
      ) then return false; end if;

  if p_message -> 'ordered_turn' is distinct from 'true'::jsonb then return false; end if;
  if v_signer.member_id is null and v_signer.link_seed is not null and
      (v_signer.link_seed is distinct from p_link_seed or v_signer.token_hash is distinct from p_token_hash) then
    return false;
  end if;
  -- The old terminal receipt scrubbed its payload. Only pre-seed external links need a new bearer.
  v_replace_link := v_signer.member_id is null and v_signer.link_seed is null;
  update public.email_outbox m
     set status = 'pending', attempts = 0, message = p_message, next_at = v_now, last_failure = null,
         identity_version = m.identity_version + case when v_replace_link then 1 else 0 end
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.id = p_receipt_id
     and m.signer_id = p_signer_id and m.identity_version = p_identity_version
     and m.kind = 'signing_request' and m.status = 'failed' and m.last_failure = 'delivery_unconfirmed';
  if not found then return false; end if;

  if v_replace_link then
    if v_signer.token_hash is not null then
      insert into public.revoked_signing_links (workspace_id, agreement_id, token_hash)
      values (p_workspace_id, p_agreement_id, v_signer.token_hash);
    end if;
    delete from public.agreement_signing_drafts d
     where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  end if;
  update public.agreement_signers s
     set last_manual_reminder_at = v_now,
         identity_version = s.identity_version + case when v_replace_link then 1 else 0 end,
         token_hash = case when v_replace_link then p_token_hash else s.token_hash end,
         link_seed = case when v_replace_link then p_link_seed else s.link_seed end
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  return true;
end;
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
    on conflict do nothing;
  end if;

  return new;
end;
$$;
