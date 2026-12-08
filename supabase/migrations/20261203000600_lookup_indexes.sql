-- Indexes for three lookups that scanned their whole table (Neon performance audit, 3 Dec 2026).

-- "Needs my signature": a member's invitations by workspace and verified email
-- (src/lib/data/real/visibility.ts). The unique email index leads with agreement_id
-- and uses lower(email), so it can't serve this lookup.
create index if not exists agreement_signers_workspace_email_idx
  on public.agreement_signers (workspace_id, email) where email is not null;

-- The scheduled drain and /health look for due email across all workspaces
-- (src/lib/email/signing-outbox.ts, src/app/health/route.ts). The existing due index
-- leads with workspace_id, so it can't serve a query without one.
create index if not exists email_outbox_pending_next_idx
  on public.email_outbox (next_at) where status = 'pending';

create index if not exists email_outbox_sending_claimed_idx
  on public.email_outbox (claimed_at) where status = 'sending';
