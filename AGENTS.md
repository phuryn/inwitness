<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

# 1. Engineering conventions

- **Verification gate:** `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` must all pass before merging changes.
- **Design system:** screens compose `design/kit.css` from `design/tokens.css`; `design/README.md` documents the kit and contrast floors. The static artboards in `design/artboards/` are read-only design references. Any new raw colour, spacing or size value belongs in `design/tokens.css`, and any new reusable primitive belongs in `design/kit.css` (documented in `design/README.md`). Both light and dark themes must work.
- **Copy and formatting:** all UI and email strings live in `src/i18n/en.ts`; dates format as `"2 Dec 2026"`.
- **Product references:** start with `docs/product/brief.md`, `docs/flows.md` and `docs/product/decisions.md`. The approved artboards are read-only.
- **Planning a phase:** read `docs/product/brief.md` and `docs/product/decisions.md` first. Check each "would change" line in the brief and each reopening trigger in the decision log against real use, reading production lines with `scripts/product-totals.mjs` (read-only, operator-run, counts only; see its header for the access it needs) and recording each reading with its date. Lines and triggers it doesn't cover name their own source or who is asked. Re-read any "How we compete" row the phase rests on. A line that fires leads to a product decision recorded in the decision log (D41 says who makes them), never a silent change.
- **Closing a phase:** besides the docs the phase made false, correct the brief's use cases and any "How we compete" row it touched. A shipped feature's row says "shipped <date>, score assumed until customers use it".
- **New or rewritten landing, pricing, onboarding or teaching screens or copy:** run the newcomer check (the `newcomer-check` skill in the product-engineering `product` pack: blind readers, an answer key and separate scoring) with the brief's personas before the owner sees it, and add its findings to `docs/product/newcomer-findings.md`.
- **Help guides:** Update a journey's guide in the same change as the journey. See `src/lib/guides.ts` and `tests/guides.test.tsx`.
- **Schema changes:** write new SQL files under `supabase/migrations/`; never edit a migration that has already been applied.
- **Secrets and live environments:** never commit `.env` files, keys, tokens or certificates, and never point local tests at production credentials.

# 2. This app: Inwitness

Who the product is for and how it competes is in `docs/product/brief.md`, newcomer-check results in `docs/product/newcomer-findings.md`, the release milestones in `docs/product/plan.md`, architecture decisions in `docs/product/decisions.md`, and deferred work with reopening triggers in `docs/backlog.md`. Security and performance audit summaries live in `docs/audits/` (convention in `docs/audits/README.md`).

## 2.1 What it is

Inwitness is free e-signature for small organizations. A member uploads a PDF or Word file, adds signers and people who only receive a signed copy, places fields for each signer and sends. Signers can act at once by default. Turning on signing order moves the sender last by default and sends invitations one turn at a time. Each signer agrees to sign electronically, fills their fields and adopts a signature by drawing or picking a handwriting style on any device. When everyone has signed, every signer and copy recipient gets the sealed signed PDF and the certificate of completion with identity, time, IP/device evidence, fingerprints and the recorded signing order when set. An eligible signer can decline with a reason. The sender can remind or correct unsigned signers, extend the signing deadline and void a waiting agreement with a reason. Copy and edit starts a new draft after decline, void, expiry or completion.

## 2.2 Users

- **Members** send agreements. They sign in with Clerk; every account belongs to an organization created automatically at sign-up and named after them. Release 1 has no billing.
- **Signers** are anyone a member adds. A colleague whose verified email belongs to a member of the same organization signs with their member session. Outside signers are identified by control of the mailbox the personal link went to.
- **Copy recipients** get the signed PDF and certificate by email. No account.
- **Anonymous public:** signers acting through their personal links, and visitors opening public legal, explanation or abuse-report pages.

## 2.3 Product shape

- **Workspace model:** organization (Clerk Organizations).
- **Billing:** none in Release 1; shared per-organization sending limits apply instead (§ 2.6).
- **Anonymous public:** yes, signers through personal email links.
- **Member home:** `/agreements`.

## 2.4 Who can do what

| Actor | Identity | Can | Cannot |
|---|---|---|---|
| Member | Clerk session, active organization | upload, send, place fields, sign or decline where assigned and eligible, void agreements they sent while waiting, copy eligible agreements they sent, see agreements they sent or must sign | see anything of another organization |
| Admin (`org:admin`) | Clerk session, active organization | everything a member can do, plus view all sent agreements in the organization (**Everyone** and filed folders), take over an in-progress agreement as sender, manage company details, view usage and limits, export completed agreements and close the organization | see anything of another organization |
| Outside signer | the personal link's token | on their turn, open that agreement's document, agree to sign electronically, fill and sign their own fields, decline while unsigned, download the result when complete | see other agreements; change the document, the fields or their name |
| Copy recipient | none (email only) | receive the signed PDF and certificate | act on the agreement |

Regular members see agreements they sent or must sign; organization admins can view all sent agreements in **Everyone** and filed folders. Members share the workspace's library folders, documents and templates. The template author and admins can edit, rename, move or delete a template. Saving a template from a sent agreement requires its sender.

## 2.5 Not in scope (Release 1)

Payments, SMS, access codes, MFA, ID checks, advanced or qualified electronic signatures, uploading a signature image (V2), contract date tracking and renewal reminders (V2), approvals, share-to-view, AI field placement, languages other than English.

## 2.6 Constraints that shape the data

- Workspace data is scoped to one organization. Operator-only report records keep their review state and remain visible in the operator queue for 90 days after workspace closure. Their alerts follow the same retention window.
- The database is reached from the server only, with the secret key; row-level security is on and denies the `anon` and `authenticated` roles everything.
- Files live in private storage; the server streams authorized files or hands out short-lived signed URLs.
- A folder can have one parent in the same workspace. Each library document, template and agreement can belong to one folder or the Library root. A template's default agreement destination also references a workspace folder or the root. Folder deletion requires moving its contents and changing any template destination that references it. Only the sender can move an agreement.
- Library originals and prepared PDFs live under `{workspace}/library/{version}/` in the existing private bucket. Starting from the library copies both files to the agreement's own document path. Replacement gives a library document a fresh version. Deletion soft-deletes the library row and attempts to remove its files. The scheduler retries cleanup for objects older than 24 hours when no live library document or template references that version.
- Templates own their files under `{workspace}/library/{template}/`. Each template has a document language, role definitions with optional default people, signer fields and sender-filled text rectangles. Use creates an independent draft and snapshots the people, fields, values and folder. Send writes values into the draft's prepared PDF, fingerprints the populated file and records one use in the Send transaction. Edits and deletion leave the resulting agreements intact.
- Sending freezes the PDF bytes, SHA-256, fields and signing order. An ordered Finish releases the next invitation under the same lock as the signature. A document change after Send is a void and a new agreement.
- Field geometry is stored in PDF points per page, never in screen pixels.
- A signer's link token has at least 128 bits of entropy. Verification stores its hash. The server can derive the same bearer for a reminder from a random seed and a server-only secret. A correction revokes the old hash and gives the signer a new identity version and invitation. Decline, void, expiry and completion show a closed notice. Download grants serve completed files, with any Storage redirect bounded by the grant expiry.
- Decline, void, expiry, correction, reminder queuing and Finish use the same agreement lock. Closing preserves existing signatures and stops outstanding invitation and reminder delivery. The last Finish wins once it records completion intent. Manual reminders wait 24 hours after the latest invitation handover or manual reminder. An ordered agreement reminds only its current signer.
- Events are append-only and record time, IP address and user agent. Decline and void also record the actor and reason.
- Member Finish stores the signing name and email on the signer row in the same transaction as the signature. Agreement views, signing activity and the completion PDFs use that identity for the signed participant. Older signatures retain their existing identity lookup.
- Limits: 500 agreements a calendar month and 50 a day per workspace in the workspace time zone. Database settings and per-workspace overrides also cover 200 starts shared by uploads and member document copies, 250 distinct external addresses across Send and corrections, 20 external messages per address and 1,000 external messages per UTC day, two concurrent Word conversions and a 5 GB storage threshold for new uploads and member document copies. Finalizing an admitted Word upload uses its existing start.
- Personal signing, download and report pages use their own document CSP. Use `PageLink` or `ButtonLink` for their navigation so the destination receives its own policy.
- In hosted production, primary agreement storage, document preparation, and sealing stay in the EU (Supabase EU and Railway EU West). The custom domain uses Railway's own edge. Cloudflare provides DNS only and proxies no page requests. The reference Cloudflare Tunnel setup is an optional deployment alternative. Sign-in and account identity (Clerk), transactional email (Postmark), hosting logs and some database platform operations can involve processing outside the EU. Completion emails within the attachment budget carry the signed PDF and certificate as attachments through Postmark, as disclosed on the privacy and sub-processor pages.
- Railway runs the app and authenticated Gotenberg within one project. Gotenberg receives Word uploads over the private network and has no public domain. The Railway cron service calls the agreement schedule and the email drain over private HTTP every five minutes, with a different bearer for each. The Postmark bounce webhook has its own secret.

## 2.7 Architecture and documentation

- [Architecture](docs/architecture.md), [Flows](docs/flows.md), [Permissions](docs/permissions.md), [Email](docs/emails.md)
- [Environment variables](docs/variables.md), [Integrations and deployment](docs/integrations.md), [Public metadata](docs/seo.md)
- [Test coverage](TESTS.md), [Backlog](docs/backlog.md), [Audit summaries](docs/audits/README.md)
- ChatGPT plugin changes follow [the listing runbook](docs/chatgpt-plugin.md). Rebuild `chatgpt-plugin.zip` after package edits and keep the privacy inventory and routing cases aligned with the served tools.
