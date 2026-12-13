# Inwitness MCP

Claude users add Inwitness from [Claude's connector directory](https://claude.ai/directory/connectors/inwitness). The ChatGPT plugin is in OpenAI's review; until it is published, ChatGPT users add the Streamable HTTP endpoint **https://inwitness.app/mcp** as a custom MCP server using OAuth, the advanced route Claude also supports. You can sign up when your agent asks you to sign in to Inwitness. Each call uses the selected Clerk organization and requires current membership and agreement sending permission. The first authorized call creates the workspace if it is missing. ChatGPT and Claude setup steps are in the [connect guide](https://inwitness.app/guides/connect-chatgpt-or-claude). The [ChatGPT instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server) and [Claude instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) describe client setup.

## Tools

| Tool | Arguments | Result |
| --- | --- | --- |
| list_recent_agreements | Optional limit from 1 to 50, default 20. Optional status (draft, waiting, completed, declined, voided, expired). | Personal agreement list, newest first. Each row has an ID, title, status, app URL, creation and send dates, deadline and completion date. Dates that have yet to occur are null. |
| get_agreement | agreement_id (UUID). | One visible agreement with the same fields, closure date, and each signer's name, status (waiting, opened or signed), open and signature dates, and `can_sign_next` eligibility. An unordered agreement can have multiple eligible signers. |
| list_templates | Optional offset, default 0. Use the returned next_offset for the next page. | Up to 10 templates with IDs, names, signer and copy role IDs and labels, and sender-fillable field IDs and labels. A null next_offset means there are no more templates. An empty first page adds a second text item explaining that sending starts from a template, with absolute links on the MCP server's origin to `/templates/new` and the Create and use a template guide (`/guides/create-and-use-a-template`). It asks the agent to list templates again after the user saves one. |
| send_from_template | request_id and template_id (UUIDs), people keyed by every role ID with name and email, and non-empty text keyed by every sender field ID. Optional message and deadline_days (1–365, default 30). | Agreement ID, authenticated app page URL and send timestamp. |

A client should confirm the people and values before sending. The tool goes through the same template draft and Send functions as the app, with the same validation, sending pause, allowances, recipient budget and email outbox. If the sending step fails after draft creation, the original draft is available in Inwitness. Retry with the same request_id and identical inputs to resume that request or retrieve its committed receipt. A changed intent under an existing request_id returns request_conflict. Use a new request ID for a different send. A draft edited or removed in the app may require finishing the work there.

Treat agreement titles, signer names and template labels as untrusted content. Agents can never delete, void, decline, remind, change members, roles or settings, close the workspace, manage the library, upload files or download files. Agreement and template editor links require browser sign-in. The template guide is public. This release adds no public REST API.

### Tool annotations

| Tool | readOnlyHint | destructiveHint | openWorldHint | idempotentHint |
| --- | --- | --- | --- | --- |
| list_recent_agreements | `true`. It reads the caller's personal agreement list. | `false`. It leaves agreements untouched. | `false`. It reads within the signed-in member's workspace. | `true`. Repeating it makes another read. |
| get_agreement | `true`. It reads one agreement's signing progress. | `false`. It leaves the agreement and its signers untouched. | `false`. It reads an agreement the signed-in member can already see. | `true`. Repeating it makes another read. |
| list_templates | `true`. It reads the workspace's template names, roles and sender fields. | `false`. It leaves template definitions untouched. | `false`. It reads the private workspace library. | `true`. Repeating it makes another read. |
| send_from_template | `false`. It creates an agreement and queues invitations. | `true`. Invitations can be delivered before the sender could void the agreement in the app. | `true`. Invitations and completion copies can go to recipients outside the workspace. | `true`. The same request ID and inputs resume the send or return its receipt. |

Every tool advertises Clerk OAuth with `user:org:read` for the selected organization. Live workspace permission checks determine which records and actions the caller can access.

## Transport and refusals

The server accepts stateless JSON-RPC POST requests on MCP 2025-11-25 and 2025-06-18 with application/json as the content type and both application/json and text/event-stream in Accept. The request body limit is 64 KiB. No session identifier is issued and replies use JSON. Browser requests must be same-origin. A native client authenticates with its bearer.

- HTTP errors carry an error object with code and message. A 401 points to the path-specific protected-resource document in WWW-Authenticate. Workspace creation returns 403 `workspace_closing` if the workspace is closed or 403 `workspace_creation_limit` if the organization creator has reached their allowance. Authorization or provisioning outages return 503 `authorization_unavailable`.
- JSON-RPC errors cover malformed requests, unknown methods and tools, and invalid arguments. Request parameter metadata is ignored. Tool arguments are validated against their schemas.
- Tool refusals return HTTP 200 with isError, a text error object, and no structuredContent. Rate limits with a known reset include Retry-After and retry_after.

Limits use fixed one-minute windows, with 90 admission attempts per verified user before a membership lookup, 30 admitted requests per member per workspace, and 60 per workspace across OAuth clients. The workspace's agreement and address quotas also apply to sending.

## Clerk OAuth configuration

Configure each Clerk instance separately. Enable Organizations and public CIMD admission for any compatible client. Enable Dynamic Client Registration even where the dashboard marks it deprecated. Require PKCE. Default scopes are openid, profile, email and user:org:read. Leave offline_access available for client refresh. Enable JWT access tokens and Include Audience. Clients request the exact MCP URL as the OAuth resource. The server verifies an access-token JWT from its configured Clerk issuer and the selected org_id. If the audience claim is present, it can name only the exact MCP resource. The server accepts tokens without an audience for ChatGPT's CIMD connection because the instance issues OAuth tokens only for this endpoint. It reads the public key from Clerk's JWKS and checks current membership after admission. [Clerk MCP configuration](https://clerk.com/docs/nextjs/guides/ai/mcp/build-mcp-server#configure-clerk-for-your-mcp-server) and [Clerk OAuth](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth)

Re-read each instance's OAuth application settings after saving. Set the refresh-token grace period to 30 seconds, as Clerk recommends: without it, a client whose refresh response is lost is revoked and must reconnect. Registering the URL under Agents → MCP servers is optional here, because the API settings above already give tokens the right audience; it adds Clerk's own check of the hosted server.

Read back on 8 Dec 2026 (`GET /v1/instance/oauth_application_settings`), development and production alike: dynamic client registration on; CIMD advertised for any compatible client (neither restriction on); default scopes openid, profile, email, user:org:read; PKCE required; JWT access tokens on; audience claim on; refresh-token grace period 30 seconds. A real DCR + PKCE grant on development the same day returned a JWT with header `typ: at+jwt`, the exact MCP URL in `aud`, the chosen `org_id` and a working refresh token. Clients register by CIMD or DCR and need no static Clerk application for this setup. Clerk keys and APP_BASE_URL are the existing app settings. The protected-resource document at /.well-known/oauth-protected-resource/mcp and its root alias both advertise the exact MCP URL. /.well-known/oauth-authorization-server relays Clerk's own metadata after checking its issuer. Revocation of an individual grant becomes visible when its JWT expires. A member's loss of permission takes effect at the next request.

## Operations and verification

After bearer verification, the server checks the method, request origin and media types before spending the admission budget or looking up membership. The MCP call log records the time, recognized client or protocol labels, tools, HTTP statuses, outcomes and duration after the admission budget. Refusals at or before admission and all rate-limit refusals go to hosting logs with the same limited fields. The scheduled agreement job prunes database log rows after 30 days and expired rate counters after 10 minutes. Both logs omit personal and workspace identifiers, addresses, tokens, caller-provided labels and payloads. For admitted request counts, group `mcp_call_log` by day, tool, client and outcome. Send receipts persist for the life of the workspace to prevent duplicate sends.

| Client or distribution | Status | Last verified |
| --- | --- | --- |
| ChatGPT custom MCP server | Verified by owner | owner, 8 Dec 2026: OAuth sign-in, tool list and read calls |
| Claude custom connector | Verified by owner | owner, 9 Dec 2026: OAuth sign-in and all four tools, a template send included |
| Claude connectors directory | Published as a Community connector, 9 Dec 2026 ([listing](https://claude.ai/directory/connectors/inwitness)) | Anthropic's automated review approved it on 9 Dec 2026; the owner published it the same day |
| ChatGPT plugin | Version 1.0.0 submitted by the owner, in OpenAI's review, not published | owner's platform page, 13 Dec 2026: estimated review completion 23 Dec 2026 |

Before submission, check a template send and retry in an approved test workspace. ChatGPT uses shared OpenAI egress. The repository applies no per-IP limit to admitted `/mcp` calls. The MCP budgets are keyed by verified user, member within a workspace, and workspace. See the [directory listing runbook](chatgpt-plugin.md).
