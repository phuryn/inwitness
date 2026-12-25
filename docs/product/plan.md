# Release 1 plan and milestones

Release 1 covers five phases (P1 to P5, plus the drawn-signature and handwriting-style adoption release), composed from the **Paper and ink** design system (`design/`).

## Phase 1 · Send one document, get it signed (Done)

- **Phase 1a (sample data seam):** App shell, light/dark themes, English translation file (`src/i18n/en.ts`), PDF.js browser rendering, PDF-point field geometry, sender wizard, signer flow, and transactional email templates behind repository interfaces.
- **Phase 1b (real infrastructure):** Clerk authentication and automatic organizations, Supabase Postgres 17 schema with deny-all RLS and server-only secret access, private Storage uploads with PDF freezing, 128-bit hashed signing tokens, transactional outbox, development mailbox (`/dev/mailbox`), canonical server-side PDF stamping, integration tests, and authenticated Playwright end-to-end journeys.

## Phase 2 · Proof you can show (Done)

- Agreement references (Crockford base32), append-only evidence projection, IP/device context, and SHA-256 fingerprints on agreement detail.
- Visible signature/initials audit marks and page footers, PAdES baseline B-T PDF sealing with X.509 certificate, and RFC 3161 trusted timestamps (DigiCert with FreeTSA fallback).
- Sealed completion certificate PDF, combined agreement+certificate PDF, two-file completion email (with 10 MB encoded attachment cutoff and 90-day download grants), **Send a copy**, and public `/how-signing-works` verification guide.

## Phase 3 · Order, reminders, fixes (Done)

- Optional sequential signing order, frozen sequence evidence, per-turn invitation release, and signed-in colleague countersignature.
- Decline and void with required reasons, closure notifications, closed-link notices, grant expiry caps, and **Copy and edit**.
- Signing deadlines (1–365 days), automatic reminders, manual **Remind now** with 24-hour cooldown, Postmark bounce/complaint webhook handling, unsigned signer correction, and private Railway scheduled cron.

## Phase 4 · Library, folders and templates (Done)

- Shared workspace Library, nested folders, versioned document uploads, independent frozen copies on Send, **Save in** / **Move**, and **Drafts**.
- Shared templates with role definitions, default people, signer fields, sender-filled text rectangles, default agreement folders, per-agreement file swaps, and usage counters.

## Phase 5 · Team, limits and launch (Done)

- Clerk member invitations and removal handling, admin-wide **Everyone** and folder visibility, and admin **Take over as sender** with activity and notification routing.
- Shared daily/monthly sending allowances with milestone alerts, first-run checklist and practice sample signing, and organization branding (logo, address, company number) on signing surfaces and certificates.
- Public landing page, legal pages (`/privacy`, `/terms`, `/dpa`, `/sub-processors`), agreement erasure, admin final ZIP export and workspace closure, email abuse reporting (`/report/[token]`), and operator sending pause.

## Signing adoption release (Done)

- On-document desktop field editing and keyboard-aware mobile field sheet.
- **Draw** (mouse, touch, pen — stored as bounded integer vectors and embedded as reusable PDF vector XObjects) and **Type** (eight OFL handwriting fonts with server-checked glyph coverage and lazy preview font loading) signature adoption.
- Anonymous signing demo at `/try`, with a personalized demo PDF and a separately labelled sample certificate.
- Independent security and performance audit fixes (see `docs/audits/`).

## Agent-written agreements (Done)

- `render_document`: an agent writes an agreement in Inwitness Markdown (roles, signing fields, variables, tables, page breaks, keep-together blocks), Inwitness prints it to PDF and returns PNG previews, a report of roles, fields and warnings, and a signed-in preview link for the person.
- `send_document`: sends the stored PDF and fields through the normal Send path, with the sending pause, allowances, recipient budget and a shared burst limit with `send_from_template`.
- Refusals name what to fix: roles sharing an address, missing or unknown roles and values, and fields that need attention. A warning flags bracket placeholders such as `[Party A Name]`.

## Agent-saved templates (Next)

- Save an agent-written agreement as a template with versions, reuse it with new values, and view Markdown templates in the app.
