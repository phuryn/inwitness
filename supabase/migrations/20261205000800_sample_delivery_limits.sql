-- Keep the sample allowance through erasure without keeping an agreement ID or identity.
create table public.workspace_sample_sends (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  sent_at timestamptz not null
);
create index workspace_sample_sends_workspace_sent_idx on public.workspace_sample_sends (workspace_id, sent_at);
alter table public.workspace_sample_sends enable row level security;
revoke all on public.workspace_sample_sends from public, anon, authenticated, service_role;
grant select, insert on public.workspace_sample_sends to service_role;

-- The CLI applies migrations outside a transaction block, so no LOCK TABLE here; a sample
-- sent during the seconds between this backfill and the trigger below goes uncounted once.
insert into public.workspace_sample_sends (workspace_id, sent_at)
  select workspace_id, sent_at from public.agreements where is_sample and sent_at is not null;

-- All deployed Send functions set sent_at here after locking the workspace.
create function public.count_workspace_sample_send()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_timezone text;
  v_local_day date;
  v_start timestamptz;
  v_reset timestamptz;
begin
  select w.timezone into strict v_timezone from public.workspaces w
   where w.id = new.workspace_id for no key update;
  v_local_day := (new.sent_at at time zone v_timezone)::date;
  v_start := v_local_day::timestamp at time zone v_timezone;
  v_reset := (v_local_day + 1)::timestamp at time zone v_timezone;
  if (select count(*) from public.workspace_sample_sends s
       where s.workspace_id = new.workspace_id and s.sent_at >= v_start and s.sent_at < v_reset) >= 3 then
    raise exception 'daily_sample_limit' using errcode = 'PT429',
      detail = jsonb_build_object('reset_at', v_reset, 'timezone', v_timezone)::text;
  end if;
  insert into public.workspace_sample_sends (workspace_id, sent_at) values (new.workspace_id, new.sent_at);
  return new;
end;
$$;
revoke all on function public.count_workspace_sample_send() from public, anon, authenticated;
grant execute on function public.count_workspace_sample_send() to service_role;
create trigger agreement_sample_send before update of sent_at on public.agreements
  for each row when (new.is_sample and old.sent_at is null and new.sent_at is not null)
  execute function public.count_workspace_sample_send();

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
