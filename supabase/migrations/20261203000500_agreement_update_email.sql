alter table public.email_outbox
  alter column signer_id drop not null,
  add column if not exists member_id uuid,
  add column if not exists copy_recipient_id text,
  add column if not exists download_token_hash text check (download_token_hash ~ '^[0-9a-f]{64}$'),
  add column if not exists download_expires_at timestamptz;

alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check
  check (kind in ('signing_request', 'signer_signed', 'completion'));

alter table public.email_outbox drop constraint if exists email_outbox_recipient_check;
alter table public.email_outbox add constraint email_outbox_recipient_check check (
  num_nonnulls(signer_id, member_id, copy_recipient_id) = 1
  and (kind <> 'signing_request' or signer_id is not null)
  and (kind <> 'signer_signed' or member_id is not null)
);

alter table public.email_outbox drop constraint if exists email_outbox_download_check;
alter table public.email_outbox add constraint email_outbox_download_check check (
  (download_token_hash is null) = (download_expires_at is null)
  and (download_token_hash is null or kind = 'completion')
);

alter table public.email_outbox drop constraint if exists email_outbox_member_fkey;
alter table public.email_outbox add constraint email_outbox_member_fkey
  foreign key (workspace_id, member_id) references public.workspace_members (workspace_id, id)
    deferrable initially deferred;

alter table public.email_outbox drop constraint if exists email_outbox_copy_recipient_fkey;
alter table public.email_outbox add constraint email_outbox_copy_recipient_fkey
  foreign key (workspace_id, agreement_id, copy_recipient_id)
    references public.agreement_copy_recipients (workspace_id, agreement_id, id) deferrable initially deferred;

create unique index if not exists email_outbox_member_receipt_idx
  on public.email_outbox (workspace_id, agreement_id, event_id, kind, member_id) where member_id is not null;

create unique index if not exists email_outbox_copy_receipt_idx
  on public.email_outbox (workspace_id, agreement_id, event_id, kind, copy_recipient_id)
  where copy_recipient_id is not null;

create unique index if not exists email_outbox_download_token_idx
  on public.email_outbox (download_token_hash) where download_token_hash is not null;

-- Receipt identities are created with the event. The sender who signed also
-- receives the sender's completion email, once. Resolve member addresses at send time.
create or replace function public.queue_agreement_update_email()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, member_id)
  select new.workspace_id, new.agreement_id, new.id,
         case when new.kind = 'signed' then 'signer_signed' else 'completion' end, a.sender_id
    from public.agreements a
   where a.workspace_id = new.workspace_id and a.id = new.agreement_id
     and (new.kind = 'completed' or (
       exists (
         select 1 from public.agreement_signers s
          where s.workspace_id = a.workspace_id and s.agreement_id = a.id
            and s.id = new.signer_id and s.member_id is distinct from a.sender_id
       ) and exists (
         select 1 from public.agreement_signers s
          where s.workspace_id = a.workspace_id and s.agreement_id = a.id
            and s.id <> new.signer_id and s.signed_at is null
       )
     ))
  on conflict do nothing;

  if new.kind = 'completed' then
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, signer_id)
    select new.workspace_id, new.agreement_id, new.id, 'completion', s.id
      from public.agreement_signers s
      join public.agreements a on a.workspace_id = s.workspace_id and a.id = s.agreement_id
     where s.workspace_id = new.workspace_id and s.agreement_id = new.agreement_id
       and s.member_id is distinct from a.sender_id
    on conflict do nothing;

    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, copy_recipient_id)
    select new.workspace_id, new.agreement_id, new.id, 'completion', c.id
      from public.agreement_copy_recipients c
     where c.workspace_id = new.workspace_id and c.agreement_id = new.agreement_id
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists agreement_updates_queue_email on public.agreement_events;
create trigger agreement_updates_queue_email
  after insert on public.agreement_events for each row
  when (new.kind in ('signed', 'completed')) execute function public.queue_agreement_update_email();

create or replace function public.claim_agreement_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_invitations boolean
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer, unanswered boolean,
  message jsonb, kind text, event_id uuid, signer_id text, member_id uuid, copy_recipient_id text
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
       and (m.kind = 'signing_request') = p_invitations
       and (m.message is not null or not p_invitations)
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

-- Keep the B2 invitation RPC and its result shape valid for the previous build.
create or replace function public.claim_signing_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer,
  unanswered boolean, message jsonb, recipient_email text
)
language sql security invoker
set search_path = ''
as $$
  select c.id, c.claim_token, c.claimed_at, c.attempts, c.unanswered, c.message, s.email
    from public.claim_agreement_email(p_workspace_id, p_member_id, p_agreement_id, true) c
    join public.agreement_signers s
      on s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = c.signer_id;
$$;

-- Keep a rendered payload across retries so the link is stable. Only its hash
-- survives delivery, except in the isolated development mailbox.
create or replace function public.prepare_agreement_update_email(
  p_workspace_id uuid, p_agreement_id uuid, p_receipt_id uuid, p_claim_token uuid,
  p_message jsonb, p_download_token_hash text
)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
begin
  if jsonb_typeof(p_message -> 'subject') is distinct from 'string'
     or jsonb_typeof(p_message -> 'text') is distinct from 'string'
     or jsonb_typeof(p_message -> 'html') is distinct from 'string'
     or (p_download_token_hash is not null and p_download_token_hash !~ '^[0-9a-f]{64}$') then
    raise exception 'invalid_agreement_email' using errcode = 'PT400';
  end if;
  update public.email_outbox m
     set message = p_message, download_token_hash = p_download_token_hash,
         download_expires_at = case when p_download_token_hash is not null
           then m.claimed_at + interval '2160 hours' end
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.id = p_receipt_id
     and m.status = 'sending' and m.claim_token = p_claim_token and m.message is null
     and m.claimed_at > clock_timestamp() - interval '5 minutes'
     and m.kind <> 'signing_request' and (p_download_token_hash is not null) = (m.kind = 'completion');
  return found;
end;
$$;

revoke all on function public.queue_agreement_update_email(),
  public.claim_agreement_email(uuid, uuid, uuid, boolean),
  public.claim_signing_email(uuid, uuid, uuid),
  public.prepare_agreement_update_email(uuid, uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.queue_agreement_update_email(),
  public.claim_agreement_email(uuid, uuid, uuid, boolean),
  public.claim_signing_email(uuid, uuid, uuid),
  public.prepare_agreement_update_email(uuid, uuid, uuid, uuid, jsonb, text) to service_role;
