-- Keep both the deployed typed RPC and the new adoption entry point callable.
begin;

create function public.valid_signature_style(p_style text)
returns boolean
language sql immutable strict security invoker
set search_path = ''
as $$
  select p_style in ('script', 'serif', 'print', 'allura', 'great-vibes', 'dancing-script',
    'caveat', 'parisienne', 'alex-brush', 'sacramento', 'pinyon-script');
$$;

create function public.valid_drawn_mark(p_mark jsonb, p_width integer, p_height integer)
returns boolean
language plpgsql immutable security invoker
set search_path = ''
as $$
declare
  v_strokes jsonb;
  v_stroke jsonb;
  v_point jsonb;
  v_previous jsonb;
  v_x integer;
  v_y integer;
  v_left integer := p_width;
  v_right integer := 0;
  v_top integer := p_height;
  v_bottom integer := 0;
  v_points integer := 0;
  v_has_segment boolean := false;
  v_canonical text;
begin
  if jsonb_typeof(p_mark) is distinct from 'object' then return false; end if;
  if not (p_mark ?& array['strokes', 'pointerType', 'sha256'])
     or p_mark - array['strokes', 'pointerType', 'sha256'] <> '{}'::jsonb
     or jsonb_typeof(p_mark -> 'pointerType') is distinct from 'string'
     or p_mark ->> 'pointerType' not in ('mouse', 'touch', 'pen')
     or jsonb_typeof(p_mark -> 'sha256') is distinct from 'string'
     or p_mark ->> 'sha256' !~ '^[0-9a-f]{64}$' then return false; end if;

  v_strokes := p_mark -> 'strokes';
  if jsonb_typeof(v_strokes) is distinct from 'array' then return false; end if;
  if jsonb_array_length(v_strokes) not between 1 and 32 then return false; end if;
  for v_stroke in select value from jsonb_array_elements(v_strokes) loop
    if jsonb_typeof(v_stroke) is distinct from 'array' then return false; end if;
    if jsonb_array_length(v_stroke) not between 1 and 256 then return false; end if;
    v_points := v_points + jsonb_array_length(v_stroke);
    if v_points > 1024 then return false; end if;
    v_previous := null;
    for v_point in select value from jsonb_array_elements(v_stroke) loop
      if jsonb_typeof(v_point) is distinct from 'array' then return false; end if;
      if jsonb_array_length(v_point) <> 2
         or jsonb_typeof(v_point -> 0) is distinct from 'number'
         or jsonb_typeof(v_point -> 1) is distinct from 'number'
         or v_point ->> 0 !~ '^[0-9]{1,4}$' or v_point ->> 1 !~ '^[0-9]{1,4}$' then return false; end if;
      v_x := (v_point ->> 0)::integer;
      v_y := (v_point ->> 1)::integer;
      if v_x > p_width or v_y > p_height then return false; end if;
      v_left := least(v_left, v_x);
      v_right := greatest(v_right, v_x);
      v_top := least(v_top, v_y);
      v_bottom := greatest(v_bottom, v_y);
      v_has_segment := v_has_segment or (v_previous is not null and v_previous <> v_point);
      v_previous := v_point;
    end loop;
  end loop;
  if not v_has_segment or v_right - v_left < 12 or v_bottom - v_top < 12 then return false; end if;

  -- The only tokens are integers and array delimiters. Use the same compact
  -- ASCII representation as JSON.stringify on the server.
  v_canonical := replace(v_strokes::text, ' ', '');
  return octet_length(v_canonical) <= 10240
    and encode(sha256(convert_to(v_canonical, 'UTF8')), 'hex') = p_mark ->> 'sha256';
end;
$$;

create function public.valid_drawn_adoption(p_adoption jsonb)
returns boolean
language sql immutable strict security invoker
set search_path = ''
as $$
  select case when jsonb_typeof(p_adoption) = 'object' then
    p_adoption - array['signature', 'initials'] = '{}'::jsonb
    and public.valid_drawn_mark(p_adoption -> 'signature', 1000, 400)
    and (not (p_adoption ? 'initials') or public.valid_drawn_mark(p_adoption -> 'initials', 400, 300))
    else false end;
$$;

alter table public.workspace_members
  drop constraint workspace_members_signature_style_valid,
  add constraint workspace_members_signature_style_valid check (public.valid_signature_style(saved_signature_style));

alter table public.agreement_signing_drafts
  add column drawn_adoption jsonb,
  drop constraint agreement_signing_drafts_adopted_style_check,
  add constraint agreement_signing_drafts_adopted_style_check check (public.valid_signature_style(adopted_style)),
  add constraint agreement_signing_drafts_adoption_check check (
    num_nonnulls(adopted_style, drawn_adoption) <= 1 and public.valid_drawn_adoption(drawn_adoption) is not false
  );

alter table public.agreement_signers
  add column drawn_adoption jsonb,
  drop constraint agreement_signers_adopted_style_check,
  drop constraint agreement_signers_signature_consistent,
  add constraint agreement_signers_adopted_style_check check (public.valid_signature_style(adopted_style)),
  add constraint agreement_signers_signature_consistent check (
    num_nonnulls(adopted_style, drawn_adoption) = case when signed_at is null then 0 else 1 end
    and public.valid_drawn_adoption(drawn_adoption) is not false
  );

alter table public.agreement_events
  add column signature_adoption jsonb,
  add constraint agreement_events_signature_adoption_check check (
    signature_adoption is null or (kind = 'signed' and jsonb_typeof(signature_adoption) = 'object')
  );

create function public.reject_signed_adoption_change()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.signed_at is not null and (
    new.signed_at is distinct from old.signed_at or new.adopted_style is distinct from old.adopted_style
    or new.drawn_adoption is distinct from old.drawn_adoption
  ) then
    raise exception 'signer_already_signed' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

create trigger reject_signed_adoption_change before update of signed_at, adopted_style, drawn_adoption
  on public.agreement_signers for each row execute function public.reject_signed_adoption_change();

create function public.save_signing_adoption_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_style text, p_drawn_adoption jsonb, p_ip inet default null, p_user_agent text default null,
  p_actor_member_id uuid default null, p_identity_version integer default 0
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
  v_drawn jsonb;
begin
  select * into v_signer from public.lock_waiting_signer(p_workspace_id, p_agreement_id, p_signer_id);
  if v_signer.identity_version is distinct from p_identity_version then
    raise exception 'signer_changed' using errcode = 'PT410';
  end if;
  if v_signer.signed_at is not null then
    raise exception 'signer_already_signed' using errcode = 'PT409';
  end if;
  if not exists (
    select 1 from public.agreement_events e
     where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id
       and e.signer_id = p_signer_id and e.identity_version = v_signer.identity_version and e.kind = 'consented'
  ) then
    raise exception 'signer_has_not_consented' using errcode = 'PT409';
  end if;
  if jsonb_typeof(p_values) is distinct from 'object'
     or public.valid_signature_style(p_style) is false
     or (p_drawn_adoption is not null and (p_style is not null or not public.valid_drawn_adoption(p_drawn_adoption))) then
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
  if p_drawn_adoption is not null and (
    not exists (select 1 from public.agreement_fields f where f.workspace_id = p_workspace_id
      and f.agreement_id = p_agreement_id and f.signer_id = p_signer_id and f.type = 'signature')
    or (p_drawn_adoption ? 'initials') is distinct from exists (
      select 1 from public.agreement_fields f where f.workspace_id = p_workspace_id
        and f.agreement_id = p_agreement_id and f.signer_id = p_signer_id and f.type = 'initials')
  ) then
    raise exception 'invalid_signing_draft' using errcode = 'PT400';
  end if;
  v_drawn := case when p_style is not null then null else coalesce(p_drawn_adoption, v_draft.drawn_adoption) end;
  v_member_id := coalesce(p_actor_member_id, v_signer.member_id);
  v_evidence := jsonb_build_object('at', clock_timestamp(), 'ip', p_ip, 'user_agent', p_user_agent,
    'actor_method', case when v_member_id is null then 'email_link' else 'member' end, 'actor_member_id', v_member_id);
  select coalesce(jsonb_object_agg(v.key, case
      when v.value is distinct from v_draft.field_values -> v.key then v_evidence
      else v_draft.field_evidence -> v.key end) filter (
        where v.value is distinct from v_draft.field_values -> v.key or v_draft.field_evidence ? v.key
      ), '{}'::jsonb)
    into v_fields from jsonb_each(p_values) as v(key, value);
  v_style := case when p_style is null and v_drawn is null then null
    when p_style is distinct from v_draft.adopted_style or v_drawn is distinct from v_draft.drawn_adoption
      then v_evidence else v_draft.style_evidence end;

  insert into public.agreement_signing_drafts (
    workspace_id, agreement_id, signer_id, revision, field_values, adopted_style, drawn_adoption, field_evidence, style_evidence, identity_version
  ) values (p_workspace_id, p_agreement_id, p_signer_id, p_revision + 1, p_values, p_style, v_drawn, v_fields, v_style,
    v_signer.identity_version)
  on conflict (workspace_id, agreement_id, signer_id) do update
    set revision = excluded.revision, field_values = excluded.field_values, adopted_style = excluded.adopted_style,
        drawn_adoption = excluded.drawn_adoption,
        field_evidence = excluded.field_evidence, style_evidence = excluded.style_evidence
  returning * into v_draft;
  return v_draft;
end;
$$;

create or replace function public.save_signing_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_style text, p_ip inet default null, p_user_agent text default null,
  p_actor_member_id uuid default null, p_identity_version integer default 0
)
returns public.agreement_signing_drafts
language sql security invoker
set search_path = ''
as $$
  select public.save_signing_adoption_draft(p_workspace_id, p_agreement_id, p_signer_id, p_revision,
    p_values, p_style, null, p_ip, p_user_agent, p_actor_member_id, p_identity_version);
$$;

create or replace function public.finish_signing(
  p_workspace_id uuid, p_agreement_id uuid, p_signer_id text, p_revision integer,
  p_values jsonb, p_finish_download_token_hash text, p_ip inet, p_user_agent text,
  p_actor_member_id uuid default null, p_identity_version integer default 0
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
    workspace_id, agreement_id, signer_id, kind, at, ip, user_agent, actor_method, actor_member_id, signature_adoption
  ) values (p_workspace_id, p_agreement_id, p_signer_id, 'signed', v_signed_at, p_ip, p_user_agent,
    v_actor_method, v_member_id, v_adoption)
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

create or replace function public.save_member_signature_style(
  p_workspace_id uuid,
  p_clerk_user_id text,
  p_style text
)
returns public.workspace_members
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_member public.workspace_members;
begin
  if p_workspace_id is null then
    raise exception 'workspace_not_found' using errcode = 'PT404';
  end if;

  if p_clerk_user_id is null or p_clerk_user_id !~ '^user_[A-Za-z0-9]+$' then
    raise exception 'invalid_clerk_user_id' using errcode = 'PT400';
  end if;

  if public.valid_signature_style(p_style) is not true then
    raise exception 'invalid_signature_style' using errcode = 'PT400';
  end if;

  if not exists (
    select 1 from public.workspaces w where w.id = p_workspace_id
  ) then
    raise exception 'workspace_not_found' using errcode = 'PT404';
  end if;

  insert into public.workspace_members (
    workspace_id,
    clerk_user_id,
    saved_signature_style,
    saved_signature_picked_at
  )
  values (p_workspace_id, p_clerk_user_id, p_style, now())
  on conflict (workspace_id, clerk_user_id)
  do update set
    saved_signature_style = excluded.saved_signature_style,
    saved_signature_picked_at = now()
  returning * into strict v_member;

  return v_member;
end;
$$;

revoke all on function public.valid_signature_style(text),
  public.valid_drawn_mark(jsonb, integer, integer),
  public.valid_drawn_adoption(jsonb),
  public.reject_signed_adoption_change(),
  public.save_signing_adoption_draft(uuid, uuid, text, integer, jsonb, text, jsonb, inet, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.valid_signature_style(text),
  public.valid_drawn_mark(jsonb, integer, integer),
  public.valid_drawn_adoption(jsonb),
  public.reject_signed_adoption_change(),
  public.save_signing_adoption_draft(uuid, uuid, text, integer, jsonb, text, jsonb, inet, text, uuid, integer)
  to service_role;

commit;
