alter table public.agreement_events
  add column seal_time_source text,
  add column sealed_at timestamptz,
  add constraint agreement_events_seal_check check (
    (seal_time_source is null and sealed_at is null)
    or (kind = 'completed' and seal_time_source is not null
      and seal_time_source in ('tsa', 'clock') and sealed_at is not null)
  );

-- A rolling deploy can still call the original four arguments. The object has
-- already been stored when the caller provides seal evidence.
drop function public.finalize_agreement(uuid, uuid, text, integer);
create function public.finalize_agreement(
  p_workspace_id uuid, p_agreement_id uuid, p_sha256 text, p_byte_size integer,
  p_seal_time_source text default null, p_sealed_at timestamptz default null
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_agreement public.agreements;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_byte_size is null or p_byte_size <= 0
      or (p_seal_time_source is null) <> (p_sealed_at is null)
      or (p_seal_time_source is not null and p_seal_time_source not in ('tsa', 'clock')) then
    raise exception 'invalid_signed_pdf' using errcode = 'PT400';
  end if;
  if v_agreement.status = 'completed' then
    if v_agreement.signed_pdf_sha256 <> p_sha256 or v_agreement.signed_pdf_byte_size <> p_byte_size then
      raise exception 'signed_pdf_mismatch' using errcode = 'PT409';
    end if;
    return v_agreement;
  end if;
  if v_agreement.status <> 'waiting' or v_agreement.completion_event_id is null then
    raise exception 'agreement_not_ready_to_complete' using errcode = 'PT409';
  end if;

  update public.agreements a
     set status = 'completed', completed_at = clock_timestamp(), signed_pdf_sha256 = p_sha256,
         signed_pdf_byte_size = p_byte_size, finish_download_expires_at = clock_timestamp() + interval '15 minutes'
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id returning a.* into v_agreement;
  insert into public.agreement_events (
    workspace_id, agreement_id, kind, at, ip, user_agent, seal_time_source, sealed_at
  )
  select e.workspace_id, e.agreement_id, 'completed', v_agreement.completed_at, e.ip, e.user_agent,
         p_seal_time_source, p_sealed_at
    from public.agreement_events e
   where e.workspace_id = p_workspace_id and e.agreement_id = p_agreement_id and e.id = v_agreement.completion_event_id;
  return v_agreement;
end;
$$;

revoke all on function public.finalize_agreement(uuid, uuid, text, integer, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.finalize_agreement(uuid, uuid, text, integer, text, timestamptz)
  to service_role;
