-- Count accepted corrections even when the agreement and its activity are erased.
create table public.workspace_correction_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  corrected_at timestamptz not null,
  event_id uuid not null,
  primary key (workspace_id, corrected_at, event_id)
);

alter table public.workspace_correction_usage enable row level security;
revoke all on public.workspace_correction_usage from public, anon, authenticated, service_role;
grant select, insert on public.workspace_correction_usage to service_role;

insert into public.workspace_correction_usage (workspace_id, corrected_at, event_id)
select workspace_id, at, id from public.agreement_events where kind = 'corrected';

-- Support agreement deletion's cascade and copy-source nullification.
create index revoked_signing_links_agreement_idx on public.revoked_signing_links (workspace_id, agreement_id);
create index agreements_copy_source_idx on public.agreements (workspace_id, copied_from_id);

-- Match the Library and Templates filters and their stable newest-first ordering.
create index library_documents_active_workspace_idx
  on public.library_documents (workspace_id, updated_at desc, id) where deleted_at is null;
create index library_documents_active_folder_idx
  on public.library_documents (workspace_id, folder_id, updated_at desc, id) where deleted_at is null;
create index templates_folder_updated_idx on public.templates (workspace_id, folder_id, updated_at desc, id);
create index agreement_fields_company_value_idx
  on public.agreement_fields (workspace_id, agreement_id) where type = 'company' and value is not null;

-- The original completion timestamp also anchors download expiry.
alter table public.agreements add column completion_retry_at timestamptz;
create index agreements_completion_retry_idx
  on public.agreements (completion_retry_at nulls first, completion_started_at, id)
  where status = 'waiting' and completion_started_at is not null;

-- A drawn Finish can provide the name of a self-signer whose row has no name.
create or replace function public.snapshot_event_signer()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.signer_id is not null and new.kind not in ('corrected', 'bounced') then
    select s.identity_version,
           case when new.kind = 'signed' and new.signature_adoption ->> 'kind' = 'drawn'
             then coalesce(s.name, new.signer_name) else s.name end,
           coalesce(s.display_email, s.email)
      into new.identity_version, new.signer_name, new.signer_email from public.agreement_signers s
     where s.workspace_id = new.workspace_id and s.agreement_id = new.agreement_id and s.id = new.signer_id;
  end if;
  return new;
end;
$$;

create or replace function public.correct_agreement_signer(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_signer_id text, p_identity_version integer,
  p_name text, p_email text, p_display_email text, p_old_name text, p_old_email text, p_new_member_id uuid,
  p_token_hash text, p_link_seed text, p_message jsonb, p_ip inet, p_user_agent text
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_event_id uuid;
  v_now timestamptz;
  v_usage public.agreement_usage;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= clock_timestamp() then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;
  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_signer.signed_at is not null then raise exception 'already_signed' using errcode = 'PT409'; end if;
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT409';
  end if;
  if (coalesce(v_signer.name, p_old_name), coalesce(v_signer.display_email, v_signer.email, p_old_email))
        is not distinct from (p_name, p_display_email) then
    raise exception 'signer_unchanged' using errcode = 'PT400';
  end if;
  if exists (select 1 from public.agreement_signers s where s.workspace_id = p_workspace_id
       and s.agreement_id = p_agreement_id and s.id <> p_signer_id
       and (s.email = p_email or s.member_id = p_new_member_id)) then
    raise exception 'duplicate_signer' using errcode = 'PT400';
  end if;
  -- Send and the operator pause take this same workspace row lock.
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if exists (
    select 1 from public.workspace_agreement_limits l where l.workspace_id = p_workspace_id and l.pause_reason is not null
  ) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  v_now := clock_timestamp();
  if v_agreement.expires_at <= v_now then
    raise exception 'agreement_not_open' using errcode = 'PT409';
  end if;
  if (select count(*) from public.agreement_events e
      where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
        and e.signer_id = p_signer_id and e.kind = 'corrected') >= 3 then
    raise exception 'signer_correction_limit' using errcode = 'PT429';
  end if;
  v_usage := public.read_workspace_agreement_usage(p_workspace_id, v_now);
  if (select count(*) from public.workspace_correction_usage u where u.workspace_id = p_workspace_id
      and u.corrected_at >= date_trunc('day', v_now, v_usage.timezone)
      and u.corrected_at < v_usage.daily_reset_at) >= v_usage.daily_limit then
    raise exception 'daily_correction_limit' using errcode = 'PT429';
  end if;
  if v_signer.token_hash is not null then
    insert into public.revoked_signing_links (workspace_id, agreement_id, token_hash)
    values (p_workspace_id, p_agreement_id, v_signer.token_hash);
  end if;
  perform public.stop_signing_delivery(p_workspace_id, p_agreement_id, p_signer_id, 'signer_corrected');
  delete from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  update public.agreement_signers s set
    name = p_name, email = p_email, display_email = p_display_email, member_id = p_new_member_id,
    token_hash = p_token_hash, link_seed = p_link_seed, identity_version = s.identity_version + 1,
    invited_at = null, bounced_at = null, last_reminder_at = null
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, actor_method, actor_member_id, ip, user_agent,
    at, identity_version, signer_name, signer_email, previous_name, previous_email
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'corrected', 'member', p_member_id, p_ip, p_user_agent,
    v_now, v_signer.identity_version + 1, p_name, p_display_email,
    coalesce(v_signer.name, p_old_name), coalesce(v_signer.display_email, v_signer.email, p_old_email))
  returning id into v_event_id;
  insert into public.workspace_correction_usage (workspace_id, corrected_at, event_id)
  values (p_workspace_id, v_now, v_event_id);
  insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id, status, message, identity_version)
  values (p_workspace_id, p_agreement_id, v_event_id, p_signer_id,
    case when v_agreement.sign_in_order and exists (
      select 1 from public.agreement_signers s where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
        and s.position < v_signer.position and s.signed_at is null
    ) then 'held' else 'pending' end, p_message, v_signer.identity_version + 1);
end;
$$;

create or replace function public.queue_completed_agreement_copy(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid,
  p_name text, p_email text, p_ip inet, p_user_agent text
)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_copy text := gen_random_uuid()::text;
  v_event uuid;
  v_now timestamptz;
  v_from timestamptz;
  v_until timestamptz;
  v_timezone text;
begin
  perform 1 from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
     and a.sender_id = p_member_id and a.status = 'completed' and a.certificate_required
     and not a.is_sample
   for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if exists (
    select 1 from public.workspace_agreement_limits l where l.workspace_id = p_workspace_id and l.pause_reason is not null
  ) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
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

create or replace function public.finish_signing_with_identity(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text,
  p_drawn_signer_name text, p_actor_member_id uuid default null, p_identity_version integer default 0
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
  v_adoption jsonb;
  v_drawn_signer_name text;
  v_drawn_field jsonb := to_jsonb(chr(31));
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT410';
  end if;
  if v_signer.signed_at is not null then
    return query select v_signer.signed_at, false;
    return;
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.identity_version = v_signer.identity_version and e.kind = 'consented'
  ) then
    raise exception 'signer_has_not_consented' using errcode = 'PT409';
  end if;
  select d.* into v_draft from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  if coalesce(v_draft.revision, 0) is distinct from p_revision then
    raise exception 'stale_signing_draft' using errcode = 'PT409';
  end if;
  if num_nonnulls(v_draft.adopted_style, v_draft.drawn_adoption) <> 1 or jsonb_typeof(p_values) is distinct from 'object'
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
                and (p_values -> f.id) is distinct from (v_draft.field_values -> f.id))
            or (f.type in ('signature', 'initials') and (
              (v_draft.drawn_adoption is not null and (not (v_draft.drawn_adoption ? f.type)
                 or (p_values -> f.id) is distinct from v_drawn_field))
              or (v_draft.drawn_adoption is null and p_values -> f.id = v_drawn_field))))
  ) then
    raise exception 'invalid_finish' using errcode = 'PT400';
  end if;

  if v_draft.drawn_adoption is not null then
    v_drawn_signer_name := coalesce(v_signer.name, p_drawn_signer_name);
    if v_drawn_signer_name is null or btrim(v_drawn_signer_name) = ''
      or char_length(v_drawn_signer_name) > 512 or v_drawn_signer_name ~ '[[:cntrl:]]' then
      raise exception 'invalid_finish' using errcode = 'PT400';
    end if;
  end if;

  v_signed_at := clock_timestamp();
  if exists (select 1 from public.agreements a where a.workspace_id = p_workspace_id and a.id = p_agreement_id
      and a.completion_event_id is null and a.expires_at <= v_signed_at) then
    raise exception 'agreement_closed' using errcode = 'PT410';
  end if;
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
  update public.agreement_signers s set signed_at = v_signed_at,
    adopted_style = v_draft.adopted_style, drawn_adoption = v_draft.drawn_adoption
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  delete from public.agreement_signing_drafts d
   where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  if v_draft.drawn_adoption is null then
    v_adoption := jsonb_build_object('kind', 'typed', 'style', v_draft.adopted_style);
  else
    select jsonb_build_object('kind', 'drawn') || jsonb_object_agg(mark.key, mark.value - 'strokes')
      into v_adoption from jsonb_each(v_draft.drawn_adoption) as mark;
  end if;
  insert into public.agreement_events (
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id, signature_adoption, signer_name
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'signed', v_signed_at, p_ip, p_user_agent,
    v_actor_method, v_member_id, v_adoption, v_drawn_signer_name)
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

revoke all on function public.finish_signing_with_identity(uuid, uuid, text, integer, jsonb, text, inet, text, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.finish_signing_with_identity(uuid, uuid, text, integer, jsonb, text, inet, text, text, uuid, integer)
  to service_role;

create or replace function public.finish_signing(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text,
  p_actor_member_id uuid default null, p_identity_version integer default 0
)
returns table (signed_at timestamptz, needs_completion boolean)
language sql security invoker set search_path = '' as $$
  select * from public.finish_signing_with_identity(p_workspace_id, p_agreement_id, p_signer_id, p_revision,
    p_values, p_finish_download_token_hash, p_ip, p_user_agent, null, p_actor_member_id, p_identity_version);
$$;

-- Release a stale self-binding while sending the draft as an outside invitation.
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
  v_usage public.agreement_usage;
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

  -- Lock before checking the pause, reading usage and taking the timestamp.
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if exists (
    select 1 from public.workspace_agreement_limits l where l.workspace_id = p_workspace_id and l.pause_reason is not null
  ) then
    raise exception 'workspace_sending_paused' using errcode = 'PT429';
  end if;
  if not v_agreement.is_sample then
    v_sent_at := clock_timestamp();
    v_usage := public.read_workspace_agreement_usage(p_workspace_id, v_sent_at);
    if v_usage.monthly_count >= v_usage.monthly_limit then
      raise exception 'monthly_agreement_limit' using errcode = 'PT429',
        detail = jsonb_build_object('reset_at', v_usage.monthly_reset_at, 'timezone', v_usage.timezone)::text;
    end if;
    if v_usage.daily_count >= v_usage.daily_limit then
      raise exception 'daily_agreement_limit' using errcode = 'PT429',
        detail = jsonb_build_object('reset_at', v_usage.daily_reset_at, 'timezone', v_usage.timezone)::text;
    end if;
  else
    v_sent_at := clock_timestamp();
  end if;

  -- Counting the updated signers also catches duplicate or unknown delivery IDs.
  update public.agreement_signers s
     set token_hash = d.token_hash,
       member_id = case when d.outside_email is not null then null else coalesce(s.member_id, d.member_id,
         case when d.clerk_user_id is not null then
           (public.ensure_workspace_member(p_workspace_id, d.clerk_user_id)).id
         end) end,
       name = coalesce(d.outside_name, s.name),
       email = coalesce(d.outside_email, s.email),
       display_email = coalesce(d.outside_display_email, s.display_email)
    from jsonb_to_recordset(p_deliveries) as d(signer_id text, token_hash text, member_id uuid, clerk_user_id text,
      outside_name text, outside_email text, outside_display_email text)
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
     and s.id = d.signer_id and d.token_hash ~ '^[0-9a-f]{64}$'
     and (num_nonnulls(d.outside_name, d.outside_email, d.outside_display_email) = 0
       or (num_nonnulls(d.outside_name, d.outside_email, d.outside_display_email) = 3
           and s.member_id = p_member_id and d.member_id is null and d.clerk_user_id is null
           and not v_agreement.is_sample));
  get diagnostics v_delivery_count = row_count;
  if v_delivery_count <> v_signer_count or jsonb_array_length(p_deliveries) <> v_signer_count then
    raise exception 'signer_deliveries_do_not_match' using errcode = 'PT400';
  end if;

  update public.agreements a
     set status = 'waiting', sent_at = v_sent_at, revision = a.revision + 1
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id
   returning a.* into v_agreement;

  insert into public.agreement_events (workspace_id, agreement_id, kind, at, ip, user_agent)
  values (p_workspace_id, p_agreement_id, 'sent', v_sent_at, p_ip, p_user_agent)
  returning id into v_event_id;

  -- The old sender supplied no message for a self-signing sample.
  if v_agreement.is_sample then
    insert into public.email_outbox (workspace_id, agreement_id, event_id, signer_id)
    select p_workspace_id, p_agreement_id, v_event_id, s.id
      from public.agreement_signers s
      join jsonb_to_recordset(p_deliveries) d(signer_id text, message jsonb) on d.signer_id = s.id
     where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
       and s.member_id = p_member_id and jsonb_typeof(d.message) = 'object'
    on conflict do nothing;
  end if;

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

  if not v_agreement.is_sample and v_usage.monthly_count + 1 in (400, 500) then
    with milestone as (
      insert into public.workspace_usage_milestones (workspace_id, usage_month, usage_count)
      values (p_workspace_id, v_usage.month_start, v_usage.monthly_count + 1)
      on conflict do nothing returning usage_month, usage_count
    )
    insert into public.email_outbox (workspace_id, agreement_id, event_id, kind, usage_month, usage_count, message)
    select p_workspace_id, p_agreement_id, v_event_id, 'usage_notice', milestone.usage_month,
      milestone.usage_count, jsonb_build_object(
        'count', milestone.usage_count, 'limit', v_usage.monthly_limit,
        'reset_at', v_usage.monthly_reset_at, 'timezone', v_usage.timezone
      )
    from milestone;
  end if;

  return v_agreement;
end;
$$;
