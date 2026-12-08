-- The uploader remains the document's provenance. Agreement ownership can change
-- independently of the frozen document and the template's base document.
alter table public.documents add unique (workspace_id, id);
alter table public.agreements
  drop constraint agreements_workspace_id_sender_id_document_id_fkey,
  drop constraint agreements_workspace_id_sender_id_template_base_document_i_fkey,
  add foreign key (workspace_id, document_id) references public.documents (workspace_id, id)
    deferrable initially deferred,
  add foreign key (workspace_id, template_base_document_id) references public.documents (workspace_id, id);

create index agreements_workspace_sent_idx on public.agreements (workspace_id, sent_at desc, id)
  where sent_at is not null;
create index agreements_workspace_document_idx on public.agreements (workspace_id, document_id);
create index agreements_workspace_base_document_idx on public.agreements (workspace_id, template_base_document_id)
  where template_base_document_id is not null;

alter table public.agreement_events
  add column previous_sender_member_id uuid,
  add foreign key (workspace_id, previous_sender_member_id) references public.workspace_members (workspace_id, id),
  drop constraint agreement_events_kind_check,
  add constraint agreement_events_kind_check check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'field_filled', 'signed',
    'completed', 'emailed', 'copy_requested', 'order_set', 'declined', 'voided',
    'expired', 'reminded', 'corrected', 'bounced', 'sender_taken_over'
  )),
  add constraint agreement_events_sender_takeover_check check (
    (kind = 'sender_taken_over') = (previous_sender_member_id is not null)
    and (kind <> 'sender_taken_over' or (
      actor_method = 'member' and signer_id is null and actor_member_id <> previous_sender_member_id
    ))
  );

-- Only the app server can call this RPC. The role is from its verified active
-- Clerk session. Membership rows deliberately outlive their Clerk memberships.
create function public.take_over_agreement(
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
     and member_id = v_agreement.sender_id and status = 'pending';
  update public.email_outbox
     set status = 'failed', last_failure = 'sender_changed', message = null, claim_token = null, claimed_at = null
   where workspace_id = p_workspace_id and agreement_id = p_agreement_id
     and member_id = v_agreement.sender_id and status = 'sending';

  insert into public.agreement_events (
    workspace_id, agreement_id, kind, at, ip, user_agent, actor_method, actor_member_id, previous_sender_member_id
  ) values (
    p_workspace_id, p_agreement_id, 'sender_taken_over', clock_timestamp(), p_ip, p_user_agent,
    'member', p_member_id, v_agreement.sender_id
  );
end;
$$;

revoke all on function public.take_over_agreement(uuid, uuid, uuid, text, uuid, inet, text) from public, anon, authenticated;
grant execute on function public.take_over_agreement(uuid, uuid, uuid, text, uuid, inet, text) to service_role;

create or replace function public.read_agreement_events(p_workspace_id uuid, p_agreement_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with events as (
    select e.* from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
  ), member_ids as (
    select actor_member_id as id from events where actor_member_id is not null
    union select previous_sender_member_id from events where previous_sender_member_id is not null
    union select email_member_id from events where email_member_id is not null
    union select s.member_id from public.agreement_signers s
      where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.member_id is not null
  )
  select jsonb_build_object(
    'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.at, e.id), '[]'::jsonb) from events e),
    'member_keys', (
      select coalesce(jsonb_object_agg(m.id, m.clerk_user_id), '{}'::jsonb)
        from public.workspace_members m join member_ids ids on ids.id = m.id
       where m.workspace_id = p_workspace_id
    )
  );
$$;

-- Copy starts a new draft owned by the current sender. The source documents
-- keep their uploader. Both deployed copy signatures remain callable.
create or replace function public.copy_agreement_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid, p_document_id uuid, p_reference text,
  p_ip inet, p_user_agent text, p_source_document_id uuid, p_legacy_signers jsonb
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_source public.agreements;
  v_draft public.agreements;
  v_template_copy boolean;
begin
  select a.* into v_source from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
     and a.status in ('completed', 'declined', 'voided', 'expired') for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  v_template_copy := p_source_document_id is not null;
  if v_template_copy and (v_source.source_template_id is null or
      p_source_document_id <> coalesce(v_source.template_base_document_id, v_source.document_id)) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
  select p_document_id, d.workspace_id, p_member_id, d.file_name, d.page_count, d.byte_size, d.sha256
    from public.documents d
   where d.workspace_id = p_workspace_id and d.id = coalesce(p_source_document_id, v_source.document_id);

  insert into public.agreements (
    workspace_id, sender_id, document_id, title, subject, message, sign_in_order, reference, copied_from_id, folder_id,
    source_template_id, sender_values
  ) values (
    p_workspace_id, p_member_id, p_document_id, v_source.title, v_source.subject, v_source.message,
    v_source.sign_in_order, p_reference, v_source.id, v_source.folder_id,
    case when v_template_copy then v_source.source_template_id end,
    case when v_template_copy then v_source.sender_values else '[]'::jsonb end
  ) returning * into v_draft;

  insert into public.agreement_signers (workspace_id, agreement_id, id, position, member_id, name, email, display_email, color_slot)
  select p_workspace_id, v_draft.id, s.id, s.position,
         case when s.member_id = p_member_id or (s.name is null and l.name is null) then s.member_id end,
         coalesce(s.name, l.name), coalesce(s.email, lower(l.email)), coalesce(s.display_email, l.email), s.color_slot
    from public.agreement_signers s
    left join jsonb_to_recordset(p_legacy_signers) as l(signer_id text, name text, email text)
      on l.signer_id = s.id and s.name is null and s.member_id <> p_member_id
   where s.workspace_id = p_workspace_id and s.agreement_id = v_source.id;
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

revoke all on function public.copy_agreement_draft(uuid, uuid, uuid, uuid, text, inet, text, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.copy_agreement_draft(uuid, uuid, uuid, uuid, text, inet, text, uuid, jsonb)
  to service_role;

create or replace function public.copy_agreement_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid, p_document_id uuid, p_reference text,
  p_ip inet, p_user_agent text, p_source_document_id uuid
)
returns public.agreements language sql security invoker set search_path = '' as $$
  select * from public.copy_agreement_draft(
    p_workspace_id, p_agreement_id, p_member_id, p_document_id, p_reference, p_ip, p_user_agent,
    p_source_document_id, '[]'::jsonb
  );
$$;
