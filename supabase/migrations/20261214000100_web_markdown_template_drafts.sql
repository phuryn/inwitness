-- Web template Use creates a filed draft without reserving an MCP send receipt.
create function public.start_markdown_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_document jsonb, p_draft jsonb,
  p_ip inet, p_user_agent text, p_template_id uuid, p_template_version integer, p_folder_id uuid
) returns public.agreements
language plpgsql security invoker set search_path = '' as $$
declare
  v_revision integer;
  v_draft public.agreements;
begin
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
  select revision into v_revision from public.templates
    where workspace_id = p_workspace_id and id = p_template_id and format = 'markdown' for share;
  if not found then raise exception 'template_not_found' using errcode = 'PT404'; end if;
  if v_revision is distinct from p_template_version then raise exception 'stale_draft' using errcode = 'PT409'; end if;

  insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
  values ((p_draft ->> 'document_id')::uuid, p_workspace_id, p_member_id, p_document ->> 'file_name',
    (p_document ->> 'page_count')::integer, (p_document ->> 'byte_size')::integer, p_document ->> 'sha256');

  v_draft := public.save_filed_agreement_draft(p_workspace_id, p_member_id, null, null,
    p_draft, p_folder_id, p_ip, p_user_agent);
  update public.agreements set source_template_id = p_template_id
    where workspace_id = p_workspace_id and sender_id = p_member_id and id = v_draft.id returning * into v_draft;
  return v_draft;
end;
$$;

revoke all on function public.start_markdown_template_agreement(uuid, uuid, jsonb, jsonb, inet, text, uuid, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.start_markdown_template_agreement(uuid, uuid, jsonb, jsonb, inet, text, uuid, integer, uuid)
  to service_role;
