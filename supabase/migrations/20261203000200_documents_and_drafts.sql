-- A private bucket for frozen PDFs and the originals of converted Word files.
insert into storage.buckets (id, name, public, allowed_mime_types)
values (
  'agreement-documents', 'agreement-documents', false,
  array['application/pdf', 'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
on conflict (id) do update
  set public = false, allowed_mime_types = excluded.allowed_mime_types;

create unique index if not exists workspace_members_workspace_id_id_key
  on public.workspace_members (workspace_id, id);

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  uploaded_by uuid not null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  original_file_name text check (char_length(original_file_name) between 1 and 255),
  page_count integer not null check (page_count > 0),
  byte_size integer not null check (byte_size > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, uploaded_by)
    references public.workspace_members (workspace_id, id) on delete cascade,
  unique (workspace_id, uploaded_by, id)
);

create table if not exists public.agreements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  sender_id uuid not null,
  document_id uuid not null,
  title text not null check (char_length(title) <= 255),
  subject text not null check (char_length(subject) <= 255),
  message text not null check (char_length(message) <= 5000),
  is_sample boolean not null default false,
  status text not null default 'draft' check (status in ('draft', 'waiting', 'completed', 'voided')),
  revision integer not null default 0 check (revision >= 0),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check ((status = 'draft') = (sent_at is null)),
  foreign key (workspace_id, sender_id)
    references public.workspace_members (workspace_id, id) on delete cascade,
  foreign key (workspace_id, sender_id, document_id)
    references public.documents (workspace_id, uploaded_by, id) deferrable initially deferred,
  unique (workspace_id, id)
);

create index if not exists agreements_sender_document_idx
  on public.agreements (workspace_id, sender_id, document_id);

create table if not exists public.agreement_signers (
  workspace_id uuid not null,
  agreement_id uuid not null,
  id text not null check (char_length(id) between 1 and 128),
  position integer not null check (position > 0),
  member_id uuid,
  name text check (char_length(name) between 1 and 255),
  email text check (char_length(email) between 1 and 254),
  color_slot smallint not null check (color_slot between 1 and 4),
  token_hash text unique check (token_hash ~ '^[0-9a-f]{64}$'),
  check (
    (member_id is null and name is not null and email is not null) or
    (member_id is not null and name is null and email is null)
  ),
  primary key (workspace_id, agreement_id, id),
  unique (workspace_id, agreement_id, position),
  unique (workspace_id, agreement_id, member_id),
  foreign key (workspace_id, agreement_id)
    references public.agreements (workspace_id, id) on delete cascade,
  foreign key (workspace_id, member_id)
    references public.workspace_members (workspace_id, id) deferrable initially deferred
);

create index if not exists agreement_signers_member_idx
  on public.agreement_signers (workspace_id, member_id) where member_id is not null;

create unique index if not exists agreement_signers_email_idx
  on public.agreement_signers (workspace_id, agreement_id, lower(email)) where email is not null;

create table if not exists public.agreement_copy_recipients (
  workspace_id uuid not null,
  agreement_id uuid not null,
  id text not null check (char_length(id) between 1 and 128),
  position integer not null check (position > 0),
  name text check (char_length(name) between 1 and 255),
  email text not null check (char_length(email) between 1 and 254),
  primary key (workspace_id, agreement_id, id),
  unique (workspace_id, agreement_id, position),
  foreign key (workspace_id, agreement_id)
    references public.agreements (workspace_id, id) on delete cascade
);

create unique index if not exists agreement_copy_recipients_email_idx
  on public.agreement_copy_recipients (workspace_id, agreement_id, lower(email));

create table if not exists public.agreement_fields (
  workspace_id uuid not null,
  agreement_id uuid not null,
  id text not null check (char_length(id) between 1 and 128),
  position integer not null check (position > 0),
  signer_id text not null,
  type text not null check (type in (
    'signature', 'initials', 'full_name', 'email', 'company', 'job_title',
    'date_signed', 'date', 'text', 'checkbox'
  )),
  required boolean not null check (type <> 'signature' or required),
  page integer not null check (page > 0),
  x double precision not null check (x >= 0 and x < 'Infinity'::double precision),
  y double precision not null check (y >= 0 and y < 'Infinity'::double precision),
  width double precision not null check (width > 0 and width < 'Infinity'::double precision),
  height double precision not null check (height > 0 and height < 'Infinity'::double precision),
  primary key (workspace_id, agreement_id, id),
  unique (workspace_id, agreement_id, position),
  foreign key (workspace_id, agreement_id, signer_id)
    references public.agreement_signers (workspace_id, agreement_id, id) on delete cascade
);

create index if not exists agreement_fields_signer_idx
  on public.agreement_fields (workspace_id, agreement_id, signer_id);

create table if not exists public.agreement_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agreement_id uuid not null,
  kind text not null check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'signed', 'completed', 'emailed'
  )),
  signer_id text,
  at timestamptz not null default now(),
  ip inet,
  user_agent text check (char_length(user_agent) <= 1024),
  foreign key (workspace_id, agreement_id)
    references public.agreements (workspace_id, id) on delete cascade,
  foreign key (workspace_id, agreement_id, signer_id)
    references public.agreement_signers (workspace_id, agreement_id, id) deferrable initially deferred,
  unique (workspace_id, agreement_id, id)
);

create unique index if not exists agreement_events_lifecycle_once_idx
  on public.agreement_events (workspace_id, agreement_id, kind)
  where kind in ('created', 'sent', 'completed');

create index if not exists agreement_events_signer_idx
  on public.agreement_events (workspace_id, agreement_id, signer_id) where signer_id is not null;

alter table public.documents enable row level security;
alter table public.agreements enable row level security;
alter table public.agreement_signers enable row level security;
alter table public.agreement_copy_recipients enable row level security;
alter table public.agreement_fields enable row level security;
alter table public.agreement_events enable row level security;

revoke all on public.documents, public.agreements, public.agreement_signers,
  public.agreement_copy_recipients, public.agreement_fields, public.agreement_events
  from public, anon, authenticated, service_role;

grant select, insert on public.documents, public.agreement_events to service_role;
grant select, insert, update on public.agreements to service_role;
grant select, insert, update, delete on public.agreement_signers to service_role;
grant select, insert, delete on public.agreement_copy_recipients, public.agreement_fields to service_role;

-- A null ID starts a draft. An existing draft's full snapshot replaces its old
-- rows only at the expected revision. Send takes the same agreement row lock.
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
    insert into public.agreements (
      workspace_id, sender_id, document_id, title, subject, message, is_sample
    ) values (
      p_workspace_id, p_member_id, v_document_id,
      p_draft ->> 'title', p_draft ->> 'subject', p_draft ->> 'message',
      coalesce((p_draft ->> 'is_sample')::boolean, false)
    ) returning * into v_agreement;

    insert into public.agreement_events (workspace_id, agreement_id, kind, ip, user_agent)
    values (p_workspace_id, v_agreement.id, 'created', p_ip, p_user_agent);
  else
    update public.agreements a
       set document_id = v_document_id, title = p_draft ->> 'title',
           subject = p_draft ->> 'subject', message = p_draft ->> 'message',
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
    workspace_id, agreement_id, id, position, member_id, name, email, color_slot
  )
  select p_workspace_id, v_agreement.id, signer ->> 'id', ordinal,
         case when (signer ->> 'self')::boolean then p_member_id end,
         case when not (signer ->> 'self')::boolean then signer ->> 'name' end,
         case when not (signer ->> 'self')::boolean then signer ->> 'email' end,
         (signer ->> 'color_slot')::smallint
    from jsonb_array_elements(p_draft -> 'signers') with ordinality as items(signer, ordinal);

  insert into public.agreement_copy_recipients (workspace_id, agreement_id, id, position, name, email)
  select p_workspace_id, v_agreement.id, recipient ->> 'id', ordinal,
         recipient ->> 'name', recipient ->> 'email'
    from jsonb_array_elements(p_draft -> 'copy_recipients') with ordinality as items(recipient, ordinal);

  if not v_replace_document then
    insert into public.agreement_fields (
      workspace_id, agreement_id, id, position, signer_id, type, required, page, x, y, width, height
    )
    select p_workspace_id, v_agreement.id, field ->> 'id', ordinal,
           field ->> 'signer_id', field ->> 'type',
           (field ->> 'type') = 'signature' or (field ->> 'required')::boolean,
           (field ->> 'page')::integer, (field ->> 'x')::double precision,
           (field ->> 'y')::double precision, (field ->> 'width')::double precision,
           (field ->> 'height')::double precision
      from jsonb_array_elements(p_draft -> 'fields') with ordinality as items(field, ordinal);
  end if;

  return v_agreement;
end;
$$;

revoke all on function public.save_agreement_draft(uuid, uuid, uuid, integer, jsonb, inet, text)
  from public, anon, authenticated;
grant execute on function public.save_agreement_draft(uuid, uuid, uuid, integer, jsonb, inet, text)
  to service_role;
