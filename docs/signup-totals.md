# Sign-up totals

Run the following read-only query on the intended database with operator access. It returns daily totals for the current Warsaw calendar month. Change the date range to inspect earlier periods.

```sql
select day, source, count
from public.signup_source_counts
where day >= date_trunc('month', now() at time zone 'Europe/Warsaw')::date
  and day <= (now() at time zone 'Europe/Warsaw')::date
order by day, source;
```

The signer's offer uses `utm_source=signed`; the practice signing demo uses the ordinary sign-up link. External campaigns can link directly to `/sign-up?utm_source=newsletter` or to the home or pricing page with that tag. A valid campaign label takes precedence over the incoming referrer's host. Without a valid label, the incoming HTTP(S) referrer's hostname is used. Missing or unusable referrers, including the app's own host, are `direct`. Creation through the agent connection is `agent`.

The home and pricing pages carry the source into their own Start free links. Browsing to other pages before choosing Start free can lose the original source. Links without a source still work as before. Clerk's existing return URLs (`redirect_url` and its fallback and force variants) take precedence when already present; the entry page then only drops the campaign label. The sign-up entry page puts the sanitized source in Clerk's `redirect_url` to the agreements page. No attribution cookies, browser storage, user metadata or visit records are created.

Labels are trimmed, lowercased and limited to 48 ASCII letters, digits, dots and hyphens, beginning with a letter or digit and containing a letter. Invalid labels, email addresses, URLs and numeric IP addresses are discarded; referrer paths, ports, credentials and queries are excluded. Use a shared campaign label, never a person's name or an individual tracking identifier. Counts are approximate because labels and referrer headers can be supplied by visitors and browsers can omit referrers.

The count advances inside `ensure_workspace` when it first inserts a workspace, using the existing creator allowance to exclude subsequent workspaces for a known creator. An organization with no recorded creator is counted once when its workspace is inserted. So the total measures first workspaces, usually created at sign-up: members who join an existing workspace by invitation are not counted until they create their own first workspace, which then counts (usually as `direct`), and the production smoke test's disposable account adds one to `direct` each time it runs. Existing workspaces are unchanged, and there is no historical backfill. The older two-argument RPC remains callable during deployment and does not record attribution. The table has no link to workspace erasure and retains only the aggregate history.

See [Clerk redirect URLs](https://clerk.com/docs/guides/development/customize-redirect-urls) and the [SignUp component](https://clerk.com/docs/nextjs/reference/components/authentication/sign-up).
