# Backlog

Known limitations and deferred work, each with its reopening trigger.

## Performance

| Item | Where | Reopen when |
|---|---|---|
| The agreement list reads a single query page per bucket, hydrates 50 rows at a time, and refetches on filter changes | `listMemberAgreements`, `AgreementsWorkspace`, `agreements-client.ts` | A workspace passes ~200 agreements or the list takes more than 2.5 s |
| Send delivers invitations sequentially inside the action | `sendMemberDraft`, `signing-outbox.ts` | Send takes more than 10 s or an agreement has more than 10 signers |
| Large PDFs spend most of Finish transferring frozen and signed bytes through Storage | `src/lib/data/real/completion.ts` | Completion takes more than 5 s after the last Finish |
| `readUpload` allocates the full 18 MB buffer up front per upload | `src/lib/data/real/upload-body.ts` | Memory pressure or concurrent upload failures appear |
| "Place it" extracts text from every page, and `/dev/mailbox` starts by reading the sender's agreement IDs | `src/lib/pdf/viewer.ts`, `src/lib/data/real/mailbox.ts` | Either shows up in a profile |
| `senderProfile` runs two queries per colleague | `src/lib/data/real/` | Organizations regularly exceed 10 members |
| Wizard steps re-fetch on the client after Clerk loads despite receiving server-rendered workspace and folder data | `src/components/wizard/` | Users report slow wizard step loads |
| Library hydrates every visible agreement in the workspace | `src/lib/data/real/library.ts` | A workspace exceeds 300 agreements or Library TTFB exceeds 1 s |
| The reminder-candidates index includes closed agreements' unsigned signers (filtered out before queueing) | `supabase/migrations/` | The database reaches 10,000 signer rows or the schedule route exceeds 1 s |
| Listing templates reads full definitions, and editing downloads the PDF on each save | `src/lib/data/real/templates.ts` | Templates over 5 MB are common or saves feel slow |
| Reuse `Intl` formatters, avoid dual list layouts in DOM, and lazy-mount the mobile drawer | `src/i18n/index.ts`, `src/components/` | INP or render profiling highlights them |
| Opening completed agreement detail downloads the signed PDF immediately for inline preview | `src/components/agreements/AgreementDetailView.tsx` | Signed PDFs over 5 MB are common |
| Drain and erasure workers run sequentially within each cron tick | `src/app/api/internal/` | Queue age exceeds one tick or erasure lasts more than three ticks |
| Signature pad reads layout and re-renders on every pointer move | `src/components/signing/SignaturePad.tsx` | Signers report laggy drawing on mid-range phones |
| The long-signer certificate rendering test reached its 20-second timeout during parallel unit runs on 24 Dec 2026, including a four-worker run, and passed both in isolation and in the complete single-worker suite | `tests/completion-certificate.test.ts` | Investigate the rendering test's runtime and worker concurrency before the next default-parallel gate |

## Security reports

Report vulnerabilities privately as described in [SECURITY.md](../SECURITY.md).

## Product and UX

| Item | Notes | Reopen when |
|---|---|---|
| Self-service personal account deletion | Personal Clerk self-deletion is disabled (`delete_self: false`) so signed evidence is not orphaned; workspace closure handles organization erasure | Build Clerk `user.deleted` handling with a signed-evidence retention policy and child-first cleanup |
| Reusable saved drawn signatures | Members draw per agreement or keep a saved typed style | Members ask to reuse drawn signatures and a storage/consent model is designed |
| Upload a signature image | Not in Release 1 | Signers request image uploads |
| Localization beyond English (starting with Polish) | Release 1 UI, emails, and certificates are English-only | Non-English user demand warrants multi-locale support |
| Embed long-term validation data (DSS) in sealed PDFs | Seals are PAdES B-T with RFC 3161 timestamps | Relying parties need offline long-term validation (PAdES B-LT/LTA) |
| Adobe Approved Trust List (AATL) sealing identity | Readers show unknown trust until compared with the published SHA-256 fingerprint on `/how-signing-works` | Customers require green-check trust in Acrobat by default |
| Per-event sender email preferences and daily summaries | Immediate notifications for every event | Senders request digest or per-event controls |
| In-place signer editing in Documents and people | Fixing a typo before Send currently requires removing and re-adding the signer (dropping placed fields) | Senders report re-placing fields after fixing typos |
| Preview before saving a file swap in Documents and people | Swapping a draft's file saves immediately (Use template already previews dropped fields first) | Senders report losing fields during trial swaps |
| Replace the document on a saved template | Currently senders can swap the file per agreement in Use | Authors want to revise a template's base PDF while keeping role history |
| Review shows the agreement as it will go out: the document with the values filled in and every field in place | Newcomer findings 28 and 29: all four readers in the 28 Dec run wanted to check the finished document before sending, and the reuse readers couldn't tell who fills which field until they placed one. Today Back reaches Fields, and filled values appear only after sending | Senders send an agreement again because a value or field was wrong, or a customer asks to see the result before sending |
| Multi-document agreements and in-wizard library picker | Library flows currently start from the Library row with one document per agreement | Multi-document envelopes are scheduled |
| Admin-only folders | Workspace folders are shared across all members | Teams request private or admin-only folders |
| Preserve visible PDF annotations on freeze | Freezing flattens AcroForm fields and strips `/Annots` for safety | Senders need non-scripted visible annotations preserved |
| Copy initials on mixed-size PDFs | Uses A4 fallback for unopened pages before Send's exact bounds check | Senders report mixed-size copy-initials rejections |
| Combining marks across fallback fonts on certificates | Precomposed Latin Extended characters (including Polish and Ukrainian) work cleanly; decomposed NFD clusters can offset across fallback faces | Signers report misplaced combining accents |
| Non-breaking hyphen copy-paste fidelity on certificates | Drawn text matches; copied text can return U+2011 when sharing a subset | Readers need byte-exact copy/paste from certificate text |
| Certificate logo fetch fallback logging | When Clerk's image host exceeds 2 s, the certificate seals cleanly without the logo and logs nothing | Investigate missing logos by logging fallback causes |
| Reminders card visibility on closed agreements | Declined, voided, and expired agreements still show the Reminders and deadline card | Next agreement detail page pass |
| Signer closed-state header byline & bounce activity wording | Closed-state header omits sender byline; bounce notice activity reads "Email sent" | Next signer/activity wording pass |
| Right-click brand menu on Safari < 17 | Suppresses context menu before calling `showPopover()` without feature-detecting the Popover API | Feature-detect `popover` support in `ProductLogoLink` |
| Held Enter key repeat on guided signing checkboxes | Key-repeat `keydown` events can toggle a focused checkbox back and forth | Ignore `event.repeat` on guided checkboxes |
| Send guide overview for old drafts with unverified self-signers (review 052, R6, Low) | Sending can turn the older self-signer into an email invite even with signing order off | Next Send guide copy pass |

## Additional product follow-ups

| Item | Reopen when |
|---|---|
| Template version history and annexes that reference the original contract | Authors request a record of template changes or linked agreements. |
| Notify signers when workspace closure ends an agreement in progress | Signers ask to be notified when their agreement closes this way. |
| A decomposed name can lose a letter on the certificate if the selected face lacks the composed glyph | A signer reports a missing letter or names outside Latin Extended-A become common. |
| Opening Download during a pending field save can close the editor before the updated value appears | A signer reports a lost edit. |
| The public FAQ shows the default limits of 500 per month and 50 per day | The global defaults change or the FAQ begins reading them from settings. |
| Mailbox previews from before the Privacy footer was added can omit that link | The development mailbox needs to show current footers on historical messages. |
| The hero and pricing card show the default allowance (500 a month, 50 a day); an operator can lower one workspace's limit, which that workspace meets only at Send | `src/app/page.tsx`, `landing.hero.allowanceWithLimits` | The next landing copy pass: add "by default" |
| The `/try` sample certificate isn't stamped as a sample (the downloaded PDF already carries the signature the visitor drew) | `SigningExperience.tsx`, `scripts/generate-sample-pdfs.mjs` | The next sample refresh |
| Library documents are files the workspace keeps and may or may not send for signature. Only PDF and Word are accepted. Two ideas remain open. Accept other file types (a deck, a spreadsheet) beside a client's agreements, and keep contracts signed outside Inwitness with the ones signed here. The segment already keeps a shared drive, and every library-document send so far was a file meant for signing. | Three customers ask to keep other file types or externally signed contracts in Inwitness. |

## Competitive gaps

Moved from the product brief on 28 Dec 2026 (decision D41). Each gap is where an alternative does better for the customer segment; the brief's [How we compete](product/brief.md#how-we-compete) rows point here by number. Each says who it costs, what we recommend and what reopens it. Sizes are builder-hour estimates (assumptions). Recommendations are proposals until they are scheduled; their priority is still to be discussed.

| # | Gap | Who it costs | Recommendation | Reopen or revisit when |
|---|---|---|---|---|
| 1 | Adobe Reader shows our seal as "validity unknown": the sealing certificate is our own, not on Adobe's trust list. The market leader's seal shows as valid. | Every recipient who opens the signed PDF in Acrobat; first impressions of signers | **Next feature.** An organization document-signing certificate on Adobe's trust list, with the key held in a certified cloud hardware module that we operate, so cost stays flat at any volume: about $330 a year (certificate $299 a year, one-time key attestation $500, key $1-2.50 a month, signing a few cents per 10,000; vendor prices read 27 Dec 2026). Per-signature cloud signing was rejected: listed tiers end at 12,000 signings a year, and 10,000 agreements make 20,000-30,000 seals. About 5-8 h, plus the company check. | The owner approves the spend |
| 2 | Seals carry a timestamp but no long-term validation data, so checking a seal gets harder after the certificate expires | Anyone checking an old agreement in a dispute | Build with gap 1 (PAdES B-LT, then B-LTA). About 4-6 h. | With gap 1 |
| 3 | Acrobat shows the seal, but checking that a file matches the fingerprint on its certificate needs command-line steps, and a seal sealed while the timestamp service was down carries the server's clock instead of a trusted timestamp; at least one open-source tool offers a verification page | Signers, their lawyers, newcomers reading How signing works | A public check page: the browser computes the fingerprint locally (the file is never uploaded) and asks whether Inwitness sealed it, showing completion date and signer count, no names. Rate-limited. About 3-4 h. | After gaps 1-2 |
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

## Resolved work

- Signing waits for the first page and the signer's field pages before consent and Finish. A failed page stays blocked through redraw. Resizing a long document queues nearby pages and signing checks with two renders at a time. Both field editors wait for current page metrics before accepting placement.

- Browser PDF previews, field placement and signing now load JavaScript scan decoders, CMaps and standard fonts. New PDFs that the viewer can't show in full are refused during upload, in a separate process with time and memory limits. Existing stored files are not rechecked, but signing pauses when the viewer finds an image it can't decode or a font it can't load.

- The Library explains keeping a file without sending it and reusing roles, field positions and sender-filled fields in a template. **Documents** keeps **Upload** in the header and **Send for signature** on each document. The toolbar no longer offers **New agreement** there.
- The Fernhill contract, its `/try` copy and the signed sample now number Signatures as section 4. The regenerated certificate matches the new files.

- The 4 Dec performance stage reduced signing-link time to visible consent from 2,886 to 1,042 ms on a small PDF and from 2,353 to 968 ms on the 17.9 MB fixture. Five field moves through Review fell from 10,698 to 2,503 ms and from 13,635 to 2,367 ms. These are paired local lab measurements.
- The signed PDF stream now stays open through the final access check. The browser harness records PDF byte counts and renderer errors when signing previews fail.
- Workspace member removal preserves agreements, templates, library documents and their provenance. Admins retain access and can take over waiting agreements.
- The contact and security mailboxes were verified on 8 Dec 2026.
- The certificate names a drawn signer consistently with the name recorded at Finish.
- Public legal and signing copy was aligned with Google sign-in, data residency, colleague signing and the certificate's recorded timestamp source.
- Landing pictures bypass identity middleware. The public demo uses document navigation when leaving its own CSP. It prepares the visitor's marked copy in the browser and labels the static certificate separately.
- [Audit summaries](audits/README.md) record other resolved findings.
