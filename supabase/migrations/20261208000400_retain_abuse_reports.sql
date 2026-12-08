-- Keep the opaque report-link ID and minimal operator context after agreement erasure.
create table public.abuse_report_tombstones (
  agreement_id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null,
  sender_id uuid not null,
  sent_at timestamptz not null
);
alter table public.abuse_report_tombstones enable row level security;
revoke all on public.abuse_report_tombstones from public, anon, authenticated, service_role;
grant select on public.abuse_report_tombstones to service_role;

create view public.abuse_report_subjects with (security_invoker = true) as
select a.id as agreement_id, a.workspace_id, a.title, coalesce(sent.actor_member_id, a.sender_id) as sender_id, a.sent_at
  from public.agreements a
  left join lateral (
    select e.actor_member_id from public.agreement_events e
     where e.workspace_id = a.workspace_id and e.agreement_id = a.id and e.kind = 'sent'
     order by e.at, e.id limit 1
  ) sent on true
 where a.sent_at is not null
union all
select agreement_id, workspace_id, title, sender_id, sent_at from public.abuse_report_tombstones;
revoke all on public.abuse_report_subjects from public, anon, authenticated, service_role;
grant select on public.abuse_report_subjects to service_role;

create function public.retain_agreement_for_abuse_reports()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.abuse_report_tombstones (agreement_id, workspace_id, title, sender_id, sent_at)
  select s.agreement_id, s.workspace_id, s.title, s.sender_id, s.sent_at
    from public.abuse_report_subjects s
   where s.agreement_id = old.id and s.workspace_id = old.workspace_id
     and exists (select 1 from public.workspaces where id = old.workspace_id);
  return old;
end;
$$;
revoke all on function public.retain_agreement_for_abuse_reports() from public, anon, authenticated, service_role;
create trigger retain_agreement_for_abuse_reports before delete on public.agreements
  for each row when (old.sent_at is not null) execute function public.retain_agreement_for_abuse_reports();

alter table public.abuse_reports drop constraint abuse_reports_workspace_id_agreement_id_fkey,
  add constraint abuse_reports_workspace_fkey foreign key (workspace_id)
    references public.workspaces(id) on delete cascade;

-- Other receipts still require an agreement and follow its erasure.
alter table public.email_outbox alter column agreement_id drop not null;
update public.email_outbox set agreement_id = null where kind = 'abuse_report';
alter table public.email_outbox add constraint email_outbox_agreement_required
  check ((agreement_id is null) = (kind = 'abuse_report'));

create or replace function public.record_abuse_report(p_agreement_id uuid, p_reason text, p_message jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  workspace uuid;
  report uuid;
begin
  select a.workspace_id into workspace from public.agreements a
    where a.id = p_agreement_id and a.sent_at is not null for key share;
  if not found then
    select t.workspace_id into workspace from public.abuse_report_tombstones t
      join public.workspaces w on w.id = t.workspace_id
      where t.agreement_id = p_agreement_id for key share of w;
    if not found then return false; end if;
  end if;
  insert into public.abuse_reports (workspace_id, agreement_id, reason)
    values (workspace, p_agreement_id, p_reason)
    on conflict (workspace_id, agreement_id, reason) do nothing returning id into report;
  if report is not null then
    insert into public.email_outbox (workspace_id, kind, abuse_report_id, message)
      values (workspace, 'abuse_report', report, p_message);
  end if;
  return true;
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
    select m.id, m.status = 'sending' as unanswered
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
  if p_agreement_id is not null then
    perform 1 from public.agreements a
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
    if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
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
   where m.workspace_id = p_workspace_id and m.id = p_receipt_id
     and (m.agreement_id = p_agreement_id or (p_agreement_id is null and m.agreement_id is null))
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
