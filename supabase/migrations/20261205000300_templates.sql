create table public.templates (
  id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  author_id uuid not null,
  author_name text not null,
  editor_name text not null,
  folder_id uuid,
  save_folder_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 255),
  language text not null check (char_length(btrim(language)) between 1 and 255),
  file_name text not null,
  original_name text,
  page_count integer not null check (page_count between 1 and 500),
  byte_size integer not null check (byte_size > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  definition jsonb not null check (jsonb_typeof(definition) = 'object'),
  revision integer not null default 0,
  used_count integer not null default 0,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, author_id) references public.workspace_members(workspace_id, id) on delete cascade,
  foreign key (workspace_id, folder_id) references public.folders(workspace_id, id),
  foreign key (workspace_id, save_folder_id) references public.folders(workspace_id, id)
);

create index templates_workspace_idx on public.templates (workspace_id, updated_at desc, id);
create index templates_folder_idx on public.templates (workspace_id, folder_id);
create index templates_save_folder_idx on public.templates (workspace_id, save_folder_id);
alter table public.templates enable row level security;
revoke all on public.templates from public, anon, authenticated;
grant select, insert, update, delete on public.templates to service_role;

alter table public.agreements
  add column source_template_id uuid,
  add column sender_values jsonb not null default '[]'::jsonb check (jsonb_typeof(sender_values) = 'array'),
  add column template_base_document_id uuid,
  add foreign key (workspace_id, sender_id, template_base_document_id)
    references public.documents (workspace_id, uploaded_by, id);

-- The source template ID is historical provenance and survives template deletion.
create function public.start_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_template_id uuid, p_template_revision integer,
  p_document_id uuid, p_replacement boolean, p_folder_override boolean, p_folder_id uuid,
  p_draft jsonb, p_values jsonb, p_ip inet, p_user_agent text
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_template public.templates;
  v_draft public.agreements;
begin
  select t.* into v_template from public.templates t
   where t.workspace_id = p_workspace_id and t.id = p_template_id for share;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_template.revision is distinct from p_template_revision then
    raise exception 'stale_draft' using errcode = 'PT409';
  end if;
  if not p_replacement then
    insert into public.documents (
      id, workspace_id, uploaded_by, file_name, original_file_name, original_pdf_available, page_count, byte_size, sha256
    ) values (
      p_document_id, p_workspace_id, p_member_id, v_template.file_name,
      case when v_template.original_name is distinct from v_template.file_name then v_template.original_name end,
      coalesce(v_template.original_name = v_template.file_name, false),
      v_template.page_count, v_template.byte_size, v_template.sha256
    );
  end if;
  v_draft := public.save_filed_agreement_draft(p_workspace_id, p_member_id, null, null,
    p_draft || jsonb_build_object('document_id', p_document_id),
    case when p_folder_override then p_folder_id else v_template.save_folder_id end, p_ip, p_user_agent);
  update public.agreements set source_template_id = v_template.id, sender_values = p_values
   where workspace_id = p_workspace_id and sender_id = p_member_id and id = v_draft.id returning * into v_draft;
  return v_draft;
end;
$$;

create function public.update_template_agreement_draft(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_revision integer,
  p_draft jsonb, p_values jsonb, p_folder_override boolean, p_folder_id uuid, p_ip inet, p_user_agent text
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_draft public.agreements;
begin
  if p_folder_override then
    v_draft := public.save_filed_agreement_draft(p_workspace_id, p_member_id, p_agreement_id, p_revision,
      p_draft, p_folder_id, p_ip, p_user_agent);
  else
    v_draft := public.save_agreement_draft(p_workspace_id, p_member_id, p_agreement_id, p_revision,
      p_draft, p_ip, p_user_agent);
  end if;
  update public.agreements set sender_values = p_values
   where workspace_id = p_workspace_id and sender_id = p_member_id and id = v_draft.id and source_template_id is not null
   returning * into v_draft;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  return v_draft;
end;
$$;

create function public.send_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_revision integer,
  p_pdf_id uuid, p_byte_size integer, p_sha256 text,
  p_deliveries jsonb, p_ip inet, p_user_agent text, p_deadline_days integer, p_reminder_days integer
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_draft public.agreements;
begin
  select a.* into v_draft from public.agreements a
   where a.workspace_id = p_workspace_id and a.sender_id = p_member_id and a.id = p_agreement_id for update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_draft.status <> 'draft' then raise exception 'agreement_already_sent' using errcode = 'PT409'; end if;
  if v_draft.revision is distinct from p_revision then raise exception 'stale_draft' using errcode = 'PT409'; end if;
  if jsonb_array_length(v_draft.sender_values) = 0 then raise exception 'no_sender_values' using errcode = 'PT400'; end if;
  insert into public.documents (
    id, workspace_id, uploaded_by, file_name, original_file_name, original_pdf_available, page_count, byte_size, sha256
  )
  select p_pdf_id, d.workspace_id, d.uploaded_by, d.file_name, d.original_file_name, d.original_pdf_available,
         d.page_count, p_byte_size, p_sha256
    from public.documents d
   where d.workspace_id = p_workspace_id and d.uploaded_by = p_member_id and d.id = v_draft.document_id;
  update public.agreements set template_base_document_id = v_draft.document_id, document_id = p_pdf_id
   where workspace_id = p_workspace_id and sender_id = p_member_id and id = p_agreement_id;
  return public.send_scheduled_agreement(
    p_workspace_id, p_member_id, p_agreement_id, p_revision, p_deliveries,
    p_ip, p_user_agent, p_deadline_days, p_reminder_days
  );
end;
$$;

create function public.record_template_send()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if jsonb_array_length(new.sender_values) > 0 and new.template_base_document_id is null then
    raise exception 'sender_values_not_written' using errcode = 'PT400';
  end if;
  update public.templates
     set used_count = used_count + 1, last_used_at = greatest(last_used_at, new.sent_at)
   where workspace_id = new.workspace_id and id = new.source_template_id;
  return new;
end;
$$;

create trigger agreement_records_template_send
  after update of status on public.agreements for each row
  when (old.status = 'draft' and new.status = 'waiting' and new.source_template_id is not null)
  execute function public.record_template_send();

revoke all on function public.start_template_agreement(uuid, uuid, uuid, integer, uuid, boolean, boolean, uuid, jsonb, jsonb, inet, text),
  public.update_template_agreement_draft(uuid, uuid, uuid, integer, jsonb, jsonb, boolean, uuid, inet, text),
  public.send_template_agreement(uuid, uuid, uuid, integer, uuid, integer, text, jsonb, inet, text, integer, integer),
  public.record_template_send() from public, anon, authenticated;
grant execute on function public.start_template_agreement(uuid, uuid, uuid, integer, uuid, boolean, boolean, uuid, jsonb, jsonb, inet, text),
  public.update_template_agreement_draft(uuid, uuid, uuid, integer, jsonb, jsonb, boolean, uuid, inet, text),
  public.send_template_agreement(uuid, uuid, uuid, integer, uuid, integer, text, jsonb, inet, text, integer, integer),
  public.record_template_send() to service_role;

-- The server validates carry-over geometry for these two replacement flows.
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

  if not v_replace_document or v_agreement.copied_from_id is not null or v_agreement.source_template_id is not null then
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

