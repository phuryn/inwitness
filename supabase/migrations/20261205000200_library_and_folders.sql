create table public.folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 255 and name = btrim(name)
    and name !~ '[[:cntrl:]/]' and position(chr(92) in name) = 0),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, parent_id) references public.folders(workspace_id, id),
  check (id is distinct from parent_id)
);

create table public.library_documents (
  id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  folder_id uuid,
  version_id uuid not null unique,
  name text not null check (char_length(btrim(name)) between 1 and 255 and name !~ '[[:cntrl:]/]'
    and position(chr(92) in name) = 0),
  original_name text not null,
  extension text not null check (extension in ('pdf', 'doc', 'docx')),
  page_count integer not null check (page_count between 1 and 500),
  byte_size integer not null check (byte_size between 1 and 18000000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (workspace_id, folder_id) references public.folders(workspace_id, id)
);

alter table public.agreements
  add column folder_id uuid,
  add column library_document_id uuid,
  add foreign key (workspace_id, folder_id) references public.folders(workspace_id, id);

-- A source ID is historical provenance. Removing the library row leaves the agreement row untouched.
create index agreements_folder_idx on public.agreements (workspace_id, folder_id);
create index folders_parent_idx on public.folders (workspace_id, parent_id);
create index library_documents_folder_idx on public.library_documents (workspace_id, folder_id);

alter table public.folders enable row level security;
alter table public.library_documents enable row level security;
revoke all on public.folders, public.library_documents from public, anon, authenticated;
grant select, insert, update, delete on public.folders, public.library_documents to service_role;

create function public.detach_replaced_library_source()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  new.library_document_id := null;
  return new;
end;
$$;

create trigger draft_replaces_library_source
  before update of document_id on public.agreements for each row
  when (old.status = 'draft' and old.library_document_id is not null and old.document_id <> new.document_id)
  execute function public.detach_replaced_library_source();
revoke all on function public.detach_replaced_library_source() from public, anon, authenticated;
grant execute on function public.detach_replaced_library_source() to service_role;

create function public.edit_library_folder(
  p_workspace_id uuid, p_member_id uuid, p_operation text, p_id uuid, p_parent_id uuid, p_name text
) returns public.folders
language plpgsql security invoker set search_path = ''
as $$
declare
  v_folder public.folders;
begin
  -- Serialize organization tree edits so concurrent moves cannot make a cycle.
  perform 1 from public.workspaces w
   where w.id = p_workspace_id and exists (
     select 1 from public.workspace_members m where m.workspace_id = w.id and m.id = p_member_id
   ) for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;

  if p_operation in ('create', 'move') and p_parent_id is not null then
    perform 1 from public.folders f where f.workspace_id = p_workspace_id and f.id = p_parent_id;
    if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  end if;

  if p_operation = 'create' then
    insert into public.folders (workspace_id, parent_id, name) values (p_workspace_id, p_parent_id, p_name)
      returning * into v_folder;
  elsif p_operation = 'rename' then
    update public.folders set name = p_name, updated_at = now()
     where workspace_id = p_workspace_id and id = p_id returning * into v_folder;
  elsif p_operation = 'move' then
    if exists (
      with recursive ancestors(id, parent_id) as (
        select f.id, f.parent_id from public.folders f where f.workspace_id = p_workspace_id and f.id = p_parent_id
        union
        select f.id, f.parent_id from public.folders f join ancestors a on a.parent_id = f.id
         where f.workspace_id = p_workspace_id
      ) select 1 from ancestors where id = p_id
    ) then raise exception 'folder_cycle' using errcode = 'PT409'; end if;
    update public.folders set parent_id = p_parent_id, updated_at = now()
     where workspace_id = p_workspace_id and id = p_id returning * into v_folder;
  elsif p_operation = 'delete' then
    -- Every item kind references its folder. The FK also covers concurrent inserts and future templates.
    delete from public.folders where workspace_id = p_workspace_id and id = p_id returning * into v_folder;
  else
    raise exception 'invalid_operation' using errcode = '22023';
  end if;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  return v_folder;
end;
$$;

create function public.save_filed_agreement_draft(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_revision integer,
  p_draft jsonb, p_folder_id uuid, p_ip inet, p_user_agent text
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_draft public.agreements;
begin
  if p_folder_id is not null and not exists (
    select 1 from public.folders where workspace_id = p_workspace_id and id = p_folder_id
  ) then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_draft := public.save_agreement_draft(p_workspace_id, p_member_id, p_agreement_id, p_revision, p_draft, p_ip, p_user_agent);
  update public.agreements set folder_id = p_folder_id
   where workspace_id = p_workspace_id and sender_id = p_member_id and id = v_draft.id returning * into v_draft;
  return v_draft;
end;
$$;

create function public.start_library_agreement(
  p_workspace_id uuid, p_member_id uuid, p_source_id uuid, p_version_id uuid, p_document_id uuid,
  p_draft jsonb, p_ip inet, p_user_agent text
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_source public.library_documents;
  v_draft public.agreements;
begin
  select d.* into v_source from public.library_documents d
   where d.workspace_id = p_workspace_id and d.id = p_source_id and d.version_id = p_version_id
     and d.deleted_at is null for share;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  insert into public.documents (
    id, workspace_id, uploaded_by, file_name, original_file_name, original_pdf_available, page_count, byte_size, sha256
  ) values (
    p_document_id, p_workspace_id, p_member_id,
    case when v_source.extension = 'pdf' then v_source.original_name
         else regexp_replace(v_source.original_name, '\.[^.]+$', '.pdf') end,
    case when v_source.extension <> 'pdf' then v_source.original_name end,
    v_source.extension = 'pdf', v_source.page_count, v_source.byte_size, v_source.sha256
  );
  v_draft := public.save_filed_agreement_draft(p_workspace_id, p_member_id, null, null,
    p_draft || jsonb_build_object('document_id', p_document_id), v_source.folder_id, p_ip, p_user_agent);
  update public.agreements set library_document_id = v_source.id
   where workspace_id = p_workspace_id and sender_id = p_member_id and id = v_draft.id returning * into v_draft;
  return v_draft;
end;
$$;

create function public.move_filed_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_folder_id uuid
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_agreement public.agreements;
begin
  if p_folder_id is not null and not exists (
    select 1 from public.folders where workspace_id = p_workspace_id and id = p_folder_id
  ) then raise exception 'not_found' using errcode = 'PT404'; end if;
  update public.agreements set folder_id = p_folder_id
   where workspace_id = p_workspace_id and sender_id = p_member_id and id = p_agreement_id and status <> 'draft'
   returning * into v_agreement;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  return v_agreement;
end;
$$;

revoke all on function public.edit_library_folder(uuid, uuid, text, uuid, uuid, text),
  public.save_filed_agreement_draft(uuid, uuid, uuid, integer, jsonb, uuid, inet, text),
  public.start_library_agreement(uuid, uuid, uuid, uuid, uuid, jsonb, inet, text),
  public.move_filed_agreement(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.edit_library_folder(uuid, uuid, text, uuid, uuid, text),
  public.save_filed_agreement_draft(uuid, uuid, uuid, integer, jsonb, uuid, inet, text),
  public.start_library_agreement(uuid, uuid, uuid, uuid, uuid, jsonb, inet, text),
  public.move_filed_agreement(uuid, uuid, uuid, uuid) to service_role;

create or replace function public.copy_agreement_draft(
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
     and a.status in ('completed', 'declined', 'voided', 'expired') for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
  select p_document_id, d.workspace_id, d.uploaded_by, d.file_name, d.page_count, d.byte_size, d.sha256
    from public.documents d
   where d.workspace_id = p_workspace_id and d.uploaded_by = p_member_id and d.id = v_source.document_id;

  insert into public.agreements (
    workspace_id, sender_id, document_id, title, subject, message, sign_in_order, reference, copied_from_id, folder_id
  ) values (
    p_workspace_id, p_member_id, p_document_id, v_source.title, v_source.subject, v_source.message,
    v_source.sign_in_order, p_reference, v_source.id, v_source.folder_id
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
