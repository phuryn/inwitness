-- The new caller supplies the document it copied in Storage. The original
-- signature remains available while deployed builds still copy document_id.
create or replace function public.copy_agreement_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid, p_document_id uuid, p_reference text,
  p_ip inet, p_user_agent text, p_source_document_id uuid
)
returns public.agreements
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_source public.agreements;
  v_draft public.agreements;
  v_template_copy boolean;
begin
  select a.* into v_source from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id
     and a.status in ('completed', 'declined', 'voided', 'expired') for update;
  if not found then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  v_template_copy := p_source_document_id is not null;
  if v_template_copy and (v_source.source_template_id is null or
      p_source_document_id <> coalesce(v_source.template_base_document_id, v_source.document_id)) then
    raise exception 'not_found' using errcode = 'PT404';
  end if;

  insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
  select p_document_id, d.workspace_id, d.uploaded_by, d.file_name, d.page_count, d.byte_size, d.sha256
    from public.documents d
   where d.workspace_id = p_workspace_id and d.uploaded_by = p_member_id
     and d.id = coalesce(p_source_document_id, v_source.document_id);

  insert into public.agreements (
    workspace_id, sender_id, document_id, title, subject, message, sign_in_order, reference, copied_from_id, folder_id,
    source_template_id, sender_values
  ) values (
    p_workspace_id, p_member_id, p_document_id, v_source.title, v_source.subject, v_source.message,
    v_source.sign_in_order, p_reference, v_source.id, v_source.folder_id,
    case when v_template_copy then v_source.source_template_id end,
    case when v_template_copy then v_source.sender_values else '[]'::jsonb end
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

revoke all on function public.copy_agreement_draft(uuid, uuid, uuid, uuid, text, inet, text, uuid)
  from public, anon, authenticated;
grant execute on function public.copy_agreement_draft(uuid, uuid, uuid, uuid, text, inet, text, uuid)
  to service_role;

create or replace function public.copy_agreement_draft(
  p_workspace_id uuid, p_agreement_id uuid, p_member_id uuid, p_document_id uuid, p_reference text,
  p_ip inet, p_user_agent text
)
returns public.agreements
language sql security invoker
set search_path = ''
as $$
  select * from public.copy_agreement_draft(
    p_workspace_id, p_agreement_id, p_member_id, p_document_id, p_reference, p_ip, p_user_agent, null::uuid
  );
$$;
