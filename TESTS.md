# Test coverage

## Commands

| Check | Command | Requirements |
|---|---|---|
| Lint | `npm run lint` | Local Node 26.13.1 |
| Typecheck | `npm run build`, then `npm run typecheck` | Local Node 26.13.1. The build generates the Next.js types used by `tsc --noEmit`. |
| Unit & component suite | `npm test` | Local Node 26.13.1 (no network or live services required) |
| Production build | `npm run build` | Local Node 26.13.1 |
| Integration suite | `npm run test:integration` (or `npm run test:integration:dev` using an operator env file) | Development Supabase project with explicit pins (`DEV_SUPABASE_REF`, `DEV_SUPABASE_HOST`, `DEV_DB_URL`, `SUPABASE_CA_FILE`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`) |
| Authenticated browser suite | `npm run test:e2e` | Local `next build`, Clerk test instance (`pk_test_*`, `sk_test_*`, `TEST_VERIFICATION_CODE`), development Supabase project with `DEV_SUPABASE_HOST` matching `SUPABASE_URL`, `APP_BASE_URL=http://localhost:3000`, unset Postmark token. Set `E2E_DEV_ORIGIN` when sharing a development database with a hosted dev worker. |

Set `SEAL_LIVE_TSA=1` to opt into the live public timestamp authority test in `tests/pdf-seal.test.ts`; otherwise PDF sealing tests generate a local self-signed CA and local loopback TSA responder. Local runs that use `/dev/mailbox`, `npm run test:e2e`, `scripts/flow-b3-look.mjs`, or `tests/integration/health.integration.test.ts` must set `DEV_SUPABASE_HOST` to the development Supabase project hostname matching `SUPABASE_URL`.

### Upgrading from an earlier checkout

Operators upgrading existing local or CI environments must now set:

- `DEV_SUPABASE_HOST` on Railway `development/web` and in local `.env` (required for `/dev/mailbox`, quick-tunnel previews, Playwright, `scripts/flow-b3-look.mjs`, and health integration tests);
- `DEV_SUPABASE_REF` for integration runs (`scripts/test-integration.mjs` and `tests/integration/db-client.ts`);
- `PROD_SUPABASE_HOST` for production smoke (`scripts/flow-prod-smoke.mjs`);
- `E2E_DEV_ORIGIN` for browser runs (`npm run test:e2e`) sharing a database with a hosted development worker;
- `RAILWAY_SOURCE_REPO` when running Railway IaC against `.railway/railway.ts`.
- `ABUSE_REPORT_EMAIL` in hosted production to preserve its existing report inbox. Self-hosters using Postmark need an explicit address if the app origin has no email domain.
- `CRON_SECRET` when Postmark is enabled, including build and boot checks.
- `SUPABASE_CA_FILE` for direct database integration tests. Set `INWITNESS_DEV_DB_ENV` if the integration wrapper should load connection variables from a file.

## Unit and component coverage (`tests/*.test.ts`, `tests/*.test.tsx`)

| Area | Test files | What is pinned |
|---|---|---|
| Environment & preview safety | `env.test.ts`, `development-preview.test.ts`, `target-pins.test.ts`, `railway.test.ts`, `request-logging.test.ts` | Build/boot env validation, no secrets in `NEXT_PUBLIC_*`, fail-closed `DEV_SUPABASE_HOST` / `DEV_SUPABASE_REF` / `PROD_SUPABASE_HOST` target pins, `RAILWAY_ENVIRONMENT_NAME=production` runtime mailbox guard, `ABUSE_REPORT_EMAIL`, `DEV_PREVIEW_ORIGIN` / `EMAIL_TRANSPORT` gating, IP sources including `none`, Railway IaC definitions, redacted bearer path logging, production HSTS |
| Auth, permissions & boundaries | `auth-permissions.test.ts`, `front-door-guards.test.ts`, `signing-security-boundaries.test.ts`, `signing-member-visibility.test.ts`, `signing-takeover.test.ts`, `security-*.test.ts` | Capability mapping (`org:admin` / `org:member`), identical 404 for foreign and missing resources, zero Supabase imports in browser bundles, public page session isolation, CSP nonce handling, colleague turn/expiry read boundaries, same-origin export and action checks |
| Sign-up source totals | `signup-source.test.tsx`, `performance-session.test.ts`, `mcp.test.tsx`, `a3-signer-and-emails.test.tsx`, `a1-screens.test.tsx` | Source label validation, incoming campaign and referring-host precedence, home and pricing CTAs, Clerk continuation URL, workspace provisioning source, signer offer and privacy disclosure |
| Domain rules & workflows | `domain-rules.test.ts`, `b2-server.test.ts`, `b3-signing.test.ts`, `signing-order.test.ts`, `agreement-closure.test.ts`, `agreement-schedule.test.ts`, `signer-correction.test.ts`, `completed-copy.test.ts`, `library.test.ts`, `templates.test.ts`, `workspace-identity.test.ts`, `abuse-links.test.ts` | Required signature enforcement, copy-recipient deduplication, revision locking, sequential turn release, decline/void/expiry closure, reminder cooldowns, signer correction caps and abuse pause checks, library folders/copies, template role/value validation, HMAC report tokens |
| PDF rendering, stamping & sealing | `pdf-geometry.test.ts`, `pdf-delivery.test.ts`, `pdf-page-canvas.test.tsx`, `pdf-proof-marks.test.ts`, `pdf-seal.test.ts`, `completion-certificate.test.ts`, `stamp-ink.test.ts`, `practice-pdf.test.ts`, `signature-adoption.test.ts`, `typed-signature-preview.test.ts` | PDF-point coordinate round-trips, PDF freezing (stripping scripts/AcroForm/annotations, normalizing rotation/CropBox), 19 MB streaming vs Storage redirect, canvas pixel ceiling, vector drawn signature XObjects, 8 handwriting fonts + Polish glyph ink coverage, proof bands clear of signature and initials ink with rotation and offset crop boxes, PAdES B-T CMS sealing + RFC 3161 verification, A4 completion certificate layout |
| Upload preparation | `document-upload.test.ts`, `a1-screens.test.tsx` | Shared three-slot limit and wait deadline, bounded streaming buffers, byte-identical frozen PDFs and SHA-256, staged Word retention during temporary converter failures, same-ticket browser retries, expired-render cleanup in 50-row chunks with retry after failures |
| Email, delivery & machine routes | `publish-delivery.test.ts`, `publish-routes.test.ts`, `signing-smoke.test.ts` | Postmark adapter, `[Dev] ` subject prefixing on test keys, unanswered-receipt reconciliation by metadata, 10 MB encoded attachment cutoff, certificate recovery within the drain budget, `/ready`, `/health` (5 components + 2 s deadline + coalescing), `/api/internal/drain-email`, `/api/internal/agreement-schedule`, `/api/webhooks/postmark` |
| Agreement list and detail | `a1-screens.test.tsx`, `a2-sender-flow.test.tsx`, `list-filters.test.ts` | Search filters the loaded view without writing the URL or requesting rows or counts. A view change still fetches both. Both layouts keep the named title link and a separate Sign link where eligible. Structured filter parsing covers current IDs, stale IDs, valid dates, fixed tokens and clearing. Just-sent detail refreshes until invitation handover or the six-second limit. |
| Action menus and dialogs | `list-menu-primitives.test.tsx`, `a1-screens.test.tsx` | Native auto popover wiring, first enabled item and trigger focus return on dismissal. The intended dialog control has the autofocus attribute before `showModal()`. Draft deletion requires confirmation. Keep editing and Escape restore focus. |
| Library and public guidance | `a1-screens.test.tsx`, `guides.test.tsx` | Library uploads under each URL filter, signer help, shared pricing copy, FAQ answers matching JSON-LD, and the public signing page’s title, schema and registered PDF guide link. |
| Public header, theme and sitemap | `public-header.test.tsx`, `theme.test.ts`, `public-metadata.test.ts` | The request's Clerk activity cookie selects both server-rendered account link sets. The theme switch stores a device override and clears it when switching back to the device palette. The home sitemap date is at least as recent as the VideoObject upload date. |
| Sender review and correction | `a2-sender-flow.test.tsx`, `signer-correction.test.ts` | Delivery copy follows the recipient roster and signing order. Template headers show the steps used. Send disables for the confirmed daily limit and workspace pause. A retryable failure leaves Send enabled. A frozen-field correction points to Void and marks the affected input. Unsigned member rows name the signing route, and empty Activity has no timeline. |
| UI kit, i18n, brand & legal | `kit.test.ts`, `i18n.test.ts`, `a1-screens.test.tsx`, `a2-sender-flow.test.tsx`, `a3-signer-and-emails.test.tsx`, `signature-dialog.test.tsx`, `brand-kit.test.tsx`, `launch-brand.test.tsx`, `legal-providers.test.ts`, `public-metadata.test.ts`, `performance-session.test.ts` | Token scoping, light/dark WCAG contrast floors, zero raw colour literals in `kit.css`, complete i18n key coverage, date formatting (`"2 Dec 2026"`), brand assets, sub-processor disclosures against outbound hosts in `src/`, SEO canonical/robots/sitemap rules, and the home page film markup and VideoObject |
| Member help | `guides.test.tsx`, `public-metadata.test.ts`, `mcp.test.tsx`, `launch-brand.test.tsx`, `kit.test.ts` | The guides appear in order with “How to” titles, summaries, uniform thumbnails, numbered steps, metadata and production sitemap entries. Each illustration has alt text and desktop and phone crops with four correctly sized WebPs per crop. The theme switch selects the matching source and full-size link. Bold controls resolve to their rendering components and limit text follows mocked enforcement values. The landing FAQ points to the connector guide, whose actions and restrictions match the MCP tools. Support contacts match the security policy. Each footer links to its expected destinations and uses 44 px rows only for a coarse pointer. |
| MCP and ingress | `mcp.test.tsx`, `proxy-matcher.test.ts`, `railway.test.ts` | Signed fixture JWTs, live permission seam, discovery and HTTP/JSON-RPC/tool refusals, body and argument bounds, capped render diagnostics, render pause and upload checks before Chromium, opaque render budget keys, invitation link refusals, send window preflight and receipt replay after render expiry, tool contracts and FAQ, log retention and tunnel opt-in |
| Agreement Markdown | `agreement-markdown.test.ts` | Frontmatter size and nesting, title link refusal, placeholder and page break limits, expanded text and line break bounds, literal value substitution, print markup and field validation |

## Database integration coverage (`tests/integration/*.integration.test.ts`)

| Suite | What is verified against Postgres 17 + Storage |
|---|---|
| `catalog.integration.test.ts` | Deny-all RLS and browser grants, browser publishable key fails with SQLSTATE `42501`, 25 MB cap on the private document bucket, private proof bucket, security invoker views, and pinned security definer signatures |
| `workspaces.integration.test.ts` | Workspace and member provisioning, concurrent creator cap that survives workspace closure, cross-tenant 404 isolation, Warsaw daily sign-up totals under retries and concurrent workspace creation, separate source rows and invalid source handling |
| `b2.integration.test.ts` | Revisioned draft saves, stale/foreign refusals, atomic `send_agreement` + trigger outbox receipts, lease claiming (`SKIP LOCKED`), retry backoff, and payload scrubbing |
| `b3.integration.test.ts` | Concurrent signer finishes, canonical PDF reuse on retry, intermediate progress mail, ordered turn release, reminders, deadlines, bounce webhooks, signer correction, completion certificate issuance, and a due reminder remaining deliverable while another workspace waits for its certificate |
| `boundaries.integration.test.ts` | Cross-tenant and unauthorized denials across member pages, API routes, server actions, upload finalize limits (18 MB / 500 pages), oversized PDF redirects, and SQL RPC scope checks |
| `library.integration.test.ts` | Nested folders, cycle rejection, non-empty delete refusal, independent library copies, version replacement, and agreement filing |
| `templates.integration.test.ts` | Template creation/revision locking, role defaults, sender-filled values, Use snapshots, folder destination protection, usage increments, post-response invitation scheduling for browser and MCP sends, and MCP receipts, replay, conflicts and refusal before draft creation |
| `team.integration.test.ts` | Admin **Everyone** visibility, member removal provenance preservation, and atomic `take_over_agreement` |
| `workspace-usage.integration.test.ts` | Shared daily/monthly sending allowances, UTC distinct recipient budget, local timezone resets, milestone notices (400/500), practice sample daily cap, and company details |
| `launch-erasure.integration.test.ts` | Agreement and workspace erasure, final export, report-link and alert survival, operator review, sending pause across outbound paths, and the workspace-wide completed-copy budget |
| `health.integration.test.ts` | Real Storage private-bucket probe and loopback Gotenberg `HEAD /health` probe (ready and hung timeout) |

## Authenticated end-to-end journeys (`tests/e2e/`)

Playwright runs across two profiles (`390-light` phone and `1280-dark` desktop) against a local production build started by `tests/e2e/seal-server.mjs` with a disposable local seal CA and loopback TSA:

- **`first-send.spec.ts`:**
  - `j-first-send` and `j-phone` (sign-up with source preserved after email verification, PDF upload, field placement, send, wait for the delivered mailbox invitation, consent, field editing, draft restoration, drawn/typed adoption, finish, byte-identical downloads, closed-link notice, cross-workspace 404s)
  - `j-self` (self-only **Sign now** without invitations)
  - `j-send-order` (sequential signing order, colleague **Needs my signature** turn gating, early turn notice)
  - Decline and Void dialogs receive focus from their menus and return focus on dismissal. The signing menu closes on Escape and outside tap. Reason validation and **Copy and edit** still work.
  - Reminders, signing deadlines, bounce notices, signer correction, and expiry
  - Shared Library folders, nested folder moves, sending copies, and Drafts. Row hit targets and independent controls are tested at both widths. Library and agreement filters survive reload and browser Back. Uploading under Agreements reveals the document under All. Dismissing draft deletion preserves the edited title and restores focus. Confirming removes the draft across reload. The agreement journey also checks a pasted link and clearing.
  - Shared Templates, sender-filled text, file swaps, editing, and Mine/All across reload, Back and clearing
  - Team invitations, **Everyone** view, **Take over as sender**, row links with middle and Ctrl/Cmd clicks, and New agreement menu choices and dismissal
  - First-run checklist, practice sample signing, organization branding, and sending allowance refusal
  - Agreement erasure, email abuse reporting, sending pause, final ZIP export, and organization closure
  - Legacy oversized PDF rendering via Storage redirect
- **`public-launch.spec.ts`** covers passive public pages and footer groups, public header and phone menu destinations at 390 and 1280 px, 320 px fit, mouse and keyboard dismissal, focus and scroll, cookie-selected account actions in the response HTML and after scripts run, and the shared landing and pricing allowance. It checks the theme switch's accessible name with scripts disabled across both device palettes and all three cookie states. It also covers theme persistence and returning to the device palette. For the home page film it pins the VideoObject, requests before playback, keyboard play, caption loading, player dimensions and the static byte-range response. It also checks campaign and referrer attribution into Clerk, zero non-essential browser storage, the logo context menu and ZIP, manifest, icons, health, and guide metadata and reflow. **`public-header.test.tsx`** pins destination order, active links, fragment-free header and footer links, and the signed-in actions.
- **`signing-demo.spec.ts`** covers anonymous `/try`, including consent, typing or drawing a signature, and the sample PDF and certificate. It checks the active outline against the printed PDF labels, phone keyboard and sheet geometry, focus on open and close, and the desktop inline editor. Opening the privacy policy in a new tab preserves the checked consent. A Chromium case removes `getOrInsert` and `getOrInsertComputed` from Map and WeakMap, `Promise.withResolvers` and `ArrayBuffer.prototype.transferToFixedLength` in the page and worker. It checks for printed ink before consent and then fills a field. `first-send.spec.ts` delays the invitation PDF and checks that consent waits for the preview. `pdf-geometry.test.ts` checks the viewer build, worker URL, upstream worker bytes and font buffer copying with and without `structuredClone`.
- **Clerk control edges in `public-launch.spec.ts`** measure the rendered input, verification code and both social button layouts against the 3:1 floor in light and dark.
- **`publish.spec.ts`:** `/ready`, `/health`, and anonymous `/api/internal/drain-email` refusal (404).

Visual captures default to `test-results/captures/` (gitignored) and can be redirected with `E2E_CAPTURE_DIR`. Shared-database browser runs (where a deployed development worker may drain completion receipts before localhost) require `E2E_DEV_ORIGIN` to be set to that development origin so Playwright accepts its completion-grant origin before exercising the grant locally.

The separate hosted smoke script reads `APP_BASE_URL`, the production Clerk, Supabase and Postmark credentials, and `PROD_SUPABASE_HOST` from its command environment. It creates and cleans up disposable fixtures and is outside the local gate.

The database-free `tests/e2e-local/signing-reach.spec.ts` renders the real sender and signing components against local fixtures at 390 and 1280 px in both themes. On a phone it follows the sheet across two PDF pages and into signature adoption. Run it with `npx playwright test -c playwright.mcp-preview.config.ts signing-reach.spec.ts`. Set `SIGNING_REACH_SHOTS` to save the screenshots to a specific directory. The schedule unit tests and `b3.integration.test.ts` use the same reminder cases for the UI projection and database scheduler.
