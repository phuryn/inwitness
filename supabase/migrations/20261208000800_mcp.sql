create table public.mcp_send_requests (
  workspace_id uuid not null,
  member_id uuid not null,
  request_id uuid not null,
  intent_hash text not null,
  agreement_id uuid,
  draft_revision integer,
  sent_at timestamptz,
  primary key (workspace_id, member_id, request_id),
  foreign key (workspace_id, member_id) references public.workspace_members(workspace_id, id) on delete cascade
);

create table public.mcp_budgets (
  scope text not null,
  bucket_key text not null,
  minute timestamptz not null,
  calls integer not null,
  primary key (scope, bucket_key, minute)
);

create index mcp_budgets_minute_idx on public.mcp_budgets (minute);

create table public.mcp_call_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  http_method text not null,
  rpc_method text,
  protocol_version text,
  method_header text,
  tool text,
  client text,
  status integer not null,
  outcome text not null,
  duration_ms integer not null
);

create index mcp_call_log_at_idx on public.mcp_call_log (at);

alter table public.mcp_send_requests enable row level security;
alter table public.mcp_budgets enable row level security;
alter table public.mcp_call_log enable row level security;
revoke all on public.mcp_send_requests, public.mcp_budgets, public.mcp_call_log from public, anon, authenticated;
grant select, insert, update on public.mcp_send_requests to service_role;
grant select, insert, update, delete on public.mcp_budgets to service_role;
grant select, insert, delete on public.mcp_call_log to service_role;

create function public.spend_mcp_budget(p_scope text, p_key text)
returns integer language plpgsql security invoker set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_minute timestamptz := date_trunc('minute', v_now);
  v_limit integer := case p_scope when 'admission' then 90 when 'actor' then 30 when 'workspace' then 60 end;
begin
  if v_limit is null then raise exception 'invalid_budget'; end if;
  insert into public.mcp_budgets as budget (scope, bucket_key, minute, calls)
  values (p_scope, p_key, v_minute, 1)
  on conflict (scope, bucket_key, minute) do update set calls = budget.calls + 1
    where budget.calls < v_limit;
  if found then return 0; end if;
  return greatest(1, ceil(extract(epoch from v_minute + interval '1 minute' - v_now))::integer);
end;
$$;

create function public.prune_mcp_records()
returns void language sql security invoker set search_path = ''
as $$
  delete from public.mcp_call_log where at < now() - interval '30 days';
  delete from public.mcp_budgets where minute < now() - interval '10 minutes';
$$;

-- Claim the ID and create its one draft in the same transaction. The agreement ID
-- is deliberately retained in the receipt after an agreement is erased.
create function public.start_mcp_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_request_id uuid, p_intent_hash text,
  p_template_id uuid, p_template_revision integer, p_document_id uuid,
  p_draft jsonb, p_values jsonb, p_ip inet, p_user_agent text
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_draft public.agreements;
begin
  insert into public.mcp_send_requests (workspace_id, member_id, request_id, intent_hash)
  values (p_workspace_id, p_member_id, p_request_id, p_intent_hash)
  on conflict do nothing;
  if not found then raise exception 'mcp_request_exists' using errcode = 'PT409'; end if;
  v_draft := public.start_template_agreement(p_workspace_id, p_member_id, p_template_id, p_template_revision,
    p_document_id, false, false, null, p_draft, p_values, p_ip, p_user_agent);
  update public.mcp_send_requests set agreement_id = v_draft.id, draft_revision = v_draft.revision
  where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id;
  return v_draft;
end;
$$;

create function public.send_mcp_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_request_id uuid, p_revision integer,
  p_pdf_id uuid, p_byte_size integer, p_sha256 text, p_deliveries jsonb,
  p_ip inet, p_user_agent text, p_deadline_days integer, p_reminder_days integer
) returns public.agreements
language plpgsql security invoker set search_path = ''
as $$
declare
  v_receipt public.mcp_send_requests;
  v_agreement public.agreements;
begin
  select * into v_receipt from public.mcp_send_requests
  where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id
    and agreement_id = p_agreement_id and draft_revision = p_revision for update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  if v_receipt.sent_at is not null then raise exception 'mcp_request_exists' using errcode = 'PT409'; end if;
  if p_pdf_id is null then
    v_agreement := public.send_scheduled_agreement(p_workspace_id, p_member_id, p_agreement_id, p_revision,
      p_deliveries, p_ip, p_user_agent, p_deadline_days, p_reminder_days);
  else
    v_agreement := public.send_template_agreement(p_workspace_id, p_member_id, p_agreement_id, p_revision,
      p_pdf_id, p_byte_size, p_sha256, p_deliveries, p_ip, p_user_agent, p_deadline_days, p_reminder_days);
  end if;
  update public.mcp_send_requests set sent_at = v_agreement.sent_at
  where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id;
  return v_agreement;
end;
$$;

revoke all on function public.spend_mcp_budget(text, text), public.prune_mcp_records(),
  public.start_mcp_template_agreement(uuid, uuid, uuid, text, uuid, integer, uuid, jsonb, jsonb, inet, text),
  public.send_mcp_template_agreement(uuid, uuid, uuid, uuid, integer, uuid, integer, text, jsonb, inet, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.spend_mcp_budget(text, text), public.prune_mcp_records(),
  public.start_mcp_template_agreement(uuid, uuid, uuid, text, uuid, integer, uuid, jsonb, jsonb, inet, text),
  public.send_mcp_template_agreement(uuid, uuid, uuid, uuid, integer, uuid, integer, text, jsonb, inet, text, integer, integer)
  to service_role;
