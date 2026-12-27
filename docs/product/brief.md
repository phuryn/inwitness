# Inwitness: product brief

Inwitness is free electronic signature software for small organizations. See [user flows](../flows.md), [email flows](../emails.md), [decisions](decisions.md) and the [approved artboards](../../design/artboards/) for product details. The segment, value proposition, value curve and known gaps below are the base for product decisions; each part says whether it was chosen by the owner, is an assumption, or describes what is built.

## Release 1 scope

- **Workspace-first model:** every account belongs to an organization with shared libraries, folders, templates and sending allowances.
- **No billing in Release 1:** free for the whole organization with configurable shared limits (defaults: 500 agreements per calendar month and 50 per day, with up to 250 distinct external recipients and 20 completed-copy requests per UTC day).
- **Simple electronic signatures via email links:** outside signers verify by control of their email mailbox (no account, password, SMS or MFA required); colleagues in the same organization sign with their signed-in session.
- **End-to-end flows:** PDF and Word upload, PDF-point field placement, optional signing order, copy recipients, drawn and typed signature adoption, reminders and deadlines, decline/void/copy-and-edit, shared library folders, templates with sender-filled text, and sealed signed PDFs with certificates of completion.

## Segment and value proposition

Recorded 27 Dec 2026. **Chosen** means the owner decided it; **assumed** means nobody has confirmed it with customers yet; **as built** describes the product. Every assumed part changes when interviews or usage contradict it.

**Statement (chosen 27 Dec 2026):** Free e-signature for your whole team: send from the library, a template or Claude, clients sign on a phone without an account, and everyone keeps the sealed PDF and its certificate.

| Part | Status | Content |
|---|---|---|
| Who | Chosen 2 Dec 2026 | The office manager or founder of a firm of 2 to 30 people that sends contracts in English every month: client, supplier and contractor contracts. Often one person prepares them and another signs for the company. One-person businesses are welcome but are not the focus. Reconsider if fewer than 30% of active workspaces have a second member by day 60. |
| Why | Assumed | Contracts wait days for a print and a scan, or for the one colleague with a paid seat. Free plans stop at 2 to 15 requests a month, and team plans charge for every colleague who sends. |
| What before | Assumed | Word, email, a pen and a scanner, and a shared drive with a folder per client. Or one shared paid seat, or a free plan that runs out mid-month. |
| How | As built | Every colleague joins free. Upload a PDF or Word file, start from the shared library or a template, or ask Claude to write and send it. Outside signers sign from the email on any phone with no account; colleagues sign while signed in. Signing order, reminders and corrections are included. |
| What after | Assumed | Signed the same day, filed under the client, and proven by a sealed PDF and certificate that every party holds. Up to 500 agreements a month and 50 a day by default, with no seats to count. |
| Alternatives | Assumed | Per-seat signing tools, including the best-known name, which is now also available inside AI assistants. Open-source tools with small free tiers and cheaper team plans. Free tiers of general document tools. Print, sign and scan. |

The test for the one factor where Inwitness must lead (free use for every colleague) is the launch bar: 30 organizations each sending 3 or more agreements to someone outside within 30 days.

## Value curve

For the segment above. Scores run from 0 to 5, where 5 is best for the customer. Every score is an assumption read from product pages and price lists on 2 Dec 2026 and rechecked on 27 Dec 2026; none comes from interviews yet. Competitors are named by kind.

| Factor | Inwitness | Per-seat market leader | Open-source, team plans | Open-source, free cloud | Print, sign and scan |
|---|---|---|---|---|---|
| Free use for every colleague who sends | 5 | 0 | 2 | 1 | 5 |
| A signer finishes on a phone without an account (must-have) | 4 | 4 | 4 | 3 | 0 |
| Proof every party keeps (must-have) | 3 | 5 | 3 | 3 | 1 |
| A name signers recognize and trust | 1 | 5 | 2 | 1 | 4 |
| Quick to prepare and send, with a clean look | 4 | 4 | 4 | 2 | 1 |
| Shared library, folders and templates | 4 | 4 | 2 | 2 | 3 |
| Send from Claude or ChatGPT | 4 | 4 | 0 | 0 | 0 |

- **Far ahead:** free use for every colleague. It is the only factor where Inwitness clearly leads, and the reason to switch.
- **Parity is enough:** signing on a phone without an account, proof every party keeps, the library and templates, and sending from an AI assistant. The market leader and several other tools offer AI-assistant sending too, so it brings people in through directory listings but is not part of the main promise.
- **Behind:** proof, until the seal is trusted by Adobe Reader by default (gap 1 below), and a recognized name. The invitation leads with the sender's company for that reason; completion within 7 days is the number to watch.
- **Not competed on:** a second check on signers (such as SMS codes) and contract end dates. Both were considered on 2 Dec 2026 and left out (gaps 5 and 10).
- **Changed on 27 Dec 2026:** library and templates rose from 3 to 4 because Release 1 shipped nested shared folders, document versions, role-based templates with sender-filled text and versioned agent-written templates. Sending from Claude or ChatGPT was added as a factor.

## Known gaps against competitors

Each gap says who it costs, what we recommend and what reopens it. Sizes are builder-hour estimates (assumptions). Recommendations are proposals until the owner schedules them; several gaps also have rows in the [backlog](../backlog.md).

| # | Gap | Who it costs | Recommendation | Reopen or revisit when |
|---|---|---|---|---|
| 1 | Adobe Reader shows our seal as "validity unknown": the sealing certificate is our own, not on Adobe's trust list. The market leader's seal shows as valid. | Every recipient who opens the signed PDF in Acrobat; first impressions of signers | **Next feature.** An organization document-signing certificate on Adobe's trust list, with the key held in a certified cloud hardware module that we operate, so cost stays flat at any volume: about $330 a year (certificate $299 a year, one-time key attestation $500, key $1-2.50 a month, signing a few cents per 10,000; vendor prices read 27 Dec 2026). Per-signature cloud signing was rejected: listed tiers end at 12,000 signings a year, and 10,000 agreements make 20,000-30,000 seals. About 5-8 h, plus the company check. | The owner approves the spend |
| 2 | Seals carry a timestamp but no long-term validation data, so checking a seal gets harder after the certificate expires | Anyone checking an old agreement in a dispute | Build with gap 1 (PAdES B-LT, then B-LTA). About 4-6 h. | With gap 1 |
| 3 | Checking a signed PDF needs command-line steps; at least one open-source tool offers a verification page | Signers, their lawyers, newcomers reading How signing works | A public check page: the browser computes the fingerprint locally (the file is never uploaded) and asks whether Inwitness sealed it, showing completion date and signer count, no names. Rate-limited. About 3-4 h. | After gaps 1-2 |
| 4 | Simple electronic signatures only; EU tools sell advanced and qualified signatures. Polish written form (employment contracts, leases over a year) needs a qualified signature. | Firms whose contracts need written form; enterprise buyers | Don't compete; outside the segment. | 3 organizations ask, or an enterprise segment is chosen |
| 5 | No second check on outside signers (SMS or access codes); the market leader offers them | Senders of higher-risk contracts | Don't compete; email control stays the check. | 3 organizations ask |
| 6 | One document per agreement; the market leader's envelopes hold several | Senders of a contract plus annexes or price lists | Wait. About 12-24 h, since it touches sending, signing, sealing and the certificate. | Customers ask, or annex use shows up in uploads |
| 7 | No bulk send of one template to a list (on the market leader's higher plans) | Firms onboarding many contractors or sending a policy update | Wait for usage. About 8 h. Each agreement still counts once against the allowance. | Template sends become a large share of all sends |
| 8 | No public signing link from a template (on the market leader's higher plans) | Firms that want a self-serve NDA or intake form on their site; also a growth loop | Wait. About 8-12 h, with caps against abuse of the allowance. | 3 organizations ask |
| 9 | Folders are shared by every member; no private or admin-only folders | Teams with HR or confidential contracts | Wait. Small. | Teams request private folders |
| 10 | No contract end dates or renewal reminders | Firms tracking renewals | Don't compete now. | Version 2 planning |
| 11 | No public REST API and no no-code integrations; open-source tools and the market leader publish APIs | Firms wiring signing into a CRM or workflow tool | Wait; agents use the MCP server (decision D21). | A concrete REST client requirement |
| 12 | Signing pages, emails and certificates are in English only; the market leader signs in many languages (assumption) | Signers reading English as a second language | Wait; the segment sends in English. Plain English is the current mitigation. | Non-English demand, such as 20% of sign-ups from one non-English country |
| 13 | A recognized name | First-time signers deciding whether to trust the email | Lead with the sender's company in invitations; gaps 1 and 3 help. | Completion within 7 days below 80% |
