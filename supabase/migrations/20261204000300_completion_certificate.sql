alter table public.agreements
  add column certificate_required boolean not null default false,
  add column certificate_sha256 text check (certificate_sha256 ~ '^[0-9a-f]{64}$'),
  add column certificate_byte_size integer check (certificate_byte_size > 0),
  add column combined_byte_size integer check (combined_byte_size > 0),
  add constraint agreements_certificate_check check (
    (not certificate_required or status in ('completed', 'voided'))
    and (certificate_sha256 is null) = (certificate_byte_size is null)
    and (certificate_sha256 is null or certificate_required)
    and (combined_byte_size is null or certificate_sha256 is not null)
  );

create index agreements_certificate_due_idx on public.agreements (completed_at)
  where status = 'completed' and certificate_required and certificate_sha256 is null;

alter table public.documents add column original_pdf_available boolean not null default false;

-- Preserve the existing signature during the development site's rolling deploy.
create function public.finalize_agreement(
  p_workspace_id uuid, p_agreement_id uuid, p_sha256 text, p_byte_size integer,
  p_seal_time_source text, p_sealed_at timestamptz, p_with_certificate boolean
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
begin
  -- Hold the same lock as the old entry point so a retry never opts a legacy row in.
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if v_agreement.status = 'waiting' then
    perform public.finalize_agreement(p_workspace_id, p_agreement_id, p_sha256, p_byte_size,
      p_seal_time_source, p_sealed_at);
    if p_with_certificate then
      update public.agreements a set certificate_required = true
       where a.workspace_id = p_workspace_id and a.id = p_agreement_id returning a.* into v_agreement;
    else
      select a.* into strict v_agreement from public.agreements a
       where a.workspace_id = p_workspace_id and a.id = p_agreement_id;
    end if;
    return v_agreement;
  end if;
  return public.finalize_agreement(p_workspace_id, p_agreement_id, p_sha256, p_byte_size,
    p_seal_time_source, p_sealed_at);
end;
$$;

-- An older drain can continue to handle invitations and legacy receipts. New
-- completion receipts are only claimable by the worker that understands proof.
create function public.claim_agreement_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_invitations boolean, p_completion_proof boolean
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
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  return query
  with due as (
    select m.id, m.status = 'sending' as unanswered
      from public.email_outbox m
     where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
       and (m.kind = 'signing_request') = p_invitations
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
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_invitations boolean
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer, unanswered boolean,
  message jsonb, kind text, event_id uuid, signer_id text, member_id uuid, copy_recipient_id text
)
language sql security invoker
set search_path = ''
as $$
  select * from public.claim_agreement_email(p_workspace_id, p_member_id, p_agreement_id, p_invitations, false);
$$;

alter table public.agreement_copy_recipients
  add column requested_by_member_id uuid,
  add constraint agreement_copy_recipients_requested_by_fkey
    foreign key (workspace_id, requested_by_member_id) references public.workspace_members (workspace_id, id);

drop index public.agreement_copy_recipients_email_idx;
create unique index agreement_copy_recipients_email_idx
  on public.agreement_copy_recipients (workspace_id, agreement_id, lower(email))
  where requested_by_member_id is null;

alter table public.agreement_events
  drop constraint agreement_events_kind_check,
  add constraint agreement_events_kind_check check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'field_filled', 'signed', 'completed', 'emailed',
    'copy_requested'
  )),
  add column requested_copy_recipient_id text,
  add constraint agreement_events_requested_copy_fkey
    foreign key (workspace_id, agreement_id, requested_copy_recipient_id)
    references public.agreement_copy_recipients (workspace_id, agreement_id, id) deferrable initially deferred,
  add constraint agreement_events_requested_copy_check check (
    (kind = 'copy_requested') = (requested_copy_recipient_id is not null)
    and (kind <> 'copy_requested' or (actor_method = 'member' and signer_id is null))
  );

create index agreement_events_copy_day_idx on public.agreement_events (workspace_id, agreement_id, at)
  where kind = 'copy_requested';

create function public.queue_completed_agreement_copy(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid,
  p_name text, p_email text, p_ip inet, p_user_agent text
)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
  v_copy text := gen_random_uuid()::text;
  v_event uuid;
  v_now timestamptz;
  v_from timestamptz;
  v_until timestamptz;
  v_timezone text;
begin
  -- Completed visibility currently belongs to the sender. Keep the scope check
  -- at the write boundary, with the cap and allocation under the agreement lock.
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
     and a.sender_id = p_member_id and a.status = 'completed' and a.certificate_required
   for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  select w.timezone into strict v_timezone from public.workspaces w where w.id = p_workspace_id;
  v_now := clock_timestamp();
  v_from := date_trunc('day', v_now, v_timezone);
  v_until := ((v_from at time zone v_timezone) + interval '1 day') at time zone v_timezone;
  if (select count(*) from public.agreement_events e
       where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
         and e.kind = 'copy_requested' and e.at >= v_from and e.at < v_until) >= 20 then
    return false;
  end if;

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

revoke all on function public.finalize_agreement(uuid, uuid, text, integer, text, timestamptz, boolean),
  public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean),
  public.queue_completed_agreement_copy(uuid, uuid, uuid, text, text, inet, text)
  from public, anon, authenticated;
grant execute on function public.finalize_agreement(uuid, uuid, text, integer, text, timestamptz, boolean),
  public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean),
  public.queue_completed_agreement_copy(uuid, uuid, uuid, text, text, inet, text)
  to service_role;
