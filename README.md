# Inwitness

Inwitness is a free e-signature web application for small organizations. The hosted service runs at [inwitness.app](https://inwitness.app). If you run your own instance, start with [Self-hosting](#self-hosting).

[Try signing without an account](https://inwitness.app/try).

## What it does

- **Sending:** Upload PDF or Word (`.doc`, `.docx`) files, add signers and copy recipients, place fields (signature, initials, full name, email, company, job title, date signed, date, text, checkbox) in PDF points, set an optional signing order, configure deadlines and reminders, and send. Senders can see who opened the signing page, remind or correct unsigned signers, decline or void waiting agreements with a reason, copy closed agreements into a fresh draft, and organize reusable documents and templates with sender-filled text in shared folders.
- **Signing:** Outside signers open a personal link from email without creating an account; organization colleagues sign with their signed-in session. On phone or desktop, signers agree to sign electronically, fill fields on the document, and adopt a signature by drawing (mouse, touch, or pen) or typing in one of eight handwriting fonts.
- **Proof** — Completed agreements produce a stamped PDF sealed with an X.509 certificate and a sealed certificate of completion recording signer identities, verification methods, timestamps, IP addresses, device details, event history, and SHA-256 fingerprints. The seal is PAdES baseline B-T when an acceptable RFC 3161 timestamp token is obtained (DigiCert with FreeTSA fallback). If no acceptable token is obtained, the seal falls back to PAdES baseline B-B and records the server clock as the time source. The [verification page](https://inwitness.app/how-signing-works) shows the currently configured certificate fingerprint, which can differ from an older seal's fingerprint after a certificate rotation.
- **Teams:** Every account belongs to a Clerk organization with shared folders, library documents, templates, admin-wide visibility (`Everyone`), sender takeover, company branding on emails and certificates, configurable daily and monthly sending limits, completed-agreement ZIP export, and organization closure.

In hosted production, primary agreement storage, document preparation, and sealing stay in the EU (Supabase EU and Railway EU West). The service uses Railway's own edge with a custom domain. Cloudflare provides DNS only and proxies no page requests. Sign-in (Clerk), transactional email (Postmark), hosting logs and some database platform operations can involve processing outside the EU. Completion emails within the attachment budget carry the signed PDF and certificate as attachments through Postmark. See [docs/flows.md](docs/flows.md), [docs/architecture.md](docs/architecture.md), [docs/permissions.md](docs/permissions.md), and [docs/emails.md](docs/emails.md).

## Stack

- **App:** Next.js 16 (App Router), React 19, TypeScript, custom CSS design kit ([design/README.md](design/README.md))
- **Auth & organizations:** Clerk (`@clerk/nextjs`)
- **Database & storage:** Supabase (Postgres 17 + private Storage bucket, accessed server-only with deny-all RLS)
- **Email:** Postmark transactional API and bounce/complaint webhooks (built-in `/dev/mailbox` for local development)
- **Word conversion:** Private Gotenberg 8 container (LibreOffice route over private network)
- **PDF & sealing:** `pdfjs-dist`, `pdf-lib`, `@pdf-lib/fontkit`, `pkijs` / `asn1js`
- **Deployment:** Railway IaC (`.railway/railway.ts`) with optional Cloudflare Tunnel ingress

## MCP

Connect a custom MCP client to `https://inwitness.app/mcp` with Clerk OAuth. It can check agreement and signing status, list templates, and send an agreement from a template. Agents can never delete, void, decline, remind, change members, roles or settings, close the workspace, manage the library, upload files or download files. See the [tool contract and Clerk settings](docs/mcp.md).

## Self-hosting

The legal pages, sub-processor list, contact and abuse addresses, Inwitness brand, and certificate issuer artwork describe HURYN Sp. z o.o.'s hosted service at inwitness.app. Before making your own instance available, replace these with your own. Use your own provider accounts and agreements, and supply your own sealing certificate and private key. The trust a recipient places in a seal depends on your certificate and the verifier's trust store.

| What to replace | Files and settings |
|---|---|
| Legal pages and provider list | Replace the `legal.*`, `privacy.*`, `terms.*`, `dpa.*` and `processors.*` copy in [src/i18n/en.ts](src/i18n/en.ts) and the entries in [src/lib/legal/providers.ts](src/lib/legal/providers.ts). Point Clerk's **Privacy Policy URL** and **Terms of Service URL** and the legal destinations in [src/components/shell/public-destinations.ts](src/components/shell/public-destinations.ts) to your own notices. Review the proof copy under `proof.*` in the same translation file. |
| Contact and abuse mailboxes | Replace `legal.contact` and the hosted contact and security addresses in [src/i18n/en.ts](src/i18n/en.ts). Set `ABUSE_REPORT_EMAIL` to an inbox you monitor and `POSTMARK_FROM_EMAIL` to a verified sender you control. Update the preview defaults in [src/lib/email/sender.ts](src/lib/email/sender.ts) and [src/lib/email/templates.ts](src/lib/email/templates.ts), and the operator contact in [SECURITY.md](SECURITY.md). |
| Brand and public links | Replace `app.name` and other branded copy in [src/i18n/en.ts](src/i18n/en.ts), the brand mark in [src/components/ui/Icon.tsx](src/components/ui/Icon.tsx), and the artwork in [design/logo/](design/logo/). Replace or regenerate [public/brand/](public/brand/), [public/social-image.png](public/social-image.png), [src/app/icon.svg](src/app/icon.svg), [src/app/favicon.ico](src/app/favicon.ico) and [src/app/apple-icon.png](src/app/apple-icon.png). Update the asset links in [src/components/shell/ProductLogoLink.tsx](src/components/shell/ProductLogoLink.tsx) and [src/app/manifest.ts](src/app/manifest.ts) and replace branded assets in [public/landing/](public/landing/), [public/samples/](public/samples/) and [public/films/](public/films/). Set `APP_BASE_URL` and update `productionSite` in [src/lib/public-metadata.ts](src/lib/public-metadata.ts) plus the status and GitHub URLs in [src/components/shell/public-destinations.ts](src/components/shell/public-destinations.ts). The directory listing links in [src/components/shell/PublicPageSchema.tsx](src/components/shell/PublicPageSchema.tsx) name the hosted service's listings: replace them with your own or empty the list. `claudeDirectoryListingUrl` in [src/lib/guide-paths.ts](src/lib/guide-paths.ts) feeds the same data, the landing page and the connect guide; point it at your own listing, or remove those links and the guide step that use it. |
| Seal and certificate issuer | Replace [design/logo/logo.svg](design/logo/logo.svg), which [src/lib/pdf/certificate-issuer.ts](src/lib/pdf/certificate-issuer.ts) draws on every completion certificate. Keep the SVG structure the renderer expects or adapt the renderer. Replace the seal location in [src/lib/pdf/seal.ts](src/lib/pdf/seal.ts). Set `SEAL_CERTIFICATE` and `SEAL_PRIVATE_KEY` to your own pair and review `SEAL_TSA_URLS` for the timestamp authorities you use. |
| Provider accounts and deployment | Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `POSTMARK_SERVER_TOKEN` and `POSTMARK_FROM_EMAIL` for your accounts. If you enable Google sign-in, configure your own Google OAuth app in Clerk. Set `RAILWAY_SOURCE_REPO` to your repository if you use the Railway example. Configure any optional services and generate the internal secrets described below. |

All required and optional environment variables are documented in [docs/variables.md](docs/variables.md), with provider setup and deployment details in [docs/integrations.md](docs/integrations.md).

1. **Supabase:** Create a Postgres 17 project and apply all SQL migrations in `supabase/migrations/` in order using the Supabase CLI:
   ```bash
   npx supabase db push --db-url "$DB_URL"
   ```
   The migrations create the schema with deny-all RLS, revoked browser grants, and the private `agreement-documents` and `agreement-proofs` buckets.
2. **Clerk:** Require organization membership and first and last names. Enable automatic first organization creation (`{{user.first_name}} {{user.last_name}}`), set the per-user organization creation limit to 3, and turn off admin organization deletion and account self-deletion. Enable bot protection, disposable-email blocking and email subaddress blocking. See [integration settings](docs/integrations.md#clerk), [Clerk organization settings](https://clerk.com/docs/guides/organizations/configure) and [Clerk access protections](https://clerk.com/docs/guides/secure/restricting-access).
3. **Postmark** — Verify your sender domain, configure `POSTMARK_SERVER_TOKEN` and `POSTMARK_FROM_EMAIL`, set `EMAIL_TRANSPORT=postmark`, generate independent 32+ character URL-safe values for `CRON_SECRET`, `REMINDERS_CRON_SECRET`, `POSTMARK_WEBHOOK_SECRET`, and `SIGNING_LINK_SECRET`, and register the outbound bounce/complaint webhook at `/api/webhooks/postmark`. Set `ABUSE_REPORT_EMAIL` to a monitored inbox unless you monitor `abuse@<APP_BASE_URL host>`. Postmark requires the explicit address at startup when the URL has no email domain, including for localhost and IP addresses.
4. **Gotenberg (optional):** Run `gotenberg/gotenberg:8.38.0` on a private network with Basic auth and the hardened LibreOffice flags in [docs/integrations.md](docs/integrations.md#private-gotenberg). Set `GOTENBERG_URL`, `GOTENBERG_USERNAME`, and `GOTENBERG_PASSWORD`. Without it, PDF uploads work and Word uploads prompt for a PDF.
5. **Sealing certificate:** Generate an X.509 certificate and matching PKCS#8 RSA (2048+ bits) or EC P-256 private key, base64-encode both PEM files, and set `SEAL_CERTIFICATE` and `SEAL_PRIVATE_KEY` (plus optional `SEAL_TSA_URLS`).
6. **Scheduled jobs & ingress** — Trigger `POST /api/internal/agreement-schedule` (with `REMINDERS_CRON_SECRET`) and `POST /api/internal/drain-email` (with `CRON_SECRET`) every five minutes over private HTTP. Use `CLIENT_IP_SOURCE=none` unless the deployment uses Railway's edge or the private Cloudflare Tunnel setup. Set `CLIENT_IP_SOURCE=railway-edge` for Railway's edge and a DNS-only custom domain, as used by the hosted service. To opt into the private Cloudflare Tunnel topology, evaluate the Railway IaC with `INGRESS=cloudflare-tunnel` and set `CLIENT_IP_SOURCE=cloudflare-tunnel` in the app.

## Local development and testing

Requires Node `26.13.1` (see `.nvmrc`).

1. Install dependencies:
   ```bash
   npm ci
   ```
2. Copy `.env.example` to `.env` and fill in your Clerk development keys (`pk_test_*`, `sk_test_*`) and development Supabase credentials (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`). Set `DEV_SUPABASE_HOST` to your development Supabase project hostname (required for `/dev/mailbox`) and leave `POSTMARK_SERVER_TOKEN` empty (or set `EMAIL_TRANSPORT=mailbox`) to inspect outgoing signing links at `/dev/mailbox`.
3. Generate a local development sealing certificate and matching PKCS#8 private key, then base64-encode both into `SEAL_CERTIFICATE` and `SEAL_PRIVATE_KEY` in `.env` (completing the final signature — **Finish** — requires sealing material):
   ```bash
   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
     -keyout /tmp/inwitness-seal.key -out /tmp/inwitness-seal.crt -days 365 \
     -subj "/CN=Inwitness Local Dev Seal"
   openssl base64 -A -in /tmp/inwitness-seal.crt   # copy into SEAL_CERTIFICATE
   openssl base64 -A -in /tmp/inwitness-seal.key   # copy into SEAL_PRIVATE_KEY
   rm /tmp/inwitness-seal.crt /tmp/inwitness-seal.key
   ```
4. Start the development server:
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).
5. Run checks:
   ```bash
   npm run lint
   npx next typegen
   npm run typecheck
   npm test
   npm run build
   ```

Unit tests (`npm test`) run locally without external credentials or services. For database integration tests, authenticated Playwright journeys and environment variables for the operator checks, see [TESTS.md](TESTS.md).

## Licence

Inwitness's own code and documentation are licensed under the [MIT License](LICENSE). The Inwitness name and logo belong to HURYN Sp. z o.o. The MIT License grants no rights to use them as marks. You may truthfully credit the project, for example by saying “based on Inwitness.” If you publish or operate a fork, replace the name and logo and avoid implying that your fork is the hosted service or has its endorsement.

The demo film in [public/films/](public/films/), with its poster and captions, is not licensed under the MIT License. Its music and narration were generated with Google's Lyria and Gemini models, and the MIT grant does not extend to them. A fork replaces these files, or removes them together with the film section in [src/app/Landing.tsx](src/app/Landing.tsx) and its `VideoObject` in [src/components/shell/PublicPageSchema.tsx](src/components/shell/PublicPageSchema.tsx).

Vendored third-party assets (the PDF.js worker, bundled fonts, and vendored agent skills) retain their upstream licences and notices — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Contributing

Issues and pull requests are welcome. Before opening a pull request, read [AGENTS.md](AGENTS.md) for design-system, i18n, and data-boundary conventions and verify that `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` pass. Report security vulnerabilities privately per [SECURITY.md](SECURITY.md).

To install the optional Clerk agent skills for your own use, run `npx skills add clerk/skills -g` and select your agent and the skills you need. The previously used revisions are recorded in [skills-lock.json](skills-lock.json).
