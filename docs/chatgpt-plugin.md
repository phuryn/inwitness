# Inwitness in the ChatGPT plugin directory

**24 Dec 2026. Version 1.0.0 resubmitted and in review.** OpenAI rejected the first submission on 21 Dec (guideline 1.4: the reviewer account's sign-in asked for an emailed code). The reviewer account's sign-in was fixed, the MCP rescan found nothing, and the same package went back as a new draft. The ZIP includes the production walkthrough video link. For any later submission, the tool metadata and privacy notice must be on production before the directory scan.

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

Use a dedicated production email-and-password account with permission to send in an isolated test workspace. Seed a recent waiting agreement named **Review Services Agreement** with known signing progress. Keep it visible to the reviewer. Seed **Review Services Template** with two signer roles, **Client** and **Provider**, and a sender-filled field named **Project**. The two test mailboxes in the send case are controlled by Inwitness. Leave enough sending allowance for the walkthrough, review and retries. In the production Clerk dashboard, open **Users**, then the account's **Settings** tab, and turn on **Bypass Device Trust**: Clerk's Device Trust is on by default for this instance and emails a code at a password sign-in from a new browser, which rejected version 1.0.0 (21 Dec 2026). Verify from a fresh browser on another network that password sign-in succeeds without a new-device email code, MFA, magic link or private network. Turn the bypass off again once the review ends, and back on only for the next submission.

Keep the account available for later reviews. Enter the credentials, login URL, workspace name and sign-in instructions in **Review details**. Keep credentials out of the repository and ZIP.

## Owner steps

1. Promote the tool and privacy changes to production. In a production custom connection, use **Refresh** and run the review cases with the test account. Confirm that the four listing links open and the publisher matches. Record which tools ran and when. If running the routing eval, supply `INWITNESS_MCP_URL` and `INWITNESS_MCP_BEARER_TOKEN` in the command environment and run `node evals/chatgpt-plugin/run.mjs`. For an npm CLI installed under a nondefault Windows prefix, `CODEX_JS` can point to its JavaScript entry.
2. Verify that the walkthrough linked in `review.demo_recording_url` opens without sign-in and covers all five positive cases, one negative, confirmation and the recipient experience. If the video link changes, run `node scripts/build-chatgpt-plugin.mjs` and the skill's `check_package.py chatgpt-plugin --zip chatgpt-plugin.zip` again.
3. Use a global-residency OpenAI project with Apps Management access. Verify the business under organization **General** settings. On the [Plugins page](https://platform.openai.com/plugins), choose **Upload new or existing plugin**, select HURYN Sp. z o.o. as **Developer identity**, then **Upload plugin**. In **Metadata & Skills**, wait for the scans. Use **Copy issues** and **Upload plugin to fix issues** if required.
4. Open **MCPs** and check **Authentication** shows OAuth for the intended URL before pressing **Connect**. Copy the challenge into the web service's `OPENAI_APPS_CHALLENGE` and deploy. Verify that the challenge URL serves the exact value, then complete **Connect** and sign in with the reviewer account. Scan the tools. Use **Rescan** under **MCPs** → **Issues** after any further deployment.
5. In **Metadata & Skills** → **Review information** → **Review details**, enter the test account details and check that the imported five positive and three negative cases, video and release notes are current. Confirm the latest scan has cleared required findings, choose **Submit for review** and complete the policy attestations. Track **Review status**. After approval, choose **Publish plugin**.

Review checks cover the OAuth connection, routing and confirmations, data minimization, privacy field disclosures, annotations and publisher identity. After publication, OpenAI rescans the hosted server. Rescan after changes to the tool contract and upload a versioned ZIP for package changes. Review guidance and labels were taken from the MCP server skill’s directory references.
