# Inwitness in the ChatGPT plugin directory

**9 Dec 2026. Package built, not submitted.** The ZIP is missing the owner’s production walkthrough video. The tool metadata and privacy notice in this change must be on production before the directory scan.

| Listing field | Value |
| --- | --- |
| Name and version | Inwitness (`inwitness`), 1.0.0 |
| Subtitle | Send and track agreements |
| Publisher | HURYN Sp. z o.o. |
| Category and capabilities | Productivity, Read and Write |
| Availability and commerce | Everywhere, with commerce disabled |
| Links | [Website](https://inwitness.app), [Support](https://inwitness.app/support), [Privacy](https://inwitness.app/privacy), [Terms](https://inwitness.app/terms) |
| Server | `https://inwitness.app/mcp`, Streamable HTTP, Clerk OAuth via CIMD with DCR available through discovery |
| Assets | `#2447C2` and `#8EA6F4`. 512 px signature mark and 1024 px square logo from the brand SVGs. |

The [manifest](../chatgpt-plugin/plugin.json) holds the full listing copy, starter prompts, review cases and release notes. The [tool annotations and justifications](mcp.md#tool-annotations) match the served metadata.

## Reviewer account

Use a dedicated production email-and-password account with permission to send in an isolated test workspace. Seed a recent waiting agreement named **Review Services Agreement** with known signing progress. Keep it visible to the reviewer. Seed **Review Services Template** with two signer roles, **Client** and **Provider**, and a sender-filled field named **Project**. The two test mailboxes in the send case are controlled by Inwitness. Leave enough sending allowance for the walkthrough, review and retries. Verify from a fresh browser on another network that password sign-in succeeds without a new-device email code, MFA, magic link or private network.

Keep the account available for later reviews. Enter the credentials, login URL, workspace name and sign-in instructions in **Review details**. Keep credentials out of the repository and ZIP.

## Owner steps

1. Promote the tool and privacy changes to production. In a production custom connection, use **Refresh** and run the review cases with the test account. Confirm that the four listing links open and the publisher matches. Record which tools ran and when. If running the routing eval, supply `INWITNESS_MCP_URL` and `INWITNESS_MCP_BEARER_TOKEN` in the command environment and run `node evals/chatgpt-plugin/run.mjs`. For an npm CLI installed under a nondefault Windows prefix, `CODEX_JS` can point to its JavaScript entry.
2. Record the walkthrough against production, covering all five positive cases, one negative, the confirmation and the recipient experience across the supported surfaces. On ChatGPT web use the custom connection. Use a local plugin install for pre-approval desktop and Codex checks. Host the video at an HTTPS URL the reviewer can open without signing in. Add the URL as `review.demo_recording_url` under `extensions["com.openai"]`, run `node scripts/build-chatgpt-plugin.mjs`, and run the skill's `check_package.py chatgpt-plugin --zip chatgpt-plugin.zip` again.
3. Use a global-residency OpenAI project with Apps Management access. Verify the business under organization **General** settings. On the [Plugins page](https://platform.openai.com/plugins), choose **Upload new or existing plugin**, select HURYN Sp. z o.o. as **Developer identity**, then **Upload plugin**. In **Metadata & Skills**, wait for the scans. Use **Copy issues** and **Upload plugin to fix issues** if required.
4. Open **MCPs** and check **Authentication** shows OAuth for the intended URL before pressing **Connect**. Copy the challenge into the web service's `OPENAI_APPS_CHALLENGE` and deploy. Verify that the challenge URL serves the exact value, then complete **Connect** and sign in with the reviewer account. Scan the tools. Use **Rescan** under **MCPs** → **Issues** after any further deployment.
5. In **Metadata & Skills** → **Review information** → **Review details**, enter the test account details and check that the imported five positive and three negative cases, video and release notes are current. Confirm the latest scan has cleared required findings, choose **Submit for review** and complete the policy attestations. Track **Review status**. After approval, choose **Publish plugin**.

Review checks cover the OAuth connection, routing and confirmations, data minimization, privacy field disclosures, annotations and publisher identity. After publication, OpenAI rescans the hosted server. Rescan after changes to the tool contract and upload a versioned ZIP for package changes. Review guidance and labels were taken from the MCP server skill’s directory references.
