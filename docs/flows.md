# Flows

Current implementation, 5 Dec 2026.

## Member sign-up and sign-in

An unauthenticated visitor follows the Clerk component. A visit to `/agreements` carries a return path to `/sign-in`. The development instance creates a first organization during sign-up. `SessionVerifier` verifies the active organization and creates the workspace and member rows idempotently. A pending session receives the organization notice. Sign-out returns to `/`.

## First run, usage and company details

1. The workspace home welcomes members until anyone in the workspace sends a real agreement. **Send a document** starts the usual wizard. **Send a sample to yourself** sends a signing link only to the current member’s verified address. The practice agreement appears with a **Sample** tag and uses normal consent, Finish, sealing and completion delivery to that member. The organization can send up to three new samples per day, resetting at midnight in its time zone. The refusal gives the reset time. Deleting a sample preserves its usage for that day. Samples are excluded from the regular sending allowance and have no **Send a copy** action.
2. The checklist reads the current logo, whether a colleague has been invited or joined, and whether the shared Library has a document. The optional company address and number can be added under **Company details** in Clerk's organization window. **General** owns the name and logo, and **Members** handles invitations.
3. **Usage and limits** in the same window shows admins both workspace-wide counters, effective limits and reset times. The default allowance is 50 sends per day and 500 per calendar month. The windows start at local midnight and on the first of each month in the workspace time zone. New sends also share a default budget of 250 distinct external recipient addresses per UTC day. At a limit, Send shows the reset time and leaves the agreement in **Drafts**. Agreements already sent continue through reminders, signing and completion. An operator sending pause stops reminders, schedule extensions, invitation retries and new completed-copy requests.

## Team invitations and sender takeover

1. An admin opens **Members** in Clerk's organization window and invites a colleague. The colleague accepts Clerk's invitation and signs up or signs in. `/agreements` uses the inviting organization when Clerk activates it. The colleague has the member role and can send agreements and use the shared Library and templates.
2. The admin opens **Everyone** in the rail or phone drawer. Sent agreements appear newest first with their sender names. Opening a row shows the people, activity, evidence and available downloads. An admin also sees filed sent agreements in Library folders. Members continue to see their own work and the waiting agreements they are assigned to sign.
3. On someone else's in-progress agreement, **Take over as sender** explains the change of sender, email recipient and available actions. Confirming transfers sender responsibility. Activity records both people. The completion certificate credits the original sender in **Sent by** and dates each takeover under **How this was signed**. Existing signer and copy recipient assignments stay with their holders. The original sender signs under their own identity if they remain an assigned signer.
4. The new sender can manage the waiting agreement and copy it when it closes. Later signer updates, declines, bounces and completion notices use the new sender. Removing a member in Clerk keeps the workspace's documents, templates and agreements. Personal links and signer assignments stay with the agreement. A Clerk-bound signer signs with an active session in the agreement's workspace.

## j-first-send · Send a PDF and receive completion

1. The member opens the wizard. Upload binds the verified workspace before reading bytes, enforces 18 MB and freezes the signing PDF. A Word upload with no Gotenberg URL offers PDF instead. Storage keeps the PDF or Word file as uploaded beside the frozen PDF.
2. The sender saves people and PDF-point field geometry. **Place it** uses the signer’s name in the PDF when it finds an anchor. Otherwise it puts the signature in a free spot on the last page and shows the drag hint. If the last page has no room, the editor asks the sender to make space or choose another page. On template drafts, Fields shows sender values as labelled, read-only outlines, and new signer fields placed automatically look for free space. A signer field that would cover a sender value is refused with both labels in the message. The editor saves the latest placement after a 400 ms pause, with one save in flight. Revisions reject stale writes. The wizard saves pending edits before leaving. Foreign and missing draft URLs return the same 404.
3. Send resolves the sender, validates the current revision, printable values, PDF hash and page bounds, then calls `send_agreement`. The transaction takes the workspace quota lock before reading current usage and claiming a slot. It freezes the draft, creates hashes, records evidence and queues invitations.
4. The sender sees the agreement title in the first HTML with the Sent confirmation when applicable. Counts load independently. In development the sender opens the invitation in `/dev/mailbox`; it lists only their own receipts.
5. The signer completes the steps in **j-phone**. Each eligible recipient receives the Signed PDF and certificate as attachments, or separate 90-day links when the message would exceed 10 MB. The sender’s detail, signer’s Done screen and email grants offer identical bytes for each completed file.

## j-phone · Review and sign with a personal link

1. The browser presents the invitation token. The app hashes it and checks the agreement is waiting and the signer can act. An early visit shows **Not your turn yet** and names the unsigned predecessors. An active visit renders consent in the first HTML and shows the organization's identity in the header. The browser records opening and starts loading the authorized frozen PDF in parallel. Unknown links give 404.
2. The signer can agree while the width-fitted PDF loads. The bottom bar shows **Next · {current} of {total}** and opens the next unfilled required field once its PDF page renders. The same primary button becomes **Finish** when required fields are filled. Optional fields remain available on the document. The hint says **1 required field left.** or **{count} required fields left.** A status region announces button label changes. Opening and versioned consent are append-only events. A save updates the document and **Your fields** under the current signer's scope and draft revision, with the context of the change. Reopening restores the draft and revision.
   - On desktop, activating Company, Job title, Date or Text opens an input in the PDF field. Its label includes the field name and whether it is required. Enter and **Next** save and advance. Tab follows the page order and saves on blur. Escape restores the last saved value and returns focus to the PDF field.
   - On phones up to 768 px, the PDF keeps the selected field in view while a labelled sheet holds the input and the same **Next** action above the keyboard. The sheet stays open across consecutive text-entry fields. It closes when Next advances to an adoption or checkbox field, or when the guide has no remaining field. Close and blur save changes. A failed save keeps the typed value and shows the reason. Date keeps its native control and ISO save format.
   - **Adopt your signature** opens on **Draw**. A signed-in member who already saved a typed style opens on **Type** with that style selected when it covers the current name and initials. Draw accepts mouse, touch and pen. A smaller pad appears when the signer has initials fields. Clear empties its pad. The **Adopt and sign** button becomes available when both assigned marks are ready.
   - **Type** previews the name and initials and fits them to the preview. **Change style** cycles through the handwriting fonts that cover both. Legacy saved styles remain available to their owners. Adopt fills this signer’s signature and initials fields. Finish commits the signature and the other field values.
3. Finish validates consent and required values and commits them under the agreement lock along with the field evidence. The last finish seals and publishes the Signed PDF, records completion and returns a 15-minute download grant. The stamper searches for free space for the dated marks and page footer around signer fields and sender values. If none fits, it places the mark at its preferred position within the page at the smallest size, even if it overlaps a field. After the response the worker seals the separate certificate and delivers the copies. The drain recovers either publication if interrupted.
4. As soon as they finish signing, an outside signer sees **Send a document free** on Done while the agreement is waiting or completed. The in-app signer sees **Back to agreements**. Once everyone has signed, Done shows the available downloads and says **Lost this page? Open your completion email for a copy.**
5. Reopening a completed, declined, voided, expired or replaced invitation shows its closed notice. The PDF endpoint returns 404 for a completed invitation and 410 for a decline, void, expiry or replacement. A completion email grant opens the three completed files for 90 days from its issue, while the agreement exists. The first request for the combined PDF publishes it. The agreement remains until an authorized member deletes it or an admin closes the organization, which also ends link access.

## Decline, void and send a replacement

1. An unsigned signer on their turn chooses **Decline to sign** from the signing menu and enters a reason up to 500 characters. This works from a personal invitation or the member signing page. The agreement closes and the sender sees the reason in the agreement and their email. Other signers see who declined when they open their links.
2. The sender can **Void** a waiting agreement with a reason up to 500 characters. Signers who were invited and the designated copy recipients receive the reason by email. Held invitations stop. The sender can start a new draft immediately using the checkbox in the void dialog.
3. Closure preserves committed signatures in the agreement record. A concurrent final Finish and a closure serialize on the same agreement row. If closure wins, Finish is refused. If the last Finish records completion intent first, publication proceeds and closure is refused.
4. The sender can use **Copy and edit** on a declined, voided, expired or completed agreement. The new draft carries the title, people, signing order and field placements. An agreement made from a template copies its own base PDF and sender values, even after the template is deleted. In Review, **Change values** edits those values before Send writes them into the new PDF. Other agreements copy the original frozen PDF. On a replacement PDF, Documents & people lists removed fields whose pages are missing or whose rectangles no longer fit. The invitations for a replacement of a declined, voided or expired agreement give the source title and reference.
5. A saved draft appears in **All** with a **Draft** tag and **Not sent yet** in the desktop Sent column. Both **Open** and the draft’s agreement URL take its sender to Documents & people.

## Remind, extend the deadline and correct an address

1. In Review, choose a signing deadline from 1 to 365 days after sending. It defaults to 30. Each day is an elapsed 24 hours, including across daylight-saving changes. Choose the interval for automatic reminders. It defaults to every three days and accepts zero to turn reminders off.
2. The agreement and list show the deadline in the viewer's workspace time zone, with the zone label. The sender can extend it and edit the reminder interval while signing is open. **Waiting for others** has a **Deadline within 7 days** filter.
3. Use **Remind now** beside a current unsigned signer with a delivered invitation. After queuing it, the row shows when the next manual reminder is available. Automatic and manual reminders both reuse the existing link. If Postmark acceptance is unconfirmed for the current ordered turn, the signer’s row shows **Invitation delivery unconfirmed** and **Remind now** queues the invitation itself.
4. **Email bounced** appears on the agreement and in the agreement list. Open **Correct email**, edit the name or address and choose **Save and resend**. A name, email or initials value that cannot be printed in its frozen field keeps the dialog open with instructions to resize the field using **Copy and edit**. The current identity and invitation stay in place. A valid replacement invitation goes out on that signer's turn. A signer who already signed keeps their identity on the agreement. Each signer can be corrected three times. The organization gets as many corrections each local day as its daily send limit, counted separately from sends. At the signer limit, void the agreement and send a new one. At the daily limit, you can also try again tomorrow.
5. At the deadline the signing link shows the local expiry date and time with a zone label. Member signing uses the workspace zone and personal links use the browser zone. The schedule pass records the closure and queues a sender email with signature progress. The sender can start again from **Copy and edit**.

## j-self · Sign as the only signer

The sender leaves themselves as the only signer and places a signature. Review offers **Sign now** and a first-use style dialog. Send navigates to the member signing page. The signed-in member must match the agreement's stored member signer. With order off, ordinary self-signing opens directly in the app. A practice send also emails an invitation for use on another device. After Finish, Done and the sender’s completion email offer the Signed PDF and certificate.

The certificate draws the signature and any initials committed at Finish in the signer's adopted style. The committed signature text is also the signer heading and the signer name in the PDF seal properties, even if the signer has since renamed their Clerk account. A signer without a committed signature value uses their current display name.

## j-send-order · Sign in sequence or any order

1. **Sign in order** starts off. Turn it on in Documents & people to number the signer rows and move yourself last. Drag a row by its handle or focus the handle and use the Up or Down arrow. Review shows the saved sequence. Copy recipients receive the completed files in either mode.
2. With order on, only the first invitation can be delivered at Send. Every Finish releases the next invitation as part of the signature transaction. The agreement and list show whose turn it is. Later signers see earlier signers’ committed signatures and initials on the PDF. The sender can see these marks in the agreement’s **Preview** while signatures are still pending. With order off, the invited signers can act at once and the sender can sign in the app.
3. If an address matches a verified email on a member of the sender's organization, the member's email opens the signed-in signing page and links to **Needs my signature**. In an ordered agreement it enters that view on their turn. Outside signers use their personal email link.
4. An invited signature before the last signature queues a progress email for the sender. The sender's own and final signatures skip progress mail. Completion happens when all signers finish. The order recorded at Send appears in activity and on the certificate.

## Authorization and delivery paths

- Agreement pages check the active workspace and sender, signer or organization admin visibility. The API also checks the active workspace header for lists, detail and documents. A valid invitation remains scoped to its signer even when opened in a browser with a Clerk session.
- The app attempts invitations after Send and delivers agreement updates after Finish. The event and receipt survive process interruption. See [Email](emails.md) for lease and retry rules and [Integrations](integrations.md) for the provider switches.
- A member with detail access can see the agreement reference, who signed or received a copy, the PDF fingerprints and the latest activity. The activity groups each signer's field edits while the evidence retains the individual field events.

## Send a copy of a completed agreement

From the agreement page, **Send a copy** takes an email address and optional name. It queues the canonical Signed PDF and the existing certificate with the same attachment-or-link rule as completion. The activity records which member requested it and the destination, followed by handover when delivery succeeds. The cap is 20 copy requests per agreement per workspace calendar day. A sending pause also blocks new copy requests. Older completed agreements offer their Signed PDF and a note about certificate availability.

## Library, folders and Drafts

1. Open Library from the rail or the phone menu. Create a folder from the current location. Open it and use New folder again to nest another folder. Each folder's actions include Rename, Move to another folder and Delete folder. To delete a folder, move out its child folders, documents and agreements first.
2. Upload a PDF or Word file from the folder. It appears as a document. Open the prepared PDF from the row title, or open its actions for Download, Upload a new version, Rename, Move or Delete document. Sent counts and links show the agreements the member can read. The count excludes unsent drafts.
3. Use Send for signature on the document. Documents & people opens with an independent copy. Save the agreement in defaults to the document's folder. Change can pick another folder or the Library root. A fresh upload started from a folder defaults to that folder. Send verifies the fingerprint of the agreement's copy.
4. The resulting agreement appears in its folder and in the applicable agreement views across folders. Its sender can change the folder with Move on the agreement detail. The library file is available to send again. It can be deleted while the agreements and their files remain available.

## Templates

1. Open Templates under Files in the rail or the phone menu. All shows the workspace’s templates from every folder. Mine limits the list to templates you authored. A Library folder also lists its templates beside documents and agreements.
2. Choose New template and upload a PDF or Word file, or select a Library document. Use Save as template on an agreement you sent to copy its document and placed fields. The sender supplies role names and can explicitly add default people. Give each signer role a signature field. Use the Sender-filled text field for agreement-specific values.
3. Enter the document language and choose where the template is kept. Save agreements in starts in that folder and can point to any workspace folder or the Library root. The author or an admin can reopen settings to rename, move, edit roles and fields, change the destination, or delete the template.
4. Choose Use. Enter a person for each role or keep the default, enter the values and check Save the agreement in. Change applies to this draft. Swap the file to keep fields on the same page number wherever the PDF-point rectangle fits. The notice lists each field that fell off. Place a new signature field if the swap removed one required by a role.
5. Continue creates a new agreement draft and opens the ordinary three-step **New agreement** wizard at **Review and send**. If the file swap removed a required signature, Continue opens **Fields** first. On Review, **Back** opens **Fields** for the same draft. Use **Change values** on Review's **Values** card to edit sender values.
6. Send checks that no signer field covers a sender value on its page. It writes the values into the agreement PDF and fingerprints the populated file. Signers see the values on the page. A successful Send adds one use to the template, and the agreement opens in its selected folder and relevant agreement view.
7. Open Drafts from the rail or phone menu. Save draft in Documents & people and Copy and edit both create entries that Open resumes. The mobile quick views are Needs my signature, Waiting and Completed. The drawer provides Drafts, All and the Library tree.


## Public front door and legal pages

1. Open the public homepage for the shared sending allowance in **Pricing**, a sample certificate and **How signing works**. The header's member-home button uses Clerk's activity cookie for its label. The public page stays in place whether the visitor is signed in or signed out.
2. **Try signing yourself** opens `/try`, the fictional Fernhill agreement. Agree to sign electronically, enter the company, draw or type the signature and choose **Finish**. The demo keeps the entries in page memory and offers the static sample signed PDF and certificate on completion.
3. **Start free** opens the Clerk sign-up form. Its footer links to Privacy policy, Terms, Data processing agreement, Sub-processors and Status. The public footer shows the full Product, Help and Legal map. The signed-in footer links to Guides, Support, Status, Privacy policy and Terms, all in new tabs. The signer footer links to Privacy policy and Terms.
4. Open `/guides` to browse member help by task. **How to send an agreement for signature** opens `/guides/send-an-agreement-for-signature` and follows the sender wizard from upload through review. The **Guides** link returns to the index.

## Delete an agreement or close the organization

1. A sender can open a draft in Documents & people and choose **Delete draft**. A sender or workspace admin can open a closed agreement and confirm **Delete agreement**. The notice covers copies already received and keeping the documents before the download links expire. The sender must void a waiting agreement before deleting it.
2. From Agreements, an admin opens **Organization settings** and selects **Close the organization** in Clerk's window. **Download final export** downloads one ZIP with a signed PDF and certificate for each completed agreement. Save it before confirming closure. If completions changed after export, download the current archive before closing.
3. Closure erases workspace records and files and deletes the Clerk organization. Signing links on agreements in progress stop working, and their signers receive no closure email. Clerk accounts can still belong to other organizations. The private scheduler resumes incomplete file or Clerk cleanup. Supabase backup copies age out independently.

## Report a signing email

1. Open **Report this email** from an invitation or reminder. Choose a reason and submit. The receipt confirms submission without requiring a member session or reporter details.
2. An operator reviews the queued report and can pause sending with a reason. During the pause, Send, **Save and resend** and **Send a copy** show the support address. Send preserves the draft. Existing invitations, reminders, signatures and completion deliveries continue.

## Connecting an AI client

Open Inwitness in the workspace once, then add `https://inwitness.app/mcp` as a custom MCP server. Sign in through Clerk and select the workspace. A member can find recent personal agreements, check signing progress, list templates, or send an agreement from a template. A send uses the template's signing order, destination and fields, and counts toward the usual workspace allowances. Reuse the same request ID to retry a send. See the [MCP contract](mcp.md).
