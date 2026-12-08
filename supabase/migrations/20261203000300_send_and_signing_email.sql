create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agreement_id uuid not null,
  event_id uuid not null,
  signer_id text not null,
  kind text not null default 'signing_request' check (kind = 'signing_request'),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  message jsonb,
  mailbox_message jsonb,
  attempts integer not null default 0 check (attempts >= 0),
  next_at timestamptz not null default now(),
  claim_token uuid,
  claimed_at timestamptz,
  sent_at timestamptz,
  provider_message_id text,
  last_failure text check (char_length(last_failure) <= 64),
  check ((status = 'sending') = (claim_token is not null)),
  check ((status = 'sending') = (claimed_at is not null)),
  check ((status = 'sent') = (sent_at is not null)),
  check (status not in ('sent', 'failed') or message is null),
  check (mailbox_message is null or status = 'sent'),
  unique (workspace_id, agreement_id, event_id, kind, signer_id),
  foreign key (workspace_id, agreement_id, event_id)
    references public.agreement_events (workspace_id, agreement_id, id) on delete cascade,
  foreign key (workspace_id, agreement_id, signer_id)
    references public.agreement_signers (workspace_id, agreement_id, id) deferrable initially deferred
);

create index if not exists email_outbox_due_idx
  on public.email_outbox (workspace_id, agreement_id, next_at, id)
  where status in ('pending', 'sending');

create index if not exists email_outbox_signer_idx
  on public.email_outbox (workspace_id, agreement_id, signer_id);

alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from public, anon, authenticated, service_role;
grant select, insert, update on public.email_outbox to service_role;

-- service_role writes the event and can insert its receipts, so the trigger
-- uses invoker privileges. A self signer acts from their member account.
create or replace function public.queue_signing_email()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id)
  select new.workspace_id, new.agreement_id, new.id, s.id
    from public.agreement_signers s
   where s.workspace_id = new.workspace_id and s.agreement_id = new.agreement_id
     and s.member_id is null
  on conflict (workspace_id, agreement_id, event_id, kind, signer_id) do nothing;
  return new;
end;
$$;

revoke all on function public.queue_signing_email() from public, anon, authenticated;
grant execute on function public.queue_signing_email() to service_role;

drop trigger if exists agreement_sent_queues_email on public.agreement_events;
create trigger agreement_sent_queues_email
  after insert on public.agreement_events for each row
  when (new.kind = 'sent') execute function public.queue_signing_email();

-- Send validates the saved, frozen document and draft in Node. The row lock
-- and revision fence make that validation apply to exactly the draft we send.
-- p_deliveries holds one hash per signer and a rendered message per invitee.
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

  -- Counting the updated signers also catches duplicate or unknown delivery IDs.
  update public.agreement_signers s
     set token_hash = d.token_hash
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, token_hash text, message jsonb)
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
     and s.id = d.signer_id and d.token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics v_delivery_count = row_count;
  if v_delivery_count <> v_signer_count or jsonb_array_length(p_deliveries) <> v_signer_count then
    raise exception 'signer_deliveries_do_not_match' using errcode = 'PT400';
  end if;

  v_sent_at := clock_timestamp();
  update public.agreements a
     set status = 'waiting', sent_at = v_sent_at, revision = a.revision + 1
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
   returning a.* into v_agreement;

  insert into public.agreement_events (workspace_id, agreement_id, kind, at, ip, user_agent)
  values (p_workspace_id, p_agreement_id, 'sent', v_sent_at, p_ip, p_user_agent)
  returning id into v_event_id;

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

  return v_agreement;
end;
$$;

create or replace function public.claim_signing_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer,
  unanswered boolean, message jsonb, recipient_email text
)
language plpgsql security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.agreements a
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
  ) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  return query
  with due as (
    select m.id, m.status = 'sending' as unanswered
      from public.email_outbox m
     where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id
       and m.message is not null
       and ((m.status = 'pending' and m.next_at <= now())
            or (m.status = 'sending' and m.claimed_at <= now() - interval '5 minutes'))
     order by m.next_at, m.id
     limit 1 for update of m skip locked
  ), claimed as (
    update public.email_outbox m
       set status = 'sending', claim_token = gen_random_uuid(),
           claimed_at = clock_timestamp(), attempts = m.attempts + 1
      from due
     where m.id = due.id
     returning m.id, m.claim_token, m.claimed_at, m.attempts, due.unanswered, m.message, m.signer_id
  )
  select c.id, c.claim_token, c.claimed_at, c.attempts, c.unanswered, c.message, s.email
    from claimed c
    join public.agreement_signers s
      on s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = c.signer_id;
end;
$$;

-- A successful receipt and its email event commit together. The development
-- adapter retains the delivered message in the mailbox in that same write.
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
  if not exists (
    select 1 from public.agreements a
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
  ) then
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

  if v_success then
    insert into public.agreement_events (workspace_id, agreement_id, kind, signer_id, at)
    values (p_workspace_id, p_agreement_id, 'emailed', v_receipt.signer_id, v_receipt.sent_at);
  end if;
  return true;
end;
$$;

revoke all on function public.send_agreement(uuid, uuid, uuid, integer, jsonb, inet, text),
  public.claim_signing_email(uuid, uuid, uuid),
  public.finish_signing_email(uuid, uuid, uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.send_agreement(uuid, uuid, uuid, integer, jsonb, inet, text),
  public.claim_signing_email(uuid, uuid, uuid),
  public.finish_signing_email(uuid, uuid, uuid, uuid, uuid, text, text, text)
  to service_role;
