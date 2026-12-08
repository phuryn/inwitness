alter table public.agreements
  drop constraint agreements_status_check,
  add constraint agreements_status_check check (status in ('draft', 'waiting', 'completed', 'declined', 'voided')),
  add column closed_at timestamptz,
  add column closed_by_name text,
  add column copied_from_id uuid,
  add constraint agreements_closed_check check (
    (closed_at is null) = (closed_by_name is null)
    and (status <> 'declined' or closed_at is not null)
    and (closed_at is null or (status in ('declined', 'voided') and completion_event_id is null))
  ),
  add constraint agreements_copy_source_fkey foreign key (workspace_id, copied_from_id)
    references public.agreements (workspace_id, id) deferrable initially deferred;

alter table public.agreement_events
  drop constraint agreement_events_kind_check,
  add constraint agreement_events_kind_check check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'field_filled', 'signed',
    'completed', 'emailed', 'copy_requested', 'order_set', 'declined', 'voided'
  )),
  add column closure_reason text,
  add constraint agreement_events_closure_check check (
    (kind in ('declined', 'voided')) = (closure_reason is not null)
    and (closure_reason is null or (
      char_length(closure_reason) between 1 and 500
      and closure_reason ~ '[^[:space:]]'
    ))
    and (kind <> 'declined' or (signer_id is not null and actor_method in ('member', 'email_link')))
    and (kind <> 'voided' or (signer_id is null and actor_method = 'member'))
  ),
  drop constraint agreement_events_email_check,
  add constraint agreement_events_email_check check (
    (kind = 'emailed' and email_receipt_id is not null
      and email_kind is not null
      and email_kind in ('signing_request', 'signer_signed', 'completion', 'agreement_declined', 'agreement_voided')
      and num_nonnulls(signer_id, email_member_id, email_copy_recipient_id) = 1)
    or num_nonnulls(email_receipt_id, email_kind, email_member_id, email_copy_recipient_id, provider_message_id) = 0
  );

create unique index agreement_events_closure_once_idx
  on public.agreement_events (workspace_id, agreement_id) where kind in ('declined', 'voided');

alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in (
    'signing_request', 'signer_signed', 'completion', 'agreement_declined', 'agreement_voided'
  )),
  drop constraint email_outbox_recipient_check,
  add constraint email_outbox_recipient_check check (
    num_nonnulls(signer_id, member_id, copy_recipient_id) = 1
    and (kind <> 'signing_request' or signer_id is not null)
    and (kind not in ('signer_signed', 'agreement_declined') or member_id is not null)
    and (kind <> 'agreement_voided' or member_id is null)
  );

create function public.queue_agreement_closure_email()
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
     where m.workspace_id = new.workspace_id and m.agreement_id = new.agreement_id
       and m.kind = 'signing_request' and m.status in ('sending', 'sent')
    on conflict do nothing;

    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, copy_recipient_id)
    select new.workspace_id, new.agreement_id, new.id, 'agreement_voided', c.id
      from public.agreement_copy_recipients c
     where c.workspace_id = new.workspace_id and c.agreement_id = new.agreement_id
    on conflict do nothing;
  end if;

  update public.email_outbox m
     set status = 'failed', last_failure = 'agreement_closed', message = null,
         claim_token = null, claimed_at = null
   where m.workspace_id = new.workspace_id and m.agreement_id = new.agreement_id
     and m.kind = 'signing_request' and m.status in ('held', 'pending', 'sending');
  return new;
end;
$$;

create trigger agreement_closure_queues_email
  after insert on public.agreement_events for each row
  when (new.kind in ('declined', 'voided')) execute function public.queue_agreement_closure_email();

-- Closure and Finish still serialize. An email handover can take the foreign
-- key's key-share lock while closure waits for its receipt row.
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
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for no key update;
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

create function public.close_agreement(
  p_workspace_id uuid, p_agreement_id uuid, p_kind text, p_signer_id text, p_actor_member_id uuid,
  p_actor_name text, p_reason text, p_ip inet, p_user_agent text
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
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null then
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

create function public.copy_agreement_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid, p_document_id uuid, p_reference text,
  p_ip inet, p_user_agent text
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_source public.agreements;
  v_draft public.agreements;
begin
  select a.* into v_source from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
     and a.status in ('completed', 'declined', 'voided', 'expired');
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
  select p_document_id, d.workspace_id, d.uploaded_by, d.file_name, d.page_count, d.byte_size, d.sha256
    from public.documents d
   where d.workspace_id = p_workspace_id and d.uploaded_by = p_member_id and d.id = v_source.document_id;

  insert into public.agreements (
    workspace_id, sender_id, document_id, title, subject, message, sign_in_order, reference, copied_from_id
  ) values (
    p_workspace_id, p_member_id, p_document_id, v_source.title, v_source.subject, v_source.message,
    v_source.sign_in_order, p_reference, v_source.id
  ) returning * into v_draft;

  insert into public.agreement_signers (workspace_id, agreement_id, id, position, member_id, name, email, display_email, color_slot)
  select p_workspace_id, v_draft.id, s.id, s.position,
         case when s.member_id = p_member_id then s.member_id end,
         s.name, s.email, s.display_email, s.color_slot
    from public.agreement_signers s where s.workspace_id = p_workspace_id and s.agreement_id = v_source.id;
  insert into public.agreement_copy_recipients (workspace_id, agreement_id, id, position, name, email, display_email)
  select p_workspace_id, v_draft.id, c.id, c.position, c.name, c.email, c.display_email
    from public.agreement_copy_recipients c
   where c.workspace_id = p_workspace_id and c.agreement_id = v_source.id and c.requested_by_member_id is null;
  insert into public.agreement_fields (workspace_id, agreement_id, id, position, signer_id, type, label, required, page, x, y, width, height)
  select p_workspace_id, v_draft.id, f.id, f.position, f.signer_id, f.type, f.label, f.required, f.page, f.x, f.y, f.width, f.height
    from public.agreement_fields f where f.workspace_id = p_workspace_id and f.agreement_id = v_source.id;

  insert into public.agreement_events (workspace_id, agreement_id, kind, ip, user_agent)
  values (p_workspace_id, v_draft.id, 'created', p_ip, p_user_agent);
  return v_draft;
end;
$$;

revoke all on function public.queue_agreement_closure_email(),
  public.close_agreement(uuid, uuid, text, text, uuid, text, text, inet, text),
  public.copy_agreement_draft(uuid, uuid, uuid, uuid, text, inet, text) from public, anon, authenticated;
grant execute on function public.queue_agreement_closure_email(),
  public.close_agreement(uuid, uuid, text, text, uuid, text, text, inet, text),
  public.copy_agreement_draft(uuid, uuid, uuid, uuid, text, inet, text) to service_role;


-- Replacement geometry is validated against the new PDF before the revision is saved.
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

  if not v_replace_document or v_agreement.copied_from_id is not null then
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

-- Older workers keep their existing API and leave closure receipts to the new worker.
create function public.claim_agreement_email(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid,
  p_invitations boolean, p_completion_proof boolean, p_closures boolean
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
       and (not p_invitations or v_agreement.status = 'waiting')
       and (p_closures or m.kind not in ('agreement_declined', 'agreement_voided'))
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
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_invitations boolean, p_completion_proof boolean
)
returns table (
  id uuid, claim_token uuid, claimed_at timestamptz, attempts integer, unanswered boolean,
  message jsonb, kind text, event_id uuid, signer_id text, member_id uuid, copy_recipient_id text
)
language sql security invoker
set search_path = ''
as $$
  select * from public.claim_agreement_email(p_workspace_id, p_member_id, p_agreement_id, p_invitations, p_completion_proof, false);
$$;

revoke all on function public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_agreement_email(uuid, uuid, uuid, boolean, boolean, boolean)
  to service_role;
