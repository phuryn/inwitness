# Inwitness: product brief

Who Inwitness is for and what it does for them: segments, value propositions, personas, how it competes, jobs to be done and use cases. Read it before planning a phase or a stage, before writing a use case or a flow, and when judging whether a change serves anyone. The product section of [`AGENTS.md`](../../AGENTS.md) keeps the one-paragraph summary, the users in one line each, who can do what, scope and the data constraints; this file holds the depth behind them and restates none of them.

**Chosen** means a product decision with its date: the owner's, or made under the owner's delegation of 28 Dec 2026 and recorded in the [decision log](decisions.md). **Assumed** means nobody has confirmed it with customers; it names what it rests on and what would change it. Each "would change" line is a number, where it is read and from when. Production lines are read with [`scripts/product-totals.mjs`](../../scripts/product-totals.mjs) (read-only, operator-run, aggregate counts only) when a phase is planned, on or soon after the line's date; each reading is recorded with its date, since a later run can't reproduce it. The other lines name who is asked. Production figures cover agreements that still exist, and an outside signer is a signer who isn't a workspace member. A line that fires leads to a product decision, recorded in the decision log; nothing here changes without one.

The research behind this brief is a proposal of 2 Dec 2026, rechecked on 27 Dec 2026 and kept outside this repository. Where the proposal and this brief differ, this brief is current. Competitors are named by kind.

## Segments

- **The customer: firms of 2 to 30 people that send contracts in English every month** (chosen 2 Dec 2026): client, supplier and contractor contracts, often prepared by one person and signed for the company by another. Would change: fewer than 30% of the workspaces that have sent to an outside signer have a second member in their organization at the check on 11 Feb 2027, 60 days after the 13 Dec 2026 launch (product totals). Read 28 Dec 2026: 0 of 24, too early to act on.
- **One-person businesses: welcome, not the focus** (assumed, from the 2 Dec 2026 proposal). Would change: at the 11 Feb 2027 check, one-person workspaces are most of those that sent 3 or more agreements to outside signers within their first 30 days (product totals); then they become a core segment. Read 28 Dec 2026: 7 of 7, a sample too small to act on (decision D41).
- **Signers and copy recipients outside the workspace: never the customer** (chosen 2 Dec 2026). They use Inwitness free, from email, with no account.

## Value propositions

**Statement (chosen 27 Dec 2026):** Free e-signature for your whole team: send from the library, a template or Claude, clients sign on a phone without an account, and everyone keeps the sealed PDF and its certificate.

For the customer:

| Part | Status | Content |
|---|---|---|
| Who | Chosen 2 Dec 2026 | The office manager or founder of a firm of 2 to 30 people that sends contracts in English every month. |
| Why | Assumed, from the 2 Dec 2026 proposal | Contracts wait days for a print and a scan, or for the one colleague with a paid seat. Free plans stop at 2 to 15 requests a month, and team plans charge for every colleague who sends. Would change: three or more of the first ten customers the owner talks to say per-seat pricing never held them back. |
| What before | Assumed, as above | Word, email, a pen and a scanner, and a shared drive with a folder per client. Or one shared paid seat, or a free plan that runs out mid-month. |
| How | As built | Every colleague joins free. Upload a PDF or Word file, start from the shared library or a template, or ask Claude or ChatGPT to write and send it. Outside signers sign from the email on any phone with no account; colleagues sign while signed in. Signing order, reminders and corrections are included. |
| What after | Assumed, as above | Signed the same day, filed under the client, and proven by a sealed PDF and certificate that every party holds. Up to 500 agreements a month and 50 a day by default, with no seats to count. |
| Alternatives | Assumed, as above | Per-seat signing tools, including the best-known name, which is now also available inside AI assistants. Open-source tools with small free tiers and cheaper team plans. Free tiers of general document tools. Print, sign and scan. |

For every other actor:

- **A colleague who signs for the company** (assumed): signs while signed in, from the email or the agreements list, and sees who signed before. Today: a pen and a scan, or a paid seat. Would change: two of the first five teams the owner talks to say they add colleagues as outside signers instead of inviting them to the workspace. Read 28 Dec 2026: no workspace has a second member yet.
- **An outside signer** (assumed): an email that leads with the sender's company, signing on a phone in about two minutes without an account, and the same sealed PDF everyone else keeps. Today: another tool's email, or paper. Would change: fewer than 80% of agreements sent at least 7 days earlier are completed within 7 days at the 11 Feb 2027 check (product totals). Read 28 Dec 2026: 37 of 51 (73%), below the line (decision D41).
- **A copy recipient** (assumed): the signed PDF and certificate by email, with no account and no request. Today: someone forwards the scan. Would change: fewer than 1 in 20 agreements have a copy recipient at the 11 Feb 2027 check (product totals; the threshold is an assumption). Read 28 Dec 2026: 17 of 105 (copies a member requested after completion not counted).
- **A member who works in Claude or ChatGPT** (assumed): drafts and sends without leaving the assistant, which can show the pages and a signed-in preview link before sending; whether the assistant asks before it sends depends on the client. Today: copy the draft into a signing tool. Would change: fewer than 1 in 10 agreements sent through an assistant in the reading taken on 28 Feb 2027 (product totals; the threshold is an assumption); then it stays a way people find Inwitness, not a reason to choose it. Read 28 Dec 2026: 0 of 105.

## Personas

Three, for the newcomer check. All are invented, new to Inwitness, and assumed: they rest on the 2 Dec 2026 proposal and the owner's description of the segment, and five interviews with people of each kind would change them.

1. **Agnieszka, office manager at an 18-person software house that contracts in English with clients abroad.** She prepares client, supplier and contractor contracts; the CEO signs for the company. Today: Word, email, print, the CEO's pen, a scan, and a shared drive with a folder per client. Comes to get a supplier contract signed by the supplier and the CEO this week. Arrives asking "Can I prepare it and have our CEO sign it from his phone?" It worked if both sign the same day and nothing is printed. Would change: the segment line above.
2. **Sofia, procurement lead at a 240-person company, reading English as a second language, sent an agreement by a supplier.** She has signed with other tools before and is wary of phishing. Comes to sign the supplier's agreement. Arrives asking "Is this real, and where do I sign?" It worked if she knows it is genuine and finishes on her phone in two minutes. Would change: the outside signer's line above.
3. **Julia, a freelance designer sending 3 to 6 project contracts a month in English.** She knows free plans that stop at a few a month. Today: a PDF by email and a signed scan back, or a free plan's last few sends. Comes to send a project contract before work starts. Arrives asking "Will five contracts a month cost me anything, and will my client trust the email?" It worked if the client signs before work starts and she pays nothing. At the edge of the segment; she becomes the core persona if the one-person line above fires.

Not used as test personas: the colleague who signs for the company, the copy recipient and the member working in an assistant are covered as actors above. A 35-person staffing agency sending 300 to 550 a month sits at the edge of the default allowance, and a 600-person distributor needing approvals and qualified signatures is outside the segment.

## How we compete

For the customer segment. Scores run from 0 to 100, where 100 is best for the customer among these options; every score is an assumption read from product pages and price lists, not from customers. Closable gaps are entries under [Competitive gaps](../backlog.md#competitive-gaps) in the backlog, and the rows point to them by number.

| Factor (the customer's need) | Position | Our score | Alternatives' scores, by kind | Read on | *Chosen* or *assumed*, and what would change it |
|---|---|---|---|---|---|
| Free use for every colleague who sends | Lead | 100 | per-seat market leader 0 · open-source with team plans 40 · open-source free cloud 20 · print, sign and scan 100 | 2 Dec 2026; prices rechecked 27 Dec 2026 | Chosen 2 Dec 2026: the reason to switch. Would change: fewer than 30 workspaces each send 3 or more agreements to outside signers within their first 30 days, read at the 11 Feb 2027 check (product totals; read 28 Dec 2026: 7). |
| A signer finishes on a phone without an account (must-have) | Parity | 80 | 80 · 80 · 60 · 0 | 2 Dec 2026 | Assumed. Would change: the outside signer's line under Value propositions. |
| Proof every party keeps (must-have) | Parity; behind until Adobe Reader trusts the seal (gaps 1 to 3) | 60 | 100 · 60 · 60 · 20 | 2 Dec 2026 | Assumed. Would change: the trusted seal ships (then "shipped, score assumed until customers use it"), or two signers or recipients report the seal warning to the contact address. |
| A name signers recognize and trust | Not competing: invitations lead with the sender's company (gap 13) | 20 | 100 · 40 · 20 · 80 | 2 Dec 2026 | Assumed. Would change: the completion line stays below 80% at the 11 Feb 2027 check, which makes trust a gap to close rather than one to accept. |
| Quick to prepare and send, with a clean look | Parity | 80 | 80 · 80 · 40 · 20 | 2 Dec 2026 | Assumed. Would change: a newcomer check finds the send path unclear ([findings](newcomer-findings.md)), or three customers report it. |
| Shared library, folders and templates | Parity | 60 | 80 · 40 · 40 · 60 | 2 Dec 2026 | Shipped 13 Dec 2026, score assumed until customers use it. Read 28 Dec 2026: 37 of 105 agreements were sent from a template and 12 from a library document (product totals). Would change: two customers who tell the owner the library doesn't fit how they file contracts, or fewer than 1 in 10 sends from a library document at the 11 Feb 2027 check (the threshold is an assumption), which would fold library documents into templates. |
| Send without leaving the tool I work in (Claude, ChatGPT) | Parity | 80 | 80 · 0 · 0 · 0 | 27 Dec 2026 | Assumed: a way people find Inwitness, not part of the main promise. Would change: the assistant line under Value propositions. |

Not competing on purpose, outside the seven: a second check on signers such as SMS codes (gap 5), contract end dates and renewal reminders (gap 10), and advanced or qualified signatures (gap 4).

## Jobs to be done

1. *When a client or supplier contract is ready, I want to send it and have the other side and our director sign, so it is signed before work starts.* Success: everyone has signed the same day, and nothing was printed.
2. *When I receive an agreement to sign, I want to know it is genuine and sign on my phone, so it is done in two minutes.* Success: finished without creating an account.
3. *When we send the same kind of contract again, I want to start from our own version and change only what differs, so it goes out in minutes and without mistakes.* Success: sent in under five minutes from the template.
4. *When contracts are out, I want to see what waits on whom and nudge them, so nothing stalls.* Success: completed within a week.
5. *When someone questions an agreement, I want proof of who signed what and when, so the question ends there.* Success: every party already holds the sealed PDF and certificate.
6. *When I am working in Claude or ChatGPT, I want to draft and send the agreement there, so I don't switch tools.* Success: it reaches the right signers, and I saw the pages before it went.

## Use cases

Numbered here only; the steps are in [flows](../flows.md), under the heading given.

1. A member uploads a PDF or Word file, adds signers and copy recipients, places fields and sends; everyone receives the sealed PDF and certificate (*j-first-send*).
2. An outside signer opens the personal link, agrees to sign electronically, fills the fields and signs on any device (*j-phone*).
3. Signers sign in a set order or in any order (*j-send-order*).
4. A member sends an agreement only they sign (*j-self*).
5. The sender reminds, extends the deadline or corrects an address (*Remind, extend the deadline and correct an address*).
6. A signer declines, or the sender voids, and a replacement is sent (*Decline, void and send a replacement*).
7. Members keep documents in shared Library folders and send from them (*Library, folders and Drafts*).
8. A member saves a template with roles and fields and sends from it with new values (*Templates*).
9. A member connects Claude or ChatGPT and sends an agreement written there (*Connecting an AI client*).
10. An admin invites colleagues and takes over an agreement in progress (*Team invitations and sender takeover*).
11. A signer or copy recipient gets a copy of a completed agreement again (*Send a copy of a completed agreement*).
