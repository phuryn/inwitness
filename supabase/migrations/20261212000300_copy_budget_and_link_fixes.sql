create or replace function public.begin_workspace_erasure(
  p_workspace_id uuid, p_member_id uuid, p_clerk_org_id text, p_org_role text
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_workspace public.workspaces;
  v_closed_at timestamptz;
begin
  if p_org_role is distinct from 'org:admin' then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('erase:' || p_workspace_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_clerk_org_id, 0));
  perform 1 from public.agreements a where a.workspace_id = p_workspace_id order by a.id for update;
  select w.* into v_workspace from public.workspaces w
   where w.id = p_workspace_id and w.clerk_org_id = p_clerk_org_id for update;
  if not found or not exists (
    select 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.id = p_member_id
  ) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.workspace_agreement_limits l
      where l.workspace_id = p_workspace_id and l.pause_reason is not null) then
    raise exception 'workspace_closure_paused' using errcode = 'PT409';
  end if;
  if not exists (
    select 1 from public.workspace_final_exports e where e.workspace_id = p_workspace_id and e.member_id = p_member_id
      and e.fingerprint = public.workspace_export_fingerprint(p_workspace_id)
  ) or exists (
    select 1 from public.agreements a where a.workspace_id = p_workspace_id and a.status = 'waiting'
      and a.completion_event_id is not null
  ) then
    raise exception 'workspace_export_required' using errcode = 'PT409';
  end if;
  insert into public.erasure_jobs (id, workspace_id, paths, clerk_org_id, clerk_org_hash)
    values (p_workspace_id, p_workspace_id, array[p_workspace_id::text || '/'], p_clerk_org_id,
      encode(sha256(convert_to(p_clerk_org_id, 'UTF8')), 'hex'));
  delete from public.agreements where workspace_id = p_workspace_id;
  v_closed_at := clock_timestamp();
  update public.abuse_report_tombstones
     set closed_at = v_closed_at, clerk_org_id = p_clerk_org_id, deleted_at = null,
         creator_hash = sha256(convert_to(v_workspace.created_by_clerk_user_id, 'UTF8'))
   where workspace_id = p_workspace_id;
  update public.abuse_reports set title = null, sender_id = null, sent_at = null
   where workspace_id = p_workspace_id;
  update public.email_outbox m
     set mailbox_message = null,
         message = case when m.status in ('pending', 'sending')
                   then jsonb_build_object('agreement_id', r.agreement_id, 'reason', r.reason) end
    from public.abuse_reports r
   where m.workspace_id = p_workspace_id and m.abuse_report_id = r.id;
  delete from public.templates where workspace_id = p_workspace_id;
  delete from public.library_documents where workspace_id = p_workspace_id;
  delete from public.folders where workspace_id = p_workspace_id;
  delete from public.workspaces where id = p_workspace_id;
  return true;
end;
$$;
