create table public.mcp_document_renders (
  id uuid primary key,
  workspace_id uuid not null,
  creator_id uuid not null,
  created_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > created_at),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  intent_hash text not null check (intent_hash ~ '^[0-9a-f]{64}$'),
  title text not null,
  paper text not null check (paper in ('a4', 'letter')),
  sign_in_order boolean not null,
  roles jsonb not null check (jsonb_typeof(roles) = 'array'),
  fields jsonb not null check (jsonb_typeof(fields) = 'array'),
  warnings jsonb not null check (jsonb_typeof(warnings) = 'array'),
  page_count integer not null check (page_count between 1 and 500),
  byte_size integer not null check (byte_size > 0),
  pdf_sha256 text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  foreign key (workspace_id, creator_id) references public.workspace_members(workspace_id, id) on delete cascade
);

create index mcp_document_renders_expiry_idx on public.mcp_document_renders (expires_at);
create index mcp_document_renders_intent_idx on public.mcp_document_renders (workspace_id, intent_hash, expires_at desc);
create index mcp_send_requests_workspace_sent_idx on public.mcp_send_requests (workspace_id, sent_at desc)
  where sent_at is not null;

alter table public.mcp_document_renders enable row level security;
revoke all on public.mcp_document_renders from public, anon, authenticated, service_role;
grant select, insert, delete on public.mcp_document_renders to service_role;

-- Reuse the MCP counters. For renders, the bucket starts at the admission
-- timestamp instead of the start of a minute, so the window is rolling.
create function public.spend_mcp_render_budget(p_workspace_id uuid, p_limit integer)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_window constant interval := interval '10 minutes';
  v_now timestamptz;
  v_oldest timestamptz;
  v_count bigint;
begin
  perform 1 from public.workspaces where id = p_workspace_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_now := clock_timestamp();
  select min(b.minute), coalesce(sum(b.calls), 0) into v_oldest, v_count
    from public.mcp_budgets b where b.scope = 'render' and b.bucket_key = p_workspace_id::text
      and b.minute > v_now - v_window;
  if v_count >= p_limit then
    return greatest(1, ceil(extract(epoch from v_oldest + v_window - v_now))::integer);
  end if;
  insert into public.mcp_budgets as b (scope, bucket_key, minute, calls)
  values ('render', p_workspace_id::text, v_now, 1)
  on conflict (scope, bucket_key, minute) do update set calls = b.calls + 1;
  return 0;
end;
$$;

-- Concurrent identical calls converge on one live render. A canceled or
-- superseded staged object can also be swept by stale_upload_objects.
create function public.register_mcp_document_render(p_render jsonb, p_lifetime_seconds integer)
returns public.mcp_document_renders
language plpgsql security invoker set search_path = '' as $$
declare
  v_candidate public.mcp_document_renders := jsonb_populate_record(null::public.mcp_document_renders, p_render);
  v_existing public.mcp_document_renders;
begin
  perform 1 from public.workspaces where id = v_candidate.workspace_id for no key update;
  if not found then raise exception 'not_found' using errcode = 'PT404'; end if;
  v_candidate.created_at := clock_timestamp();
  select r.* into v_existing from public.mcp_document_renders r
    where r.workspace_id = v_candidate.workspace_id and r.intent_hash = v_candidate.intent_hash
      and r.expires_at > v_candidate.created_at
    order by r.expires_at desc limit 1;
  if found then return v_existing; end if;
  v_candidate.expires_at := v_candidate.created_at + make_interval(secs => p_lifetime_seconds);
  insert into public.mcp_document_renders select (v_candidate).*;
  return v_candidate;
end;
$$;

-- The staged bytes have already been copied to the document path. Commit
-- their document row, the standard draft and the retry claim together.
create function public.start_mcp_render_agreement(
  p_workspace_id uuid, p_member_id uuid, p_request_id uuid, p_intent_hash text,
  p_document jsonb, p_draft jsonb, p_ip inet, p_user_agent text
) returns public.agreements
language plpgsql security invoker set search_path = '' as $$
declare
  v_draft public.agreements;
begin
  insert into public.mcp_send_requests (workspace_id, member_id, request_id, intent_hash)
  values (p_workspace_id, p_member_id, p_request_id, p_intent_hash)
  on conflict do nothing;
  if not found then raise exception 'mcp_request_exists' using errcode = 'PT409'; end if;
  insert into public.documents (id, workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
  values ((p_draft ->> 'document_id')::uuid, p_workspace_id, p_member_id, p_document ->> 'file_name',
    (p_document ->> 'page_count')::integer, (p_document ->> 'byte_size')::integer, p_document ->> 'sha256');
  v_draft := public.save_agreement_draft(p_workspace_id, p_member_id, null, null, p_draft, p_ip, p_user_agent);
  update public.mcp_send_requests set agreement_id = v_draft.id, draft_revision = v_draft.revision
  where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id;
  return v_draft;
end;
$$;

-- Both MCP send tools use this existing RPC and the app's Send transaction.
-- Send holds the workspace quota lock until commit. A burst refusal rolls
-- back the attempted Send, including its outbox and all allowance changes.
create or replace function public.send_mcp_template_agreement(
  p_workspace_id uuid, p_member_id uuid, p_agreement_id uuid, p_request_id uuid, p_revision integer,
  p_pdf_id uuid, p_byte_size integer, p_sha256 text, p_deliveries jsonb,
  p_ip inet, p_user_agent text, p_deadline_days integer, p_reminder_days integer
) returns public.agreements
language plpgsql security invoker set search_path = '' as $$
declare
  v_limit constant integer := 5;
  v_window constant interval := interval '10 minutes';
  v_receipt public.mcp_send_requests;
  v_agreement public.agreements;
  v_retry_at timestamptz;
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

  select r.sent_at + v_window into v_retry_at from public.mcp_send_requests r
    where r.workspace_id = p_workspace_id and r.sent_at > v_agreement.sent_at - v_window
    order by r.sent_at desc limit 1 offset (v_limit - 1);
  if found then
    raise exception 'mcp_send_limit' using errcode = 'PT429',
      detail = jsonb_build_object('reset_at', v_retry_at)::text;
  end if;
  update public.mcp_send_requests set sent_at = v_agreement.sent_at
  where workspace_id = p_workspace_id and member_id = p_member_id and request_id = p_request_id;
  return v_agreement;
end;
$$;

revoke all on function public.spend_mcp_render_budget(uuid, integer),
  public.register_mcp_document_render(jsonb, integer),
  public.start_mcp_render_agreement(uuid, uuid, uuid, text, jsonb, jsonb, inet, text)
  from public, anon, authenticated;
grant execute on function public.spend_mcp_render_budget(uuid, integer),
  public.register_mcp_document_render(jsonb, integer),
  public.start_mcp_render_agreement(uuid, uuid, uuid, text, jsonb, jsonb, inet, text)
  to service_role;
