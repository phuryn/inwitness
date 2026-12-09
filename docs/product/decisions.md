# Architecture and product decisions

This log records key decisions made during implementation. See the [product brief](brief.md) and [user flows](../flows.md) for the resulting behavior.

| # | Date | Decision | Reason |
|---|---|---|---|
| D1 | 2 Dec 2026 | No billing in Release 1; shared usage limits of 500 agreements/month and 50/day per organization stored as database settings | Start free with configurable limits and per-workspace overrides instead of adding billing upfront. |
| D2 | 3 Dec 2026 | Use a hosted Postgres 17 Supabase project for development, reached via the Supabase CLI session pooler with `--db-url` (never linked in tracked config) | Keeps local setup Docker-free and matches hosted Postgres 17 behavior. In production, primary agreement storage, document preparation, and sealing run in the EU (`AGENTS.md` § 2.6; Clerk, Cloudflare, and Postmark can process data outside the EU, including completion PDFs attached to Postmark emails within the attachment budget). |
| D4 | 2 Dec 2026 | Product name: Inwitness (`inwitness.app`) | Replaced the earlier working name ("Hereby") to avoid colliding with an existing e-signature product. |
| D6 | 3 Dec 2026 | Default Script signature style uses Allura instead of Herr Von Muellerhoff | Herr Von Muellerhoff lacked Polish diacritics (`ą, ć, ę, ń, ś, ź, ż`), causing mid-word fallback. Allura covers Polish letters while preserving the calligraphic style; seven additional handwriting styles were added later. |
| D7 | 3 Dec 2026 | Signer phone view shows the real contract page shrunk to width with touch-sized fields below | Ensures signers see the exact document they are signing while maintaining 44 px touch targets on narrow phones. |
| D8 | 3 Dec 2026 | Members with a saved signature style get an inline **Change style** control on the signing page | Changing a signature belongs where the member actually signs rather than buried in account settings. |
| D9 | 3 Dec 2026 | After Send, a sender who also signs lands on the agreement page ("Sent" banner + **Sign now**); a self-only sender goes straight to signing | Confirms multi-party delivery first while keeping single-party self-signing fast. |
| D10 | 3 Dec 2026 | Signer consent details read: `"Inwitness records when you open, agree and sign, with your IP address and device."` | Accurately reflects the append-only evidence recorded in the database and certificate. |
| D11 | 3 Dec 2026 | Keep Clerk's default organization modal intact, including its **Members** tab for invitations | Avoids rebuilding Clerk's account/org controls; app-level permissions (`src/lib/auth/permissions.ts`) govern access inside the workspace. |
| D12 | 3 Dec 2026 | Clerk requires first and last name at sign-up; Clerk limits creation to 3 per user, including the automatic first organization, and the app caps workspace provisioning at 3 per recorded creator | Ensures automatic organizations and certificates always carry full names (`{{user.first_name}} {{user.last_name}}`). |
| D13 | 3 Dec 2026 | Clerk account self-deletion (`delete_self: false`) and built-in admin organization deletion stay off | Prevents orphaned signed evidence while workspace closure uses Inwitness's export-then-erase flow. Personal account erasure reopens when `user.deleted` webhook handling and retention rules are added. |
| D14 | 3 Dec 2026 | Keep Clerk's default **Create organization** button visible; Clerk and the app enforce the D12 creation limit | Allows raising the organization limit later without UI rework; all app queries are already strictly scoped to the active organization. |
| D15 | 3 Dec 2026 | Support an explicit `DEV_PREVIEW_ORIGIN` switch for HTTPS `trycloudflare.com` quick-tunnel phone previews | Restricts tunnel previews to Clerk test keys, matching `APP_BASE_URL` and `Host`, and no Postmark token. |
| D16 | 3 Dec 2026 | Support explicit `EMAIL_TRANSPORT` (`mailbox` or `postmark`); test-key Postmark sends require explicit opt-in and prefix subjects with `[Dev] ` | Allows switching a development deployment between the built-in `/dev/mailbox` and real Postmark tests safely. |
| D17 | 4 Dec 2026 | Host the app, private Gotenberg Word converter, and 5-minute cron on Railway (with EU region + EU Supabase + Cloudflare Tunnel for production) | Word conversion requires a private container host alongside Next.js with no public converter address; cron hits private internal HTTP routes. |
| D18 | 8 Dec 2026 | The owner chose `https://inwitness.app/mcp` as the MCP endpoint and exact OAuth audience. Both protected-resource documents advertise that URL. | Reopen if Inwitness moves its MCP endpoint or needs a second resource. |
| D19 | 8 Dec 2026 | Require Clerk OAuth on every MCP call, including `initialize`. Anyone with the app's agreement sending permission may connect. Recheck live workspace access on every call. If the selected organization has no workspace, reply `403 organization_not_found` and ask the caller to open Inwitness first. | Reopen if a supported client requires another credential or if onboarding from an agent becomes a product goal. |
| D20 | 8 Dec 2026 | Offer personal recent agreements, agreement and signer status, workspace template roles and fields, and sending from a template with a caller-provided retry ID. Agents can never delete, void, decline, remind, change members, roles or settings, close the workspace, manage the library, upload files or download files. | Reopen if an additional agent action is explicitly approved. |
| D21 | 8 Dec 2026 | Use the same server-side data functions as the app and publish no REST API in this version. | Reopen when there is a concrete REST client requirement. |
| D22 | 8 Dec 2026 | Use Railway's edge for the hosted service and make the Cloudflare Tunnel reference topology an explicit opt-in. | Reopen if the hosted service changes ingress. This updates D17's ingress choice. |
| D23 | 8 Dec 2026 | Publish [task-based help for members](#member-help-guides). Give outside signers a plain line of help on the signing screen in stage 3. | Keep help close to the job each person is doing. |
| D24 | 9 Dec 2026 | The ChatGPT plugin uses the existing Clerk OAuth server on `/mcp`, including for discovery. Declare `oauth` with `client.mode: cimd`. Include `https://clerk.inwitness.app/oauth/authorize` and `https://clerk.inwitness.app/oauth/token` as required by the submission guidance and matched to Clerk discovery. | Reopen if Clerk discovery or OpenAI's client registration requirements change. |
| D25 | 9 Dec 2026 | Use `https://inwitness.app/mcp` as the permanent listing endpoint. OpenAI requires a new listing if the origin changes. | Reopen only if the endpoint must move. Plan the listing migration before moving it. |
| D26 | 9 Dec 2026 | List all four MCP tools. No tool asks for or returns a secret. Agreement page URLs require browser sign-in and workspace access, so they carry no credentials. Keep identifiers needed by later calls and express signer eligibility as a boolean per signer. | Reopen if the tool surface changes or review identifies a field that can be removed. |
| D27 | 9 Dec 2026 | Publish under HURYN Sp. z o.o., the entity named in the privacy policy and terms. Use it for both manifest publisher fields and the verified Developer identity. | Reopen if the publisher or legal entity changes. |
| D28 | 9 Dec 2026 | List Inwitness everywhere by omitting `countries`. Choose Productivity with Read and Write capabilities. | Reopen if distribution needs a regional restriction or the listed capabilities change. |
| D29 | 9 Dec 2026 | ChatGPT shares egress addresses. The deployed topology uses Railway's edge, and the repository config applies no per-IP limit to admitted `/mcp` calls. Admission and request budgets use verified user, member within workspace, and workspace keys. | Reopen if ingress or MCP rate limits change, or if shared egress is throttled. |
| D30 | 9 Dec 2026 | Use six flat public desktop destinations, a full-height phone menu opened with native `showModal()`, and a standalone `/pricing` page. The browser floor is Safari 17 and Chrome or Edge 114. The header and sheet share the footer's destination registry. | Rules 1 and 3 of *Public header navigation for small SaaS products* favor visible flat links. Rules 2, 6 and 7 guide phone access, keyboard behavior and modality. Rules 8 and 9 make pricing and the other destinations findable as pages. Rules 10 and 12 guide the account actions and the phone theme control. |

### Member help guides

The owner chose six guides, one per member job.

1. Send an agreement for signature.
2. Add signers and set the signing order.
3. Create and use a template.
4. Track an agreement, including reminders, correcting a signer and closing an agreement.
5. Download and check the signed PDF. Link to `/how-signing-works` for verification.
6. Connect ChatGPT or Claude.

Guides cover shipped behavior and use a scannable index without site search. Each guide pairs the instructions with illustrations of the relevant screens. The index previews each guide with a thumbnail. The landing header omits Help. The footer links and the outside signer's help line land in stage 3.
