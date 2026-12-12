alter table public.agreement_signers
  add column signed_member_identity jsonb,
  add constraint signed_member_identity_requires_signature
    check (signed_member_identity is null or signed_at is not null);

-- Keep earlier callers working through the optional Finish identity parameters.
drop function public.finish_signing_with_identity(uuid, uuid, text, integer, jsonb, text, inet, text, text, uuid, integer);

create or replace function public.finish_signing_with_identity(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text,
  p_drawn_signer_name text, p_actor_member_id uuid default null, p_identity_version integer default 0,
  p_signed_member_name text default null, p_signed_member_email text default null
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
    adopted_style = v_draft.adopted_style, drawn_adoption = v_draft.drawn_adoption,
    signed_member_identity = case
      when p_actor_member_id is not null and p_signed_member_name is not null and p_signed_member_email is not null
      then jsonb_build_object('id', v_member_id, 'name', p_signed_member_name, 'email', p_signed_member_email)
    end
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

revoke all on function public.finish_signing_with_identity(uuid, uuid, text, integer, jsonb, text, inet, text, text, uuid, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.finish_signing_with_identity(uuid, uuid, text, integer, jsonb, text, inet, text, text, uuid, integer, text, text)
  to service_role;

create or replace function public.stale_upload_objects()
returns setof text language sql stable security definer set search_path = '' as $$
  with candidates as (
    select o.name, o.created_at, path.parts[1]::uuid as workspace_id,
           path.parts[2] is not null as library, path.parts[3]::uuid as version_id,
           path.parts[4] = 'incoming' as incoming
      from storage.objects o
     cross join lateral (select regexp_match(o.name,
       '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(?:(library)/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(incoming|frozen|original)\.(pdf|docx?)$'
     ) as parts) path
     where o.bucket_id = 'agreement-documents' and o.created_at < now() - interval '24 hours'
       and path.parts is not null
  )
  select c.name from candidates c
   where c.incoming
      or case when c.library then
        not exists (select 1 from public.library_documents d
          where d.workspace_id = c.workspace_id and d.version_id = c.version_id and d.deleted_at is null)
        and not exists (select 1 from public.templates t
          where t.workspace_id = c.workspace_id and t.id = c.version_id)
      else not exists (select 1 from public.documents d
        where d.workspace_id = c.workspace_id and d.id = c.version_id)
      end
   order by c.created_at, c.name
   limit 1000;
$$;
