-- Existing drafts and sent agreements keep their any-order behavior.
alter table public.agreements add column sign_in_order boolean not null default false;

-- The original self row has no address snapshot. Colleagues retain the name and
-- address the sender entered, with a workspace-scoped member binding.
alter table public.agreement_signers
  drop constraint agreement_signers_check,
  add constraint agreement_signers_identity_check check (
    (name is not null and email is not null)
    or (member_id is not null and name is null and email is null)
  );

alter table public.agreement_events
  drop constraint agreement_events_kind_check,
  add constraint agreement_events_kind_check check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'field_filled', 'signed',
    'completed', 'emailed', 'copy_requested', 'order_set'
  )),
  add column signing_order_names text[],
  add constraint agreement_events_order_check check (
    (kind = 'order_set') = (signing_order_names is not null)
    and (kind <> 'order_set' or (
      actor_method = 'member' and signer_id is null
      and cardinality(signing_order_names) between 1 and 50
      and array_position(signing_order_names, null) is null
    ))
  );

create unique index agreement_events_order_once_idx
  on public.agreement_events (workspace_id, agreement_id) where kind = 'order_set';

-- Held receipts already have a durable payload, but are invisible to every
-- existing delivery claim and queue health check until the previous Finish.
alter table public.email_outbox
  drop constraint email_outbox_status_check,
  add constraint email_outbox_status_check check (
    status in ('pending', 'sending', 'sent', 'failed')
    or (status = 'held' and kind = 'signing_request')
  );

create or replace function public.queue_signing_email()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id, status)
  select new.workspace_id, new.agreement_id, new.id, s.id,
         case when a.sign_in_order and s.position <> first_signer.position then 'held' else 'pending' end
    from public.agreements a
    join public.agreement_signers s on s.workspace_id = a.workspace_id and s.agreement_id = a.id
    cross join lateral (
      select min(p.position) as position from public.agreement_signers p
       where p.workspace_id = a.workspace_id and p.agreement_id = a.id
    ) first_signer
   where a.workspace_id = new.workspace_id and a.id = new.agreement_id
     and (a.sign_in_order or s.member_id is distinct from a.sender_id)
  on conflict (workspace_id, agreement_id, event_id, kind, signer_id) do nothing;
  return new;
end;
$$;

-- Finish updates the signed signer before inserting the event and keeps the
-- agreement row locked through this trigger. A retry finds no held receipt.
create function public.release_next_signing_email()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  update public.email_outbox m
     set status = 'pending', next_at = clock_timestamp()
   where m.workspace_id = new.workspace_id and m.agreement_id = new.agreement_id
     and m.kind = 'signing_request' and m.status = 'held'
     and m.signer_id = (
       select s.id from public.agreement_signers s
        join public.agreements a on a.workspace_id = s.workspace_id and a.id = s.agreement_id
        where s.workspace_id = new.workspace_id and s.agreement_id = new.agreement_id
          and a.sign_in_order and a.status = 'waiting' and s.signed_at is null
        order by s.position limit 1
     );
  return new;
end;
$$;

revoke all on function public.release_next_signing_email() from public, anon, authenticated;
grant execute on function public.release_next_signing_email() to service_role;

create trigger agreement_signed_releases_invitation
  after insert on public.agreement_events for each row
  when (new.kind = 'signed') execute function public.release_next_signing_email();


create or replace function public.save_agreement_draft(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_revision integer,
  p_draft jsonb, p_ip inet, p_user_agent text
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
  v_document_id uuid := (p_draft ->> 'document_id')::uuid;
  v_replace_document boolean := false;
begin
  if p_agreement_id is not null then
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
    v_replace_document := v_agreement.document_id <> v_document_id;
  end if;

  if not exists (
    select 1 from public.documents d
     where d.workspace_id = p_workspace_id and d.uploaded_by = p_member_id and d.id = v_document_id
  ) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  if p_agreement_id is null then
    loop
      insert into public.agreements (
        workspace_id, sender_id, document_id, title, subject, message, is_sample, reference, sign_in_order
      ) values (
        p_workspace_id, p_member_id, v_document_id,
        p_draft ->> 'title', p_draft ->> 'subject', p_draft ->> 'message',
        coalesce((p_draft ->> 'is_sample')::boolean, false),
        coalesce(p_draft ->> 'reference', public.generate_agreement_reference()),
        coalesce((p_draft ->> 'sign_in_order')::boolean, false)
      ) on conflict (reference) do nothing returning * into v_agreement;
      exit when found;
      if p_draft ->> 'reference' is not null then
        raise unique_violation using message = 'duplicate key violates unique constraint "agreements_reference_idx"',
          constraint = 'agreements_reference_idx';
      end if;
    end loop;

    insert into public.agreement_events (workspace_id, agreement_id, kind, ip, user_agent)
    values (p_workspace_id, v_agreement.id, 'created', p_ip, p_user_agent);
  else
    update public.agreements a
       set document_id = v_document_id, title = p_draft ->> 'title',
           subject = p_draft ->> 'subject', message = p_draft ->> 'message',
           sign_in_order = coalesce((p_draft ->> 'sign_in_order')::boolean, a.sign_in_order),
           revision = a.revision + 1
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id
     returning a.* into v_agreement;

    -- Fields reference signers, so the signer delete cascades to old fields.
    delete from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id;
    delete from public.agreement_copy_recipients c
     where c.workspace_id = p_workspace_id and c.agreement_id = p_agreement_id;
  end if;

  insert into public.agreement_signers (
    workspace_id, agreement_id, id, position, member_id, name, email, display_email, color_slot
  )
  select p_workspace_id, v_agreement.id, signer ->> 'id', ordinal,
         case when (signer ->> 'self')::boolean then p_member_id end,
         case when not (signer ->> 'self')::boolean then signer ->> 'name' end,
         case when not (signer ->> 'self')::boolean then signer ->> 'email' end,
         case when not (signer ->> 'self')::boolean then signer ->> 'display_email' end,
         (signer ->> 'color_slot')::smallint
    from jsonb_array_elements(p_draft -> 'signers') with ordinality as items(signer, ordinal);

  insert into public.agreement_copy_recipients (workspace_id, agreement_id, id, position, name, email, display_email)
  select p_workspace_id, v_agreement.id, recipient ->> 'id', ordinal,
         recipient ->> 'name', recipient ->> 'email', recipient ->> 'display_email'
    from jsonb_array_elements(p_draft -> 'copy_recipients') with ordinality as items(recipient, ordinal);

  if not v_replace_document then
    insert into public.agreement_fields (
      workspace_id, agreement_id, id, position, signer_id, type, label, required, page, x, y, width, height
    )
    select p_workspace_id, v_agreement.id, field ->> 'id', ordinal,
           field ->> 'signer_id', field ->> 'type', field ->> 'label',
           (field ->> 'type') = 'signature' or (field ->> 'required')::boolean,
           (field ->> 'page')::integer, (field ->> 'x')::double precision,
           (field ->> 'y')::double precision, (field ->> 'width')::double precision,
           (field ->> 'height')::double precision
      from jsonb_array_elements(p_draft -> 'fields') with ordinality as items(field, ordinal);
  end if;

  return v_agreement;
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
     set token_hash = d.token_hash, member_id = coalesce(s.member_id, d.member_id)
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, token_hash text, member_id uuid)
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

  return v_agreement;
end;
$$;

create or replace function public.lock_waiting_signer(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text
)
returns public.agreement_signers
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_status text;
  v_ordered boolean;
  v_signer public.agreement_signers;
begin
  select a.status, a.sign_in_order into v_status, v_ordered from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for update;
  if not found or v_status = 'draft' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if v_status <> 'waiting' then
    raise exception 'agreement_closed' using errcode = 'PT410';
  end if;
  if v_ordered and v_signer.signed_at is null and exists (
    select 1 from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
       and s.position < v_signer.position and s.signed_at is null
  ) then
    raise exception 'not_your_turn' using errcode = 'PT423';
  end if;
  return v_signer;
end;
$$;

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
  select c.id, c.claim_token, c.claimed_at, c.attempts, c.unanswered, c.message,
         coalesce(s.email, c.message ->> 'recipient_email')
    from public.claim_agreement_email(p_workspace_id, p_member_id, p_agreement_id, true) c
    join public.agreement_signers s
      on s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = c.signer_id;
$$;
