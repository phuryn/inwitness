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
| The `/try` done screen offers a prebuilt sample, so the files don't show the signature the visitor just drew, and the sample certificate isn't stamped as a sample | `SigningExperience.tsx`, `scripts/generate-sample-pdfs.mjs` | The next sample refresh |
| The Fernhill sample, the `/try` demo copy included, jumps from section 3 to “9. Signatures” and leaves most of page 1 blank: sections 4 to 8 aren’t in `scripts/generate-sample-pdfs.mjs`. Renumber to 4, or add the missing sections and regenerate; about 30 min. | The next sample refresh, or before the demo is promoted in a film, post or listing. |
| Library's **Documents** filter shows **New agreement**, which opens a fresh upload rather than a library document (the wizard has no library picker), so the action doesn't match the view. Recommended: show no toolbar action under Documents, since **Upload** sits in the header and each row has **Send for signature**; consider plainer filter labels at the same time. About 30 min with a test. | The next small batch. |

## Resolved work

- The 4 Dec performance stage reduced signing-link time to visible consent from 2,886 to 1,042 ms on a small PDF and from 2,353 to 968 ms on the 17.9 MB fixture. Five field moves through Review fell from 10,698 to 2,503 ms and from 13,635 to 2,367 ms. These are paired local lab measurements.
- The signed PDF stream now stays open through the final access check. The browser harness records PDF byte counts and renderer errors when signing previews fail.
- Workspace member removal preserves agreements, templates, library documents and their provenance. Admins retain access and can take over waiting agreements.
- The contact and security mailboxes were verified on 8 Dec 2026.
- The certificate names a drawn signer consistently with the name recorded at Finish.
- Public legal and signing copy was aligned with Google sign-in, data residency, colleague signing and the certificate's recorded timestamp source.
- Landing pictures bypass identity middleware. The public demo uses document navigation when leaving its own CSP. It prepares the visitor's marked copy in the browser and labels the static certificate separately.
- [Audit summaries](audits/README.md) record other resolved findings.
