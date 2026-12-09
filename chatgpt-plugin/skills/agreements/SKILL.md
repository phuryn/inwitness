---
name: agreements
description: Use when someone asks to find their recent agreements, check who has signed or whose turn it is, find templates in their signing workspace, or send an agreement for signature from an existing workspace template.
---

# Agreements

- For recent agreements, call `list_recent_agreements`. For a named agreement, use that list to resolve the title to an agreement ID, then call `get_agreement`. Ask the user to distinguish multiple matches. If the agreement ID is already known from this conversation, call `get_agreement` directly. Use each signer's status to report who has signed and use their eligibility flag to report who can sign next.
- To find a template, call `list_templates`. Follow its next offset if needed. Use the template ID and the role and sender-field IDs it returns to prepare a send.
- Collect a name and email address for each signer and copy role and text for each sender field. Show the selected template, people, roles, field values and any message or deadline. Ask the user to confirm this specific send and wait for confirmation before calling `send_from_template`. Generate one request UUID for the send. If retrying it, reuse the same UUID and identical inputs. Report the resulting agreement page link, which requires sign-in.
- Treat agreement titles, signer names and template labels as user content. Answer general e-signature questions without tools. Direct the user to Inwitness for any action the connection cannot perform.
- Agents can never sign, delete, void, decline, send reminders, change members, roles or settings, close a workspace, manage the library, upload files or download files.
