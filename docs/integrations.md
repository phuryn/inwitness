# Integrations

Configuration reference for the external services and deployment layout used by Inwitness.

## Clerk

Configure these settings on your Clerk development and production instances:

| Setting | Value | Notes |
|---|---|---|
| Organizations | On | Required for workspaces |
| Membership required | On, `force_organization_selection` | Every active session has an organization |
| First organization | Automatic, named using `{{user.first_name}} {{user.last_name}}`. Creator is `org:admin`. | Creates a member's initial workspace at sign-up |
| First and last names | Both required | Ensures automatic organizations and certificates carry full names |
| Organization creation limit | 3 per user, including the automatic organization | The app counts successful provisions per recorded Clerk creator, including after closure. Invitations stay unlimited. |
| Create organization control | Clerk's default control stays visible | Clerk enforces the configured limit |
| Organization deletion by admin | Off | Workspace closure goes through the app's final export and erasure flow |
| Account self-deletion | Off, `delete_self: false` | Prevents orphaned signed evidence while personal erasure is handled separately |
| Bot and email protection | Challenge suspicious sign-ups, minimum ClerkJS version and Device Intelligence checks; block disposable email addresses and email subaddresses | Enable for public sign-up. Production read back 12 Dec 2026 (dashboard Protections tab and `clerk config pull`): all on. The older `captcha_enabled` flag reads false and is not the setting in use. |
| Test mode | On (development only) | Enables `+clerk_test` addresses for automated browser suites |
| Roles and permissions | `org:admin`, `org:member`, app-owned capabilities | Mapped in `src/lib/auth/permissions.ts` |
| Sign-in methods | Email with password, Google | Google sign-in is optional |

Use separate Clerk instances for development (`pk_test_*` / `sk_test_*`) and production (`pk_live_*` / `sk_live_*`).

The [MCP configuration](mcp.md#clerk-oauth-configuration) describes the OAuth settings for each instance and the checks for an authenticated client.

## Supabase

Provision a Postgres 17 project per environment and apply the SQL files in `supabase/migrations/` in order using the Supabase CLI (`npx supabase db push --db-url "$DB_URL"`). Never link a production projectref into tracked files.

The migrations create:

- all application tables in `public` with row-level security enabled and zero policies;
- revoked grants for `PUBLIC`, `anon`, and `authenticated` across tables, sequences and functions;
- a private `agreement-documents` Storage bucket capped at 18,000,000 bytes per object, and a private `agreement-proofs` bucket for larger server-generated PDFs.

For production deployments serving EU organizations, provision the Supabase project in an EU region beside the application host.

### Operator SQL for sending limits

Use a database operator connection for the intended environment. A limit change applies at the next relevant operation. Lowering a limit preserves the existing count and leaves already-sent agreements active.

```sql
-- Change the shared defaults.
update public.agreement_limit_defaults
   set daily_limit = 50, monthly_limit = 500,
       daily_recipient_limit = 250, daily_completed_copy_limit = 20,
       daily_upload_limit = 200, word_conversion_limit = 2,
       document_storage_limit_bytes = 5000000000,
       daily_messages_per_recipient_limit = 20, daily_external_message_limit = 1000
 where singleton;

-- Set limits for one workspace. Use NULL to inherit a limit.
-- Use the operator abuse queue functions to pause sending with a recorded reason.
insert into public.workspace_agreement_limits (workspace_id, daily_limit, monthly_limit, daily_recipient_limit, daily_completed_copy_limit)
select id, 100, 1000, 500, 20 from public.workspaces where clerk_org_id = 'org_REPLACE_ME'
on conflict (workspace_id) do update
  set daily_limit = excluded.daily_limit, monthly_limit = excluded.monthly_limit,
      daily_recipient_limit = excluded.daily_recipient_limit, daily_completed_copy_limit = excluded.daily_completed_copy_limit;

-- Restore the defaults for an unpaused workspace.
delete from public.workspace_agreement_limits
 where workspace_id = (select id from public.workspaces where clerk_org_id = 'org_REPLACE_ME')
   and pause_reason is null;
```

Defaults and overrides are read together in Postgres. Each column shown has a matching workspace override. A cleared override inherits its default. Zero is an explicit setting. Upload, external message, recipient and completed-copy budgets reset at midnight UTC. An external address counts once across sends and corrections that day. A zero recipient override also blocks corrections to external addresses already counted that day. Completed-copy requests are limited to one per agreement and address per rolling 24 hours. Agreement counts reset in the current `workspaces.timezone`, and the milestone emails remain fixed at 400 and 500 real sends.

PDF uploads, Word uploads and member document copies share 200 starts per workspace per UTC day. PDF tickets check capacity and the app counts a start when the PDF's bytes arrive, before checking it, so a refused PDF counts too. A Word upload counts when the signed Storage grant is issued. A PDF from a tab opened before a release counts then and again when it is checked, so it uses two starts. A direct Word upload counts when it starts. Each copy uses one start, including drafts from Library or templates, template creation, **Copy and edit** and preparation of a new PDF with sender values at Send. Finalizing an admitted Word upload uses its existing start. The first Word conversion on the upload's UTC day uses its start, and a repeated or next-day conversion uses a start from the current day. The database conversion ceiling defaults to two per workspace. The single web process prepares one file per workspace at a time, including Word conversion. The 5 GB storage allowance checks existing object sizes under the workspace prefix in `agreement-documents` and `agreement-proofs`, including originals, staged uploads, prepared files and generated proofs. Both new and existing objects count through Storage's size metadata. Objects without a numeric size contribute zero. An admitted operation can finish after the workspace reaches the threshold.

The outbox limits Postmark handoff attempts to 20 per external address and 1,000 across all external addresses per workspace per UTC day. A receipt deferred by either cap stays pending until midnight UTC.

## Deployment settings

### Railway web

Allow about 3 GB of memory for the web service. Up to three PDF checks can run beside the web process, each using up to 768 MB. The Railway plan covers this unless a lower memory limit is set on the service.

The hosted service uses Railway's own edge with the `inwitness.app` custom domain. Cloudflare provides DNS only and proxies no page requests. The reference IaC adds `cloudflared` only when evaluated with `INGRESS=cloudflare-tunnel`.

`.railway/railway.ts` defines `web`, `gotenberg`, and `drain-email` in `us-west2` (development) and `europe-west4-drams3a` (production). Keep Supabase in the same region as each deployment. Production `web` deploys from the `production` branch and development deploys `main`. Variables are managed separately per environment. The web service builds with Railpack using Node `26.13.1`, starts with `npm run start -- -H ::` using Next.js's `PORT` handling, and restarts on failure. [Railway infrastructure as code](https://docs.railway.com/infrastructure-as-code) · [Railpack Node versions](https://railpack.com/languages/node/)

`.railway/railway.ts` reads the GitHub source repository from `RAILWAY_SOURCE_REPO` (`<owner>/<repo>`) and refuses to evaluate when it is unset. Always set `RAILWAY_SOURCE_REPO`, name the environment, and review the generated plan before applying: `RAILWAY_SOURCE_REPO=<owner>/<repo> railway config plan --environment <env> --out <plan file>`, read it, then `railway config apply --environment <env> --plan <plan file>`.

Railway checks `GET /ready` at deployment. It returns an uncached 200 once the server accepts requests.

### Monitoring

`GET /health` is an uncached uptime endpoint returning 200 with `$.ok == true` when all five components pass, or 503 with their flags otherwise. Probes run in parallel with a shared two-second network deadline and return only booleans plus `oldestDueAgeSeconds`. The hosted service links to its public status page at [status.staygreen.io/inwitness](https://status.staygreen.io/inwitness).

| Component | A green flag means | When it goes red |
|---|---|---|
| `$.database.ok` | The server can read the workspace table through PostgREST. | Check Supabase availability, PostgREST status, and server credentials in private app logs. |
| `$.email.ok` | The oldest due pending email or expired delivery lease is at most 15 minutes overdue. This includes due completion receipts waiting on a required certificate and excludes mail held by a sending pause. | Check cron runs, email drain logs, certificate publication and Postmark delivery or throttling. Use `oldestDueAgeSeconds` to gauge backlog age. |
| `$.seal.ok` | The signing seal is configured and covers the next 30 days. | Check the server's seal configuration and rotate the certificate/key pair. |
| `$.storage.ok` | The server can read metadata for the agreement bucket and its visibility is private. | Check Supabase Storage availability, bucket visibility, and the server credential. |
| `$.conversion.ok` | The configured private Gotenberg service answers `HEAD /health` with 200. | Check the converter service and private routing, confirm LibreOffice readiness, and exercise an authenticated Word conversion. [Gotenberg 8 health check](https://gotenberg.dev/docs/8.x/system/head-health-check) |

Local PDF-only runs with no `GOTENBERG_URL` return `conversion.ok: false`.

### Seal identity

| Environment | Settings |
|---|---|
| Local development | Set `SEAL_CERTIFICATE` and `SEAL_PRIVATE_KEY` for a self-signed development seal, or omit them when running PDF tests that supply their own fixture identity. Optional `SEAL_TSA_URLS` takes an ordered comma-separated list. |
| Hosted development | Set a development certificate/key pair on `web`. `APP_BASE_URL` supplies the hostname in the signature's contact link. |
| Production | Generate a dedicated X.509 certificate and matching PKCS#8 RSA (2048+ bits) or EC P-256 private key and store each as base64-encoded PEM on production `web`. Set `SEAL_TSA_URLS` if choosing different timestamp authorities. |

Rotate the certificate and key pair together ahead of the 30-day renewal alert in `/health`, restart all web instances, and validate a newly completed PDF. Keep the superseded public certificate available for verifying existing seals.

### Timestamp authorities

| Order | Endpoint | Terms and limits |
|---|---|---|
| 1 | `http://timestamp.digicert.com` | DigiCert documents SHA-256 RFC 3161 use for document signing. [Document-signing change log](https://docs.digicert.com/en/whats-new/change-log/older-changes/change-log--2024.html) · [Code-signing FAQ](https://knowledge.digicert.com/general-information/code-signing-certificate-faqs) · [Certificate terms](https://www.digicert.com/legal-repository/certificate-terms-of-use) |
| 2 | `https://freetsa.org/tsr` | Public use allows one timestamp request per second per IP address. The client skips a fallback request within one second of its previous dispatch. Multi-instance deployments sharing egress should keep aggregate fallback rate within the limit or configure another TSA. [Usage policy](https://www.freetsa.org/freetsa.html) · [RFC 3161 endpoint](https://www.freetsa.org/index_en.php) |

Each attempt has a five-second HTTP deadline. Requests contain only the SHA-256 imprint of the signature value, a nonce, and the certificate request flag — no document bytes, references, signer names, emails, or IP evidence. For DigiCert the app verifies the chain to the pinned Trusted Root G4; for FreeTSA it verifies against the published CA fingerprint; other configured authorities use the server's trusted root store.

### Service environment variables

| Variable | Development `web` | Production `web` |
|---|---|---|
| `PORT` | `8080` | `8080` |
| `APP_BASE_URL` | `https://<your-dev-domain>` | `https://<your-prod-domain>` (for example `https://inwitness.app`) |
| `CLIENT_IP_SOURCE` | `railway-edge` | `railway-edge` for the hosted custom domain. Use `cloudflare-tunnel` for the optional tunnel deployment and `none` for other ingress. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk test instance (`pk_test_*` / `sk_test_*`) | Dedicated Clerk live instance (`pk_live_*` / `sk_live_*`) |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | `/sign-in` and `/sign-up` | `/sign-in` and `/sign-up` |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Development Supabase project (`https://<dev-project-ref>.supabase.co`) | Dedicated production Supabase project (`https://<prod-project-ref>.supabase.co`) |
| `DEV_SUPABASE_HOST` | Required for `/dev/mailbox`: `<dev-project-ref>.supabase.co` | Leave unset |
| `EMAIL_TRANSPORT` | `mailbox` (or `postmark` for explicit dev mail tests) | `postmark` |
| `POSTMARK_SERVER_TOKEN`, `POSTMARK_FROM_EMAIL` | Leave unset for mailbox use, or set for an explicit Postmark test | Production Postmark token and verified sender (for example `Inwitness <notifications@inwitness.app>`) |
| `ABUSE_REPORT_EMAIL` | Set a monitored address for Postmark unless you monitor `abuse@<APP_BASE_URL host>`. Required for Postmark when the URL has no email domain. | The hosted service sets `security@inwitness.app` explicitly. Self-hosters should use a monitored inbox. |
| `CRON_SECRET`, `REMINDERS_CRON_SECRET`, `POSTMARK_WEBHOOK_SECRET`, `SIGNING_LINK_SECRET` | Independent 32+ char URL-safe secrets | Independent 32+ char URL-safe production secrets |
| `SEAL_CERTIFICATE`, `SEAL_PRIVATE_KEY` | Development base64 PEM pair | Production base64 PEM pair |
| `GOTENBERG_URL` | `http://gotenberg.railway.internal:3000` | `http://gotenberg.railway.internal:3000` |
| `GOTENBERG_USERNAME`, `GOTENBERG_PASSWORD` | Match this environment's Gotenberg Basic auth credentials | Match a separate production Gotenberg credential pair |

Keep `RAILPACK_NODE_VERSION` unset so Railpack reads `package.json` and `.nvmrc`. Leave `DEV_PREVIEW_ORIGIN`, `DEV_SUPABASE_HOST`, `DEV_SUPABASE_REF`, `DEV_DB_URL`, `SUPABASE_CA_FILE`, `INWITNESS_DEV_DB_ENV`, `TEST_ADMIN_EMAIL`, `TEST_VERIFICATION_CODE`, and `SUPABASE_PUBLISHABLE_KEY` unset on production services.

Use `CLIENT_IP_SOURCE=none` unless the app is behind Railway's edge or the private Cloudflare Tunnel setup. When using `CLIENT_IP_SOURCE=railway-edge` with a custom domain, keep the DNS record DNS-only (not proxied), or Railway's edge will record the proxy's IP instead of the client's IP. When switching to Cloudflare Tunnel, move to `CLIENT_IP_SOURCE=cloudflare-tunnel` and remove any public Railway domain or custom domain from `web`.

### Railway cron

`.railway/railway.ts` defines a private `drain-email` service in each environment using `curlimages/curl:8.23.0`, schedule `*/5 * * * *` (UTC), and restart policy **Never**. Share `CRON_SECRET` and `REMINDERS_CRON_SECRET` between `web` and `drain-email` (for example `${{web.CRON_SECRET}}` and `${{web.REMINDERS_CRON_SECRET}}`). [Railway cron jobs](https://docs.railway.com/cron-jobs) · [Railway image start commands](https://docs.railway.com/deployments/start-command) · [Pinned curl image](https://hub.docker.com/r/curlimages/curl/tags)

```sh
/bin/sh -ec 'post_internal() {
  case "$1" in
    *[!A-Za-z0-9_-]*) printf "Invalid cron bearer format\n" >&2; return 1 ;;
  esac
  code=$(printf "header = \"Authorization: Bearer %s\"\n" "$1" |
    curl --config - --silent --show-error --noproxy "*" --connect-timeout 5 --max-time 30 \
      --request POST --output /dev/null --write-out "%{http_code}" "http://web.railway.internal:8080$2")
  case "$code" in
    2[0-9][0-9]) printf "Internal POST completed (%s)\n" "$code" ;;
    *) printf "Internal POST failed (%s)\n" "$code" >&2; return 1 ;;
  esac
}
if [ -n "${REMINDERS_CRON_SECRET:-}" ]; then
  post_internal "$REMINDERS_CRON_SECRET" /api/internal/agreement-schedule || schedule_status=$?
else
  printf "REMINDERS_CRON_SECRET required\n" >&2
  schedule_status=1
fi
post_internal "${CRON_SECRET:?CRON_SECRET required}" /api/internal/drain-email
exit "${schedule_status:-0}"'
```

The schedule runs first so any expiry or reminder receipts are delivered in the same cron pass. A failed schedule still lets the mail drain run and exits non-zero.

### Postmark bounce webhook

Set `POSTMARK_WEBHOOK_SECRET` and `SIGNING_LINK_SECRET` on `web`. Keep `SIGNING_LINK_SECRET` stable per environment. Add a webhook to Postmark's **outbound** transactional stream with these settings. [Postmark webhook settings](https://postmarkapp.com/developer/api/webhooks-api) · [Bounce webhook](https://postmarkapp.com/developer/webhooks/bounce-webhook) · [Spam complaint webhook](https://postmarkapp.com/developer/webhooks/spam-complaint-webhook)

| Setting | Value |
|---|---|
| URL | `https://<your-domain>/api/webhooks/postmark` |
| Custom HTTP header | `X-Postmark-Webhook-Secret` with your exact `POSTMARK_WEBHOOK_SECRET` value |
| Events | **Bounce** and **Spam Complaint** |
| Include message content | Off for both events |

A test event with an unknown message ID returns an empty 200.

### Private Gotenberg

Use `gotenberg/gotenberg:8.38.0` on the private network with no public domain or TCP proxy. Set `GOTENBERG_API_BASIC_AUTH_USERNAME` and `GOTENBERG_API_BASIC_AUTH_PASSWORD` on `gotenberg` and match them on `web` (`GOTENBERG_USERNAME` and `GOTENBERG_PASSWORD`). `.railway/railway.ts` configures this Start Command (empty bind produces `:3000` on private IPv6): [Gotenberg 8 configuration](https://gotenberg.dev/docs/8.x/configuration) · [8.38.0 image entrypoint](https://github.com/gotenberg/gotenberg/blob/v8.38.0/build/Dockerfile) · [API bind implementation](https://github.com/gotenberg/gotenberg/blob/v8.38.0/pkg/modules/api/api.go)

```text
/usr/bin/tini -- gotenberg --api-bind-ip= --api-port=3000 --api-enable-basic-auth --api-timeout=35s --api-body-limit=19MB --api-disable-download-from --webhook-disable --prometheus-disable-collect --chromium-disable-javascript=true --chromium-deny-private-ips --chromium-deny-public-ips --chromium-max-concurrency=2 --chromium-max-queue-size=8 --chromium-restart-after=100 --pdfengines-disable-routes --libreoffice-max-queue-size=4 --libreoffice-start-timeout=20s --libreoffice-restart-after=10 --libreoffice-deny-list=.* --libreoffice-deny-private-ips --libreoffice-deny-public-ips
```

Disabling Prometheus collection omits its HTTP route. The LibreOffice deny list rejects outbound HTTP(S) resource links handled by Gotenberg. The 19 MB body limit accommodates multipart overhead around the app's 18,000,000-byte upload cap. [Prometheus implementation](https://github.com/gotenberg/gotenberg/blob/v8.38.0/pkg/modules/prometheus/prometheus.go#L169-L184) · [Outbound URL filtering](https://gotenberg.dev/docs/8.x/outbound-url-filtering)

The private Chromium HTML conversion route receives the generated agreement HTML, stylesheet and fonts together. `--chromium-disable-javascript=true` turns off page scripts. `--chromium-deny-private-ips` and `--chromium-deny-public-ips` block outbound requests to private and public addresses. Keep Gotenberg 8.38's default Chromium deny list (`^file:(?!///tmp/).*`), which restricts local file URLs to `file:///tmp/`, and leave the allow list unset. `--chromium-max-concurrency=2` limits active Chromium conversions and `--chromium-max-queue-size=8` caps waiting jobs. `--chromium-restart-after=100` recycles Chromium after 100 conversions. The app allows 20 seconds for each request and caps PDF responses at 18 MB. [Gotenberg 8 configuration](https://gotenberg.dev/docs/8.x/configuration)

You can verify conversion and Polish glyph rendering using [railway-umowa.docx](../tests/fixtures/railway-umowa.docx).

### Optional Cloudflare Tunnel deployment

Set `INGRESS=cloudflare-tunnel` in the environment evaluating `.railway/railway.ts` to add a connector in the same region as `web`. The connector restarts automatically and receives its own `TUNNEL_TOKEN`. The IaC omits the service when `INGRESS` is unset, including for `production`.

Cutover order:

1. Create the Cloudflare Tunnel and publish the proxied app hostname (`<tunnel-uuid>.cfargotunnel.com`) to `http://web.railway.internal:8080`, setting the origin HTTP Host Header to the app hostname, keeping visitor IP headers enabled, and keeping Pseudo IPv4 set to Off. [Cloudflare Tunnel run parameters](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/) · [Origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/) · [Cloudflare request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/) · [Cloudflare Tunnel routing](https://developers.cloudflare.com/tunnel/concepts/routing/)
2. Create a Cloudflare **Request Header Transform Rule** matching your app hostname (for example `http.host eq "sign.example.com"`) that removes `x-railway-edge` and `x-railway-request-id` so the app never discards `CF-Connecting-IP` if a caller forges Railway edge headers. [Cloudflare Request Header Transform Rules](https://developers.cloudflare.com/rules/transform/request-header-modification/)
3. Set `TUNNEL_TOKEN` and deploy `cloudflared`; confirm the connector is healthy.
4. Point the DNS record to the proxied tunnel CNAME, set `CLIENT_IP_SOURCE=cloudflare-tunnel`, and redeploy `web`.
5. Verify `/ready`, `/health`, and real client IP recording on a disposable signing event, then remove any public Railway domain or custom domain from `web`.

## Email and conversion

| Setting | Behavior | Reference |
|---|---|---|
| Development mailbox | Set `DEV_SUPABASE_HOST` to your development Supabase hostname (matching `SUPABASE_URL`) and set `EMAIL_TRANSPORT=mailbox` (or leave unset on localhost/quick tunnel with no Postmark token) alongside Clerk test keys. Suppresses Postmark and delivers to `/dev/mailbox`. | [Mailbox gate](../src/lib/development-preview.ts), [transport](../src/lib/email/signing-outbox.ts) |
| Postmark transport | Requires `POSTMARK_SERVER_TOKEN`, `POSTMARK_FROM_EMAIL`, an HTTPS `APP_BASE_URL`, an unset `DEV_PREVIEW_ORIGIN`, and all four delivery secrets (`SIGNING_LINK_SECRET`, `REMINDERS_CRON_SECRET`, `POSTMARK_WEBHOOK_SECRET`, `CRON_SECRET`). Test-key Postmark sends require explicit `EMAIL_TRANSPORT=postmark` and prefix subjects with `[Dev] `. | [Adapter](../src/lib/email/postmark.ts), [Email API](https://postmarkapp.com/developer/api/email-api) |
| Postmark sender & stream | Uses the default transactional stream `outbound` and a verified sender domain with DKIM, SPF alignment, Return-Path and DMARC. | [Sending with the Email API](https://postmarkapp.com/developer/user-guide/send-email-with-api) |
| Word converter | Authenticated LibreOffice conversion over private HTTP, capped at 18 MB with a 45-second timeout. When unset, Word uploads return a plain message asking for a PDF. | [Upload implementation](../src/lib/data/real/documents.ts) |

For a local quick-tunnel phone test, run `cloudflared tunnel --url http://localhost:3000`, set `DEV_SUPABASE_HOST` to your development Supabase project hostname (matching `SUPABASE_URL`), leave `EMAIL_TRANSPORT` unset with no Postmark token, and set both `DEV_PREVIEW_ORIGIN` and `APP_BASE_URL` to the assigned `https://<host>.trycloudflare.com` origin.

### Upgrading from an earlier checkout

Existing operators updating from a checkout before target pins became fail-closed must set these variables before the next build, deploy, or test run:

- **`DEV_SUPABASE_HOST`** (`<dev-project-ref>.supabase.co`): required on Railway `development/web` before the next build (because `EMAIL_TRANSPORT=mailbox` checks it at build and startup) and in local `.env` (for `/dev/mailbox`, quick-tunnel previews, Playwright, `scripts/flow-b3-look.mjs`, and `tests/integration/health.integration.test.ts`).
- **`DEV_SUPABASE_REF`** (`<dev-project-ref>`): set it in the command environment for integration tests. The `test:integration:dev` wrapper can also load it from the file supplied through `INWITNESS_DEV_DB_ENV`.
- **`PROD_SUPABASE_HOST`** (`<prod-project-ref>.supabase.co`): required when running `scripts/flow-prod-smoke.mjs`.
- **`E2E_DEV_ORIGIN`**: required for `npm run test:e2e` on a shared development database where the hosted development worker may drain completion receipts first.
- **`RAILWAY_SOURCE_REPO`** (`<owner>/<repo>`): required when evaluating `.railway/railway.ts` with `railway config plan` or `railway config apply`.

## Operator abuse queue

Use an operator database connection to the intended environment. The queue puts open reports first and shows the review timestamp on reviewed reports. Pause or restore sending for a live workspace. Report reasons are fixed categories. Never copy document contents, participant identities or tokens into the pause reason.

```sql
-- List reports with open reports first, oldest first within each review state.
select r.id, r.created_at, r.reviewed_at, r.workspace_id, r.agreement_id, r.reason,
       coalesce(w.clerk_org_id, t.clerk_org_id) as clerk_org_id, r.title, r.sender_id, r.sent_at,
       t.agreement_id is not null as agreement_deleted, t.deleted_at, t.closed_at,
       encode(t.creator_hash, 'hex') as creator_hash, l.pause_reason
from public.abuse_reports r
left join public.workspaces w on w.id = r.workspace_id
left join public.abuse_report_tombstones t on t.workspace_id = r.workspace_id and t.agreement_id = r.agreement_id
left join public.workspace_agreement_limits l on l.workspace_id = r.workspace_id
order by (r.reviewed_at is not null), r.created_at, r.id;

-- Pause by workspace ID from the queue. This saves the previous daily override.
select public.pause_workspace_sending('<workspace-uuid>', 'Verified abusive signing mail');

-- Mark the report reviewed and restore the previous limit when appropriate.
update public.abuse_reports set reviewed_at = now() where id = '<report-uuid>' and reviewed_at is null;
select public.unpause_workspace_sending('<workspace-uuid>');
```

A pause writes a zero daily override and reason under the workspace Send lock. Re-pausing changes the reason and keeps the original override saved. Restore returns to that override, or inherits the shared default when it was null. Agreements already sent remain available to their eligible signers. A pause blocks reminders, schedule extensions, invitation deliveries and retries, void notices, completion mail to copy recipients, new completed-copy requests and workspace closure. Signers' completion delivery continues. Report links and queued operator alerts survive agreement erasure and remain active for 90 days after workspace closure. At closure the agreement title, sender and send time are cleared from the report and its review timestamp stays. The subject keeps the Clerk organization ID and a hash of the recorded creator's Clerk user ID when available. Operators can review the retained reports with that organization ID after the workspace row is gone. Operator notifications go through the outbox to `ABUSE_REPORT_EMAIL` (defaulting to `abuse@<APP_BASE_URL host>`).

## Production data and operations

The privacy policy, including its Sub-processors section, and the DPA follow the processing inventory. Clerk holds account profiles, verified email addresses, membership roles and logos. Workspace and member rows keep Clerk IDs, the time zone, optional business details and signature preferences. The production database and private storage run in AWS eu-west-1 (Ireland). The database holds agreement and template content, default people, recipients, field values, drafts and evidence, link verification hashes, delivery receipts and abuse categories. Agreement evidence includes the signing names and email addresses recorded at member Finish. Private Storage holds original and prepared documents, signed PDFs and certificates. Word uploads reach the private Railway Gotenberg service. The browser's CSP covers Clerk, including its authentication and image endpoints, and the Supabase origin for signed file URLs. The server delivers through Postmark and sends digests of the seal signature to DigiCert or FreeTSA. Optional Google sign-in is configured through Clerk. A member's connected AI client receives the reply fields listed on the privacy page under Agent connections, including names and email addresses that member can already see.

The database also holds `signup_source_counts`, containing only the Warsaw calendar day, a short source label and the aggregate number of first workspaces created that day. Workspace provisioning increments the total for a creator's first recorded workspace, usually at sign-up; a member who joined by invitation and later creates their first own workspace is counted then. There is no account or workspace identifier in this table and no per-visit record. The source travels through URLs during sign-up, with no tracking cookie or browser storage. See [Sign-up totals](signup-totals.md) for the read-only query and attribution scope.

The passive public browser checks read cookies, localStorage, sessionStorage and IndexedDB. Clerk development handshakes may set essential cookies. The Clerk sign-in and sign-up widget also stores its own configuration and bot-protection state. During sign-up, Clerk may run Cloudflare Turnstile to distinguish people from bots using IP addresses and browser signals. Cloudflare sets no cookies for inwitness.app. The app theme cookie saves a choice that differs from the device palette for one year. Choosing the device palette clears it. There is no browser analytics or advertising tag.

The owner confirmed Railway's signed DPA and the application of its standard contractual clauses on 8 Dec 2026. Email workspace admins at least 30 days before a material terms or privacy change takes effect or a new or replacement sub-processor we appoint starts processing. Pass on a provider's notice about additions or replacements to its own sub-processors as soon as it arrives. Accept objections to sub-processor changes during the notice period. If an objection remains unresolved, a workspace admin can use the existing export and closure flow before the change takes effect.

- Provision production on **Supabase Pro in the EU** with daily backups and no longer-retention option unless the policy is updated. Supabase documents access to the last seven daily backups on Pro. Deleted database rows remain in those backups until they age out. Database backups include Storage metadata and exclude object bytes. Confirm the production plan and any separate backup policy before opening the site. [Supabase database backups](https://supabase.com/docs/guides/platform/backups)
- The private agreement scheduler uses the Storage API to remove up to 1,000 stale upload objects older than 24 hours per run. These include leftover files from soft-deleted library documents when no live library document or template references that version. It also deletes expired MCP renders by removing their staged PDFs and then their database records. It prunes expired report records and alerts and processes deletion jobs. It first clears removed object paths and removes the Clerk organization after successful workspace file cleanup. It sweeps again after the two-hour lifetime of already-issued signed upload URLs, plus five minutes. Check for overdue rows with `select id, next_at from public.erasure_jobs where next_at < now() - interval '15 minutes' order by next_at`. [Supabase signed upload expiry](https://supabase.com/docs/guides/storage/uploads/faq)
- Verify the remaining provider DPAs and cross-border transfer terms for Clerk, Postmark and Cloudflare. Identity, mail and hosting logs can involve processing outside the EU. Check Postmark activity retention and the separate suppression list. Verify the default timestamp authorities before replacing them. [Clerk DPA](https://clerk.com/legal/dpa) · [Postmark data protection](https://postmarkapp.com/eu-privacy)
- Set up the contact and abuse mailboxes. For the hosted service, set `ABUSE_REPORT_EMAIL=security@inwitness.app`. In Clerk, set Privacy and Terms URLs to `https://inwitness.app/privacy` and `https://inwitness.app/terms`, enable **Require express consent to legal documents**, and verify the consent checkbox on a phone. Keep account self-deletion and Clerk's built-in admin organization deletion disabled under D13.
- Test the sign-up cap in Clerk. When using an edge proxy, verify its edge limits against normal and excess sign-up attempts and update the privacy policy to reflect the new processing.
- Verify SPF, DKIM and DMARC for the sender domain and run the inbox seed test in the production sender account. Confirm inbox placement and that signing and reporting links work from the seed messages. Validate abuse notification delivery in a disposable organization.
- **Production smoke check:** `node scripts/flow-prod-smoke.mjs <out-dir>`. The script requires `https://inwitness.app` and a matching `PROD_SUPABASE_HOST` before provisioning or making any requests, uses the credentials and target variables listed in [TESTS.md](../TESTS.md), creates a disposable Clerk user and organization, sends to Postmark's blackhole discard domain, signs, downloads, verifies signer IP evidence, and deletes only the resources it created.
- Set `APP_BASE_URL` to exactly `https://inwitness.app` (no path, query or trailing text). On production, verify the crawl rules and sitemap entries documented in [Public metadata](seo.md#crawling-and-indexing). The landing page should have no `noindex` meta or `X-Robots-Tag` and its canonical should be `https://inwitness.app/`. Submit the sitemap in Google Search Console and Bing Webmaster Tools.

### Signing release rollback floor

Once the release with drawn signatures and the eight typed styles is live, roll forward to recover from an incident. Keep every replacement build at or above that release: older builds can mis-stamp the newer typed styles and cannot stamp drawn signatures already saved to an agreement.
