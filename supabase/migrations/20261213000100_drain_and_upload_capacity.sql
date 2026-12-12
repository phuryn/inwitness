create or replace view public.deliverable_email_outbox with (security_invoker = true) as
select m.id, m.workspace_id, m.agreement_id, m.status, m.next_at, m.claimed_at, m.claim_token
  from public.email_outbox m
 where (not public.mail_blocked_during_pause(m.kind, m.copy_recipient_id, m.event_id, m.workspace_id, m.agreement_id)
    or not exists (select 1 from public.workspace_agreement_limits l
         where l.workspace_id = m.workspace_id and l.pause_reason is not null))
   and (m.kind <> 'completion' or not exists (
     select 1 from public.agreements a
      where a.workspace_id = m.workspace_id and a.id = m.agreement_id
        and a.certificate_required and a.certificate_sha256 is null
   ));
revoke all on public.deliverable_email_outbox from public, anon, authenticated, service_role;
grant select on public.deliverable_email_outbox to service_role;
