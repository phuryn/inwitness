# Permissions

Current implementation, 8 Dec 2026.

`SessionVerifier` in `src/lib/auth/session.ts` verifies the Clerk active organization and user. The active claim identifies where the member is acting. `resolveAgreement` and `resolveDocument` find the resource's tenant and `requireWorkspaceAccess` confirms it and the permission. `requireSigner` uses the independent invitation hash and agreement state. No Clerk role is stored in Postgres. The theme cookie stores a choice that differs from the device palette, with path `/`, `SameSite=Lax` and one year of persistence. Choosing the device palette clears it. Clerk supplies the session cookies and client activity marker.

## Capability matrix

Member columns describe access to the target workspace. Each member can use their own workspace with the permissions of their active role. The invited signer has the intended invitation URL. The signed-out visitor has no bearer grant. A copy recipient's download permission comes from their email grant.

| Capability | Admin `org:admin` | Member `org:member` | Other workspace member | Invited signer | Signed-out visitor |
|---|---|---|---|---|---|
| Open `/agreements` and read list and counts | `agreements:read`, own and eligible waiting | Same | Own workspace only | Sign-in for the member page | Sign-in with return path |
| Open Everyone | `agreements:read_all`, all sent agreements in the active workspace | Page 404, list API 403 | Own workspace only | Sign-in for the member page | Sign-in with return path |
| Open agreement detail and see evidence | `agreements:read` for own agreements. `agreements:read_all` for read-only access to all sent agreements in the workspace | Own or an eligible waiting agreement with their member assignment or unbound verified address | 404 for this workspace | Sign-in for the member page | Sign-in for the member page |
| Upload and read frozen PDF | `documents:write` for upload. `documents:read` for uploads and own agreements, plus `agreements:read_all` for the workspace's sent PDFs | `documents:write` for upload. `documents:read` for uploads, own agreements and eligible waiting PDFs | 404 for this workspace | Only their invitation PDF | Member API requires session |
| Read Library folders, documents and files | `documents:read` in the active workspace. Filed sent agreements and library history use `agreements:read_all` | `documents:read` in the active workspace. Filed agreements and sent links follow personal agreement visibility | 404 for foreign folder, document and file IDs | Sign-in for the member page | 404 on the file route |
| Upload, replace, rename, move or delete a library document. Create, rename, move or delete an empty folder | `documents:write` in the active workspace | Same | 404 for foreign IDs, including move destinations | No access through a grant | No access |
| List, read or use a template and stream its prepared PDF | `documents:read` in the active workspace, plus `agreements:write` to create the draft | Same | 404 for foreign template, file and replacement IDs | No access to templates | 404 on the file route |
| Create, edit, rename, move or delete a PDF template | `documents:write` to create. Admin can edit or delete any workspace PDF template. Save from an agreement requires its sender. | `documents:write` to create. An author can edit or delete their PDF templates. Save from an agreement requires its sender. | 404 for foreign templates and file or folder sources | No access | Sign-in to create |
| View, download or use a Markdown template on the web | `documents:read` in the active workspace to view the detail and preview PDF or download the latest source. Also `agreements:write` to use it. | Same | 404 for foreign or missing template IDs | No access | 404 on detail, Use, file and source routes |
| Delete a Markdown template on the web | `documents:write` and workspace admin | `documents:write` and template author | 404 for foreign or missing template IDs, or deletion by another member | No access | No access |
| Save, read or use a Markdown template through MCP | `documents:write` to create or save versions of any workspace template. `documents:read` and `agreements:write` to read source or use a template. Live `agreements:send` admits the call. | Same, with new versions limited to the template author. | `template_not_found` for foreign or missing templates, and saves by members who cannot edit the template | No access | OAuth required |
| Start a draft from a library document or move an agreement | `agreements:write` and library read access to copy a source document. The current sender can move their filed agreement | Same | 404 for foreign IDs | No access through a grant | No access |
| Open wizard and edit or send a draft | `agreements:write`, `agreements:send`, sender-owned | Same | 404 for this draft | Sign-in | Sign-in |
| Open an agent's agreement preview or load its PDF | `agreements:read` in the active workspace and creator of the render. The page shows an unavailable notice after expiry or Send. | Same. Another member of the workspace receives 404. | 404 | Sign-in for the page and 404 for the PDF | Sign-in for the page and 404 for the PDF |
| Connect to `/mcp` and use its tools | Clerk OAuth for the selected workspace and live `agreements:send`. Recent agreements use personal visibility. Agreement detail and templates use the same permissions as the app. Active renders can be used by any admitted workspace member. | Same admission rule. Agreement detail is limited to own and eligible waiting agreements. | Foreign render IDs receive the same refusal as expired or missing renders. Foreign agreement and template IDs return not found. | No access through a grant | 401 and OAuth discovery challenge |
| Member signing and saved style | `agreements:write`, assigned member signer and eligible turn. Saving a style requires a same-origin request and the active workspace ID | Same | 404 for this agreement | Sign-in for the member page | Sign-in for the member page |
| Invitation signing and closed notice | Bearer token and eligible turn determine access | Same | Same | Own PDF, consent, values, style and Finish on their turn. Plain notice for early or closed links | 404 without a valid token |
| Decline with a reason | Assigned unsigned member signer on their turn with `agreements:write` | Same | 404 for member signing in this workspace | Own unsigned invitation on their turn | 404 without a valid token |
| Take over as sender | `agreements:take_over` on another workspace member's sent agreement while the signing window is open | No capability | 404 for foreign agreements | No access | No access |
| Void a waiting agreement | Current sender with `agreements:write` before the last Finish records completion intent | Same | 404 | No access through a grant | No access |
| Copy and edit a declined, voided, expired or completed agreement | Current sender with `agreements:write` and `documents:write` | Same | 404 | No access through a grant | No access |
| Remind now, update schedule, or correct an unsigned signer | Current sender with `agreements:send` while the signing window is open | Same | 404 | No access | No access |
| Signed PDF, certificate and combined PDF | `agreements:read` on a visible completed agreement or valid download grant | Same | Member endpoint returns 404. A valid grant works independently | 15-minute Finish grant for the last finisher or 90-day completion email grant for each recipient | 404 without a valid grant |
| Original file as uploaded | `agreements:read` on a visible completed agreement with the retained original | Same | 404 | No access through a grant | 404 |
| Send a copy | Current sender of a completed non-sample agreement with a certificate | Same | 404 | No access through a grant | No access |
| Read development mailbox in mailbox mode | `agreements:read`, own sent receipts and own usage notices | `agreements:read`, own sent receipts | Own receipts only | Sign-in | Sign-in |
| Manage name, logo and members through Clerk | `organization:manage` for app shortcuts. Clerk enforces the active organization role in its modal | Clerk governs its modal | Own organization role only | Sign-in | Sign-in |
| Read Usage and limits and read or save Company details | `organization:manage` in the active workspace, checked again by each action | Refused | Refused for the foreign workspace | Sign-in | Sign-in |
| Send a practice agreement | `agreements:send`, `agreements:write` and `documents:write`. The current member's verified address is the sole signer. Send enforces a shared three-sample limit per local calendar day | Same | Active workspace only | Sign-in | Sign-in |

Copy recipients cannot open or act on the agreement by being copied. Their completion email includes the Signed PDF and certificate or a scoped grant for those two files and the combined download. The grant authorizes read-only downloads for its agreement and expires after 90 days. The public signing explanation requires no session and exposes the configured public certificate’s fingerprint. Agreements completed before P2 stage 3 expose their Signed PDF only. Unknown Clerk roles receive no app permissions. UI controls use capability booleans from `src/lib/auth/permissions.ts` where roles differ. The app uses Clerk's organization modal and leaves its default controls intact under D11 and D14.

## Database posture and future capabilities

New colleague assignments require a verified address and a membership in the sender's active Clerk organization at Send. They sign through their bound member ID with an active session in that workspace. Both signing routes verify turn eligibility before exposing the signing PDF, and the database checks it again under the agreement lock on signing mutations.

The member signing action supplies the resolved signing name and email to the server-only Finish function. The stored identity remains part of the agreement evidence after membership ends. Current access still requires the applicable member permission or download grant.

Every `public` table has RLS with zero policies. The browser roles and PUBLIC have no grants on the app's tables or functions. The server credential bypasses RLS, so app guards, SQL predicates and composite keys enforce tenant scope. The catalog integration suite checks grants, RLS, the private bucket and actual Data API refusals.

Sign-up totals are operator data without workspace or member identifiers. Only the server role can select, insert or update `signup_source_counts`. The workspace provisioning RPC increments a total in the same transaction as the first recorded workspace creation. Members and agents have no endpoint for reading or changing the totals.

The app server holds no direct `DELETE` grant on agreements or documents. The two erasure RPCs are the app's delete paths for those records and enforce their rules inside the database transaction. These erasure and report functions run as security definer.

| Security definer function | Why it runs with the owner's privileges |
|---|---|
| `erase_agreement` | Deletes the agreement and its unshared documents, records retained usage and inserts a cleanup job. It checks workspace membership, sender or admin authority, agreement state and confirmation before deleting. |
| `begin_workspace_erasure` | Deletes workspace records and queues Storage and Clerk cleanup. It verifies the admin role supplied by the app, confirms the member and Clerk organization match the workspace, and checks for a current final export and any completion already in progress. It preserves the review timestamp on retained reports while clearing their agreement title, sender and send time. |
| `record_workspace_final_export` | Writes the export record without granting the app server direct write access to the export table. It checks that the export fingerprint matches the workspace's completed agreements. The app calls it for the verified admin when the export stream finishes. |
| `record_abuse_report` | Inserts a report and its outbox receipt in one transaction without granting the app server direct write access to the reports table. It resolves the sent agreement inside the function and queues only the first report of each reason for that agreement. The app verifies the report link before calling it. |

The catalog integration suite pins the exact signatures of the security definer functions and checks that browser roles cannot call them.

Folders and library documents are shared with workspace members. Opening a folder uses the agreement read capability and the caller's sender and signer scope. An admin can see all filed sent agreements. Members see their personal selection, and drafts belong to their sender. Library upload tickets bind the workspace, member, file and requested destination or replacement version. The browser can upload only to that staging path. Library file downloads recheck the active workspace and document on every request.

After checking source access, a member operation that creates a document copy uses the same workspace upload and storage admission as a fresh upload. This covers Library and template drafts, copies of closed agreements, new template files and new PDFs populated with sender values at Send. Finalizing an admitted Word upload uses the existing admission.

Takeover checks the admin capability in the active Clerk session and passes that verified role to the server-only RPC. The RPC checks the member and agreement workspace, the sender shown in the confirmation, and the signing state under the agreement lock. Sender rights follow the current sender. The previous sender retains access through any independent signer or copy recipient assignment and through their active Clerk role. A document uploaded by the previous sender follows the agreement's read check. Clerk membership removal leaves the app member row as an identity reference for agreements, uploads, templates and evidence.

Markdown versions use deny-all RLS for browser roles. The version-save RPC checks the scoped member and template, receives the admin capability from the live authorization check, and takes the workspace lock before the template lock. A new save records one daily upload start in the version transaction. The workspace lock also protects the limit of 500 Markdown templates. Deleting a template or closing its workspace cascades to its source versions.

A template PDF URL can be shared with another member who can read the template. The file route validates the render's workspace, expiry and intent for that template's current version and print stylesheet. Preview creation checks the storage allowance and render budget. Agents have no template delete tool.

`canEditTemplate` in the permission module checks the workspace and the author or admin capability. The template data reader applies it for editing, and edit and delete read through that check before writing. File serving and Use check membership and fetch by active workspace and template ID. A default person supplies contact details for an agreement draft. The normal Send still binds verified workspace identities and issues personal invitations under the existing rules.

Decline reasons are visible to the sender in detail, activity and the list. A valid agreement link reveals the closed notice when the agreement is declined, voided or expired. A revoked signer link reveals only that it was replaced. Held signers are ineligible for reminders. Corrected signers consent again, and the new address is matched to a verified member of the same workspace when possible.

An invited colleague can read the agreement list entry, detail and frozen PDF while the agreement is waiting and its deadline is still open. For an ordered agreement, the colleague must already have signed or all earlier signers must have signed. The sender and workspace admin keep their own read permissions.

The schedule route authenticates its own bearer. The Postmark webhook authenticates a dedicated header and uses the matching invitation receipt to determine the workspace, agreement and signer. Request bodies carry no authority to select a workspace.

Release 1 is free. Send checks the active workspace's quota inside the database transaction. Administrators can see separate daily and monthly counters in Clerk's organization window. The first-run page shows members the effective allowance and the shared monthly count. Database operators manage the defaults and overrides. Company address and number are optional workspace data published to the agreement's signers and included in the certificate delivered to participants. Clerk supplies the name and logo.

Personal account erasure is handled manually under D13. Workspace admins use the organization closure flow.


## Erasure and abuse

| Action | Who can do it | Scope |
|---|---|---|
| Delete an unsent draft | The sender | The current workspace and draft. An admin needs to be the sender. |
| Delete a closed agreement | Its sender or a workspace admin | Completed, declined, voided or expired. The server requires confirmation. A waiting agreement must be voided first. |
| Export all completed agreements and close the organization | An admin of the active Clerk organization | The download requires same-origin Fetch Metadata. The server verifies a final export for that admin and workspace before committing closure. A sending pause prevents closure. Both actions reject a different workspace. Clerk's built-in organization and account deletion stay off under D13. |
| Report a signing email | Whoever holds its report link | A report credential authorizes a reason for one agreement, including for 90 days after workspace closure. It grants no access to the agreement or signing. |
| Review reports, pause or restore sending | Database operator | Reports from closed workspaces remain available with their review timestamps for 90 days. The pause blocks new sends, corrections, reminders, void notices, schedule extensions, invitation retries, new copy requests and workspace closure. Queued invitations and copy-recipient completion mail wait for sending to resume. Signing and completion mail to signers can continue. [Integrations](integrations.md#operator-abuse-queue) |
