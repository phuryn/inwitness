create function public.retry_ordered_invitation(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_signer_id text,
  p_receipt_id uuid, p_identity_version integer, p_message jsonb, p_token_hash text, p_link_seed text
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_agreement public.agreements;
  v_signer public.agreement_signers;
  v_now timestamptz;
  v_replace_link boolean;
begin
  select a.* into v_agreement from public.agreements a
   where a.workspace_id = p_workspace_id and a.id = p_agreement_id and a.sender_id = p_member_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_now := clock_timestamp();
  if not v_agreement.sign_in_order or v_agreement.status <> 'waiting' or v_agreement.completion_event_id is not null
      or v_agreement.expires_at <= v_now then return false; end if;

  select s.* into v_signer from public.agreement_signers s
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  if not found or v_signer.identity_version is distinct from p_identity_version
      or v_signer.signed_at is not null or v_signer.invited_at is not null or v_signer.bounced_at is not null
      or v_signer.last_manual_reminder_at + interval '24 hours' > v_now
      or exists (
        select 1 from public.agreement_signers s
         where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id
           and s.position < v_signer.position and s.signed_at is null
      ) then return false; end if;

  if p_message -> 'ordered_turn' is distinct from 'true'::jsonb then return false; end if;
  if v_signer.member_id is null and v_signer.link_seed is not null and
      (v_signer.link_seed is distinct from p_link_seed or v_signer.token_hash is distinct from p_token_hash) then
    return false;
  end if;
  -- The old terminal receipt scrubbed its payload. Only pre-seed external links need a new bearer.
  v_replace_link := v_signer.member_id is null and v_signer.link_seed is null;
  update public.email_outbox m
     set status = 'pending', attempts = 0, message = p_message, next_at = v_now, last_failure = null,
         identity_version = m.identity_version + case when v_replace_link then 1 else 0 end
   where m.workspace_id = p_workspace_id and m.agreement_id = p_agreement_id and m.id = p_receipt_id
     and m.signer_id = p_signer_id and m.identity_version = p_identity_version
     and m.kind = 'signing_request' and m.status = 'failed' and m.last_failure = 'delivery_unconfirmed';
  if not found then return false; end if;

  if v_replace_link then
    if v_signer.token_hash is not null then
      insert into public.revoked_signing_links (workspace_id, agreement_id, token_hash)
      values (p_workspace_id, p_agreement_id, v_signer.token_hash);
    end if;
    delete from public.agreement_signing_drafts d
     where d.workspace_id = p_workspace_id and d.agreement_id = p_agreement_id and d.signer_id = p_signer_id;
  end if;
  update public.agreement_signers s
     set last_manual_reminder_at = v_now,
         identity_version = s.identity_version + case when v_replace_link then 1 else 0 end,
         token_hash = case when v_replace_link then p_token_hash else s.token_hash end,
         link_seed = case when v_replace_link then p_link_seed else s.link_seed end
   where s.workspace_id = p_workspace_id and s.agreement_id = p_agreement_id and s.id = p_signer_id;
  return true;
end;
$$;

revoke all on function public.retry_ordered_invitation(uuid, uuid, uuid, text, uuid, integer, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.retry_ordered_invitation(uuid, uuid, uuid, text, uuid, integer, jsonb, text, text)
  to service_role;
