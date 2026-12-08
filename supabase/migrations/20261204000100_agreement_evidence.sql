-- References are public labels. UUIDs remain the resource and authorization keys.
create function public.generate_agreement_reference()
returns text
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  -- The first 40 bits of a v4 UUID are random and exclude the version/variant bits.
  v_bits bigint := ('x' || left(replace(gen_random_uuid()::text, '-', ''), 10))::bit(40)::bigint;
  v_code text := '';
begin
  for i in reverse 7..0 loop
    v_code := v_code || substr(v_alphabet, ((v_bits >> (i * 5)) & 31)::integer + 1, 1);
  end loop;
  return 'AGR-' || left(v_code, 4) || '-' || right(v_code, 4);
end;
$$;

alter table public.agreements add column reference text;
create unique index agreements_reference_idx on public.agreements (reference);

do $$
declare
  v_id uuid;
  v_constraint text;
begin
  for v_id in select id from public.agreements loop
    loop
      begin
        update public.agreements set reference = public.generate_agreement_reference() where id = v_id;
        exit;
      exception when unique_violation then
        get stacked diagnostics v_constraint = constraint_name;
        if v_constraint <> 'agreements_reference_idx' then raise; end if;
      end;
    end loop;
  end loop;
end;
$$;

alter table public.agreements
  alter column reference set default public.generate_agreement_reference(),
  alter column reference set not null,
  add constraint agreements_reference_format
    check (reference ~ '^AGR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$');

create function public.reject_agreement_reference_change()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  raise check_violation using message = 'agreement_reference_is_immutable';
end;
$$;

create trigger agreement_reference_is_immutable before update of reference on public.agreements
  for each row when (old.reference is distinct from new.reference)
  execute function public.reject_agreement_reference_change();

-- Keep the typed spelling for display, while the existing normalized address
-- remains the matching and routing key. Existing rows already lost the casing.
alter table public.agreement_signers add column display_email text
  check (display_email is null or (char_length(display_email) between 1 and 254 and email is not null));
alter table public.agreement_copy_recipients add column display_email text
  check (char_length(display_email) between 1 and 254);
alter table public.agreement_fields add column label text check (char_length(label) between 1 and 255);

alter table public.agreement_signing_drafts
  add column field_evidence jsonb not null default '{}' check (jsonb_typeof(field_evidence) = 'object'),
  add column style_evidence jsonb check (jsonb_typeof(style_evidence) = 'object');

alter table public.agreement_events
  drop constraint agreement_events_kind_check,
  add constraint agreement_events_kind_check check (kind in (
    'created', 'sent', 'delivered', 'opened', 'consented', 'field_filled', 'signed', 'completed', 'emailed'
  )),
  add column actor_method text,
  add column actor_member_id uuid,
  add column consent_version integer,
  add column field_id text,
  add column field_type text,
  add column field_label text,
  add column field_page integer,
  add column field_source text,
  add column email_receipt_id uuid,
  add column email_kind text,
  add column email_member_id uuid,
  add column email_copy_recipient_id text,
  add column provider_message_id text,
  add constraint agreement_events_actor_member_fkey
    foreign key (workspace_id, actor_member_id) references public.workspace_members (workspace_id, id)
    deferrable initially deferred,
  add constraint agreement_events_email_member_fkey
    foreign key (workspace_id, email_member_id) references public.workspace_members (workspace_id, id)
    deferrable initially deferred,
  add constraint agreement_events_email_copy_fkey
    foreign key (workspace_id, agreement_id, email_copy_recipient_id)
    references public.agreement_copy_recipients (workspace_id, agreement_id, id) deferrable initially deferred;


with actors as (
  select e.id, a.sender_id, s.member_id
    from public.agreement_events e
    join public.agreements a on a.workspace_id = e.workspace_id and a.id = e.agreement_id
    left join public.agreement_signers s on s.workspace_id = e.workspace_id
      and s.agreement_id = e.agreement_id and s.id = e.signer_id
)
update public.agreement_events e
   set actor_method = case when e.kind in ('created', 'sent') or
       (e.kind in ('opened', 'consented', 'signed') and actors.member_id is not null) then 'member'
       when e.kind in ('opened', 'consented', 'signed') and e.signer_id is not null
         then 'email_link' else 'system' end,
       actor_member_id = case when e.kind in ('created', 'sent') then actors.sender_id
         when e.kind in ('opened', 'consented', 'signed') then actors.member_id end,
       consent_version = case when e.kind = 'consented' then 1 end
  from actors where actors.id = e.id;

-- The original email RPC wrote both timestamps from the same receipt. Pair
-- any equal-time receipts and events one-to-one, without appending duplicates.
with receipts as (
  select *, row_number() over (partition by workspace_id, agreement_id, sent_at, signer_id order by id) as ordinal
    from public.email_outbox where status = 'sent'
), events as (
  select *, row_number() over (partition by workspace_id, agreement_id, at, signer_id order by id) as ordinal
    from public.agreement_events where kind = 'emailed'
)
update public.agreement_events e
   set email_receipt_id = m.id, email_kind = m.kind, email_member_id = m.member_id,
       email_copy_recipient_id = m.copy_recipient_id, provider_message_id = m.provider_message_id
  from receipts m join events old on old.workspace_id = m.workspace_id and old.agreement_id = m.agreement_id
    and old.at = m.sent_at and old.signer_id is not distinct from m.signer_id and old.ordinal = m.ordinal
 where e.id = old.id;

-- Old completed fields have commit times only. Preserve that distinction.
insert into public.agreement_events (
  workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id,
  field_id, field_type, field_label, field_page, field_source
)
select f.workspace_id, f.agreement_id, f.signer_id, 'field_filled', f.filled_at,
       e.ip, e.user_agent, e.actor_method, e.actor_member_id, f.id, f.type, f.label, f.page, 'legacy_commit'
  from public.agreement_fields f
  join public.agreement_events e on e.workspace_id = f.workspace_id and e.agreement_id = f.agreement_id
    and e.signer_id = f.signer_id and e.kind = 'signed'
 where f.filled_at is not null and f.value not in ('""'::jsonb, 'false'::jsonb);

-- The backfill above queued checks for the deferred foreign keys; run them now,
-- because ALTER TABLE refuses a table with pending trigger events.
set constraints all immediate;

alter table public.agreement_events
  alter column actor_method set not null,
  add constraint agreement_events_actor_check check (
    actor_method in ('member', 'email_link', 'system')
    and (actor_method = 'member') = (actor_member_id is not null)
    and (actor_method <> 'email_link' or signer_id is not null)
  ),
  add constraint agreement_events_consent_check check (
    (kind = 'consented') = (consent_version is not null) and consent_version > 0
  ),
  add constraint agreement_events_field_check check (
    (kind = 'field_filled' and field_id is not null and field_type is not null and field_page is not null
      and field_page > 0 and field_source is not null and field_source in ('save', 'finish', 'legacy_commit'))
    or (kind <> 'field_filled' and num_nonnulls(field_id, field_type, field_label, field_page, field_source) = 0)
  ),
  add constraint agreement_events_email_check check (
    (kind = 'emailed' and email_receipt_id is not null
      and email_kind is not null and email_kind in ('signing_request', 'signer_signed', 'completion')
      and num_nonnulls(signer_id, email_member_id, email_copy_recipient_id) = 1)
    or num_nonnulls(email_receipt_id, email_kind, email_member_id, email_copy_recipient_id, provider_message_id) = 0
  );

create unique index agreement_events_field_once_idx on public.agreement_events (workspace_id, agreement_id, field_id)
  where kind = 'field_filled';
create unique index agreement_events_email_once_idx on public.agreement_events (email_receipt_id)
  where email_receipt_id is not null;

-- Create and Send already check the sender in their RPCs. Keep those RPCs
-- compatible with the development app during the migration and subsequent push.
create function public.set_agreement_event_actor()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if new.actor_method is null then
    if new.kind in ('created', 'sent') then
      select a.sender_id into strict new.actor_member_id from public.agreements a
       where a.workspace_id = new.workspace_id and a.id = new.agreement_id;
      new.actor_method := 'member';
    else
      new.actor_method := 'system';
    end if;
  end if;
  return new;
end;
$$;

create trigger agreement_event_actor before insert on public.agreement_events
  for each row execute function public.set_agreement_event_actor();

-- A scalar aggregate keeps the full history past the Data API row limit.
-- Clerk IDs for the actors and member recipients come back in the same read.
create function public.read_agreement_events(p_workspace_id uuid, p_agreement_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with events as (
    select e.* from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
  ), member_ids as (
    select actor_member_id as id from events where actor_member_id is not null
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
        workspace_id, sender_id, document_id, title, subject, message, is_sample, reference
      ) values (
        p_workspace_id, p_member_id, v_document_id,
        p_draft ->> 'title', p_draft ->> 'subject', p_draft ->> 'message',
        coalesce((p_draft ->> 'is_sample')::boolean, false),
        coalesce(p_draft ->> 'reference', public.generate_agreement_reference())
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

-- Trailing defaults preserve the existing RPC argument names for the deployed
-- development app. Drop the old signatures so PostgREST has one match.
drop function public.record_signer_activity(uuid, uuid, text, text, inet, text);
drop function public.save_signing_draft(uuid, uuid, text, integer, jsonb, text);
drop function public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text);

create or replace function public.record_signer_activity(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_kind text,
  p_ip inet, p_user_agent text, p_actor_member_id uuid default null, p_consent_version integer default 1
)
returns void
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_member_id uuid;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if p_kind is null or p_kind not in ('opened', 'consented') then
    raise exception 'invalid_signer_activity' using errcode = 'PT400';
  end if;
  if v_signer.signed_at is not null then
    return;
  end if;
  if p_kind = 'consented' and not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.kind = 'opened'
  ) then
    raise exception 'signer_has_not_opened' using errcode = 'PT409';
  end if;

  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id, consent_version
  ) values (p_workspace_id, p_agreement_id, p_signer_id, p_kind, clock_timestamp(), p_ip, p_user_agent,
    case when v_member_id is null then 'email_link' else 'member' end, v_member_id,
    case when p_kind = 'consented' then p_consent_version end)
  on conflict (workspace_id, agreement_id, signer_id, kind)
    where kind in ('opened', 'consented', 'signed') do nothing;
end;
$$;

create or replace function public.save_signing_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_style text, p_ip inet default null, p_user_agent text default null,
  p_actor_member_id uuid default null
)
returns public.agreement_signing_drafts
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_draft public.agreement_signing_drafts;
  v_member_id uuid;
  v_evidence jsonb;
  v_fields jsonb;
  v_style jsonb;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.signed_at is not null then
    raise exception 'signer_already_signed' using errcode = 'PT409';
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.kind = 'consented'
  ) then
    raise exception 'signer_has_not_consented' using errcode = 'PT409';
  end if;
  if jsonb_typeof(p_values) is distinct from 'object'
     or (p_style is not null and p_style not in ('script', 'serif', 'print')) then
    raise exception 'invalid_signing_draft' using errcode = 'PT400';
  end if;
  if exists (
    select 1 from jsonb_each(p_values) as v(key, value)
    left join public.agreement_fields f on f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
      and f.signer_id = p_signer_id and f.id = v.key
    where f.id is null or f.type in ('signature', 'initials', 'full_name', 'email', 'date_signed')
       or jsonb_typeof(v.value) <> case when f.type = 'checkbox' then 'boolean' else 'string' end
  ) then
    raise exception 'invalid_signing_draft' using errcode = 'PT400';
  end if;

  select d.* into v_draft from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  if coalesce(v_draft.revision, 0) is distinct from p_revision then
    raise exception 'stale_signing_draft' using errcode = 'PT409';
  end if;
  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  v_evidence := jsonb_build_object('at', clock_timestamp(), 'ip', p_ip, 'user_agent', p_user_agent,
    'actor_method', case when v_member_id is null then 'email_link' else 'member' end, 'actor_member_id', v_member_id);
  select coalesce(jsonb_object_agg(v.key, case
      when v.value is distinct from v_draft.field_values -> v.key then v_evidence
      else v_draft.field_evidence -> v.key end) filter (
        where v.value is distinct from v_draft.field_values -> v.key or v_draft.field_evidence ? v.key
      ), '{}'::jsonb)
    into v_fields from jsonb_each(p_values) as v(key, value);
  v_style := case when p_style is null then null
    when p_style is distinct from v_draft.adopted_style then v_evidence else v_draft.style_evidence end;

  insert into public.agreement_signing_drafts (
    workspace_id, agreement_id, signer_id, revision, field_values, adopted_style, field_evidence, style_evidence
  ) values (p_workspace_id, p_agreement_id, p_signer_id, p_revision + 1, p_values, p_style, v_fields, v_style)
  on conflict (workspace_id, agreement_id, signer_id) do update
    set revision = excluded.revision, field_values = excluded.field_values, adopted_style = excluded.adopted_style,
        field_evidence = excluded.field_evidence, style_evidence = excluded.style_evidence
  returning * into v_draft;
  return v_draft;
end;
$$;

create or replace function public.finish_signing(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text,
  p_actor_member_id uuid default null
)
returns table (signed_at timestamptz, needs_completion boolean)
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_signer public.agreement_signers;
  v_draft public.agreement_signing_drafts;
  v_signed_at timestamptz;
  v_event_id uuid;
  v_last boolean;
  v_member_id uuid;
  v_actor_method text;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.signed_at is not null then
    return query select v_signer.signed_at, false;
    return;
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.kind = 'consented'
  ) then
    raise exception 'signer_has_not_consented' using errcode = 'PT409';
  end if;
  select d.* into v_draft from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  if coalesce(v_draft.revision, 0) is distinct from p_revision then
    raise exception 'stale_signing_draft' using errcode = 'PT409';
  end if;
  if v_draft.adopted_style is null or jsonb_typeof(p_values) is distinct from 'object'
     or p_finish_download_token_hash is null or p_finish_download_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_finish' using errcode = 'PT400';
  end if;
  if exists (
    select 1 from jsonb_each(p_values) as v(key, value)
    left join public.agreement_fields f on f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
      and f.signer_id = p_signer_id and f.id = v.key
    where f.id is null or jsonb_typeof(v.value) <> case when f.type = 'checkbox' then 'boolean' else 'string' end
  ) or exists (
    select 1 from public.agreement_fields f
     where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id and f.signer_id = p_signer_id
       and ((f.required and (not (p_values ? f.id) or btrim(p_values ->> f.id) = ''
                            or (f.type = 'checkbox' and p_values -> f.id = 'false'::jsonb)))
            or (f.type in ('company', 'job_title', 'date', 'text', 'checkbox')
                and (p_values -> f.id) is distinct from (v_draft.field_values -> f.id)))
  ) then
    raise exception 'invalid_finish' using errcode = 'PT400';
  end if;

  v_signed_at := clock_timestamp();
  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  v_actor_method := case when v_member_id is null then 'email_link' else 'member' end;

  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id,
    field_id, field_type, field_label, field_page, field_source
  )
  select f.workspace_id, f.agreement_id, f.signer_id, 'field_filled',
         coalesce((e.context ->> 'at')::timestamptz, v_signed_at),
         case when e.context is null then p_ip else (e.context ->> 'ip')::inet end,
         case when e.context is null then p_user_agent else e.context ->> 'user_agent' end,
         coalesce(e.context ->> 'actor_method', v_actor_method),
         case when e.context is null then v_member_id else (e.context ->> 'actor_member_id')::uuid end,
         f.id, f.type, f.label, f.page,
         case when e.context is not null then 'save'
           when f.type in ('full_name', 'email', 'date_signed') then 'finish' else 'legacy_commit' end
    from public.agreement_fields f
    cross join lateral (select case
      when f.type in ('signature', 'initials') then v_draft.style_evidence
      else v_draft.field_evidence -> f.id end as context) e
   where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id and f.signer_id = p_signer_id
     and p_values ? f.id and p_values -> f.id not in ('""'::jsonb, 'false'::jsonb);

  update public.agreement_fields f set value = p_values -> f.id, filled_at = v_signed_at
   where f.workspace_id = p_workspace_id and f.agreement_id = p_agreement_id
     and f.signer_id = p_signer_id and p_values ? f.id;
  update public.agreement_signers s set signed_at = v_signed_at, adopted_style = v_draft.adopted_style
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  delete from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'signed', v_signed_at, p_ip, p_user_agent,
    v_actor_method, v_member_id)
  returning id into v_event_id;

  select not exists (
    select 1 from public.agreement_signers s
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.signed_at is null
  ) into v_last;
  if v_last then
    update public.agreements a
       set completion_event_id = v_event_id, completion_started_at = v_signed_at,
           finish_download_token_hash = p_finish_download_token_hash
     where a.workspace_id = p_workspace_id and a.id = p_agreement_id;
  end if;
  return query select v_signed_at, v_last;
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
    insert into public.agreement_events (
      workspace_id, agreement_id, kind, signer_id, at, actor_method, email_receipt_id,
      email_kind, email_member_id, email_copy_recipient_id, provider_message_id
    ) values (p_workspace_id, p_agreement_id, 'emailed', v_receipt.signer_id, v_receipt.sent_at, 'system',
      v_receipt.id, v_receipt.kind, v_receipt.member_id, v_receipt.copy_recipient_id, v_receipt.provider_message_id);
  end if;
  return true;
end;
$$;

revoke all on function public.generate_agreement_reference(),
  public.reject_agreement_reference_change(),
  public.set_agreement_event_actor(),
  public.read_agreement_events(uuid, uuid),
  public.record_signer_activity(uuid, uuid, text, text, inet, text, uuid, integer),
  public.save_signing_draft(uuid, uuid, text, integer, jsonb, text, inet, text, uuid),
  public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text, uuid)
  from public, anon, authenticated;
grant execute on function public.generate_agreement_reference(),
  public.reject_agreement_reference_change(),
  public.set_agreement_event_actor(),
  public.read_agreement_events(uuid, uuid),
  public.record_signer_activity(uuid, uuid, text, text, inet, text, uuid, integer),
  public.save_signing_draft(uuid, uuid, text, integer, jsonb, text, inet, text, uuid),
  public.finish_signing(uuid, uuid, text, integer, jsonb, text, inet, text, uuid)
  to service_role;
