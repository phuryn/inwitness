-- Retain identifying context only for agreements that already have a report.
alter table public.abuse_reports
  add column title text,
  add column sender_id uuid,
  add column sent_at timestamptz;

update public.abuse_reports r
   set title = s.title, sender_id = s.sender_id, sent_at = s.sent_at
  from public.abuse_report_subjects s
 where s.workspace_id = r.workspace_id and s.agreement_id = r.agreement_id;

drop view public.abuse_report_subjects;
alter table public.abuse_report_tombstones
  drop column title,
  drop column sender_id,
  drop column sent_at,
  add column deleted_at timestamptz;
-- Historical tombstones have no deletion time. New ones always record it.

create view public.abuse_report_subjects with (security_invoker = true) as
select id as agreement_id, workspace_id from public.agreements where sent_at is not null
union all
select agreement_id, workspace_id from public.abuse_report_tombstones;
revoke all on public.abuse_report_subjects from public, anon, authenticated, service_role;
grant select on public.abuse_report_subjects to service_role;

create or replace function public.retain_agreement_for_abuse_reports()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.abuse_report_tombstones (agreement_id, workspace_id, deleted_at)
  select old.id, old.workspace_id, clock_timestamp()
   where exists (select 1 from public.workspaces where id = old.workspace_id);
  return old;
end;
$$;

create or replace function public.record_abuse_report(p_agreement_id uuid, p_reason text, p_message jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_workspace uuid;
  v_title text;
  v_sender uuid;
  v_sent_at timestamptz;
  v_deleted_at timestamptz;
  v_report uuid;
begin
  select a.workspace_id, a.title, coalesce(sent.actor_member_id, a.sender_id), a.sent_at
    into v_workspace, v_title, v_sender, v_sent_at
    from public.agreements a
    left join lateral (
      select e.actor_member_id from public.agreement_events e
       where e.workspace_id = a.workspace_id and e.agreement_id = a.id and e.kind = 'sent'
       order by e.at, e.id limit 1
    ) sent on true
   where a.id = p_agreement_id and a.sent_at is not null for key share of a;
  if not found then
    select t.workspace_id, t.deleted_at into v_workspace, v_deleted_at
      from public.abuse_report_tombstones t join public.workspaces w on w.id = t.workspace_id
     where t.agreement_id = p_agreement_id for key share of w;
    if not found then return false; end if;
    p_message := p_message || jsonb_build_object('deleted_agreement', jsonb_build_object('deleted_at', v_deleted_at));
  end if;
  insert into public.abuse_reports (workspace_id, agreement_id, reason, title, sender_id, sent_at)
    values (v_workspace, p_agreement_id, p_reason, v_title, v_sender, v_sent_at)
    on conflict (workspace_id, agreement_id, reason) do nothing returning id into v_report;
  if v_report is not null then
    insert into public.email_outbox (workspace_id, kind, abuse_report_id, message)
      values (v_workspace, 'abuse_report', v_report, p_message);
  end if;
  return true;
end;
$$;
