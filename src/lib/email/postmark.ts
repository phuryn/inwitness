import "server-only";

import { z } from "zod";
import type { z as Zod } from "zod";
import type { outboundMessageSchema } from "./signing-message";
import { withPrivacyEmailLink } from "./templates";
import { signingPostmarkFrom } from "./sender";
import { postmarkFromAddress } from "./postmark-address";

type DeliveryResult =
  | { kind: "sent"; messageId: string }
  | { kind: "retry" | "failed"; reason: string }
  | { kind: "unanswered" };

const messageId = z.object({ MessageID: z.string().min(1) });
const rejection = z.object({ ErrorCode: z.number() });
const searchResults = z.object({ TotalCount: z.number().int().nonnegative(), Messages: z.array(messageId) });
const api = "https://api.postmarkapp.com";

export function postmark(
  { token, from, appBaseUrl, subjectPrefix = "" }: { token: string; from: string; appBaseUrl: string; subjectPrefix?: string },
  request: typeof fetch = fetch,
) {
  const address = postmarkFromAddress(from);
  function call(path: string, body?: object) {
    return request(`${api}${path}`, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Postmark-Server-Token": token,
      },
      body: body && JSON.stringify(body),
    });
  }
  return {
    subjectPrefix,
    async send(receiptId: string, to: string, message: Zod.infer<typeof outboundMessageSchema>,
      attachments?: { name: string; content: string }[]): Promise<DeliveryResult> {
      try {
        const { html, text } = withPrivacyEmailLink(message, appBaseUrl);
        const response = await call("/email", {
          From: address && message.signing_from_name !== undefined
            ? signingPostmarkFrom(address, message.signing_from_name) : from,
          To: to,
          Subject: subjectPrefix + message.subject,
          TextBody: text,
          HtmlBody: html,
          ReplyTo: message.reply_to,
          TrackOpens: false,
          TrackLinks: "None",
          Metadata: { receipt: receiptId },
          Attachments: attachments?.map(({ name, content }) => ({ Name: name, Content: content, ContentType: "application/pdf" })),
        });
        if (response.status === 429 || response.status >= 500 || [401, 403].includes(response.status)) {
          void response.body?.cancel();
          return { kind: "retry", reason: `http_${response.status}` };
        }
        const payload: unknown = await response.json();
        if (response.ok) {
          const parsed = messageId.safeParse(payload);
          return parsed.success ? { kind: "sent", messageId: parsed.data.MessageID } : { kind: "unanswered" };
        }
        const refused = rejection.safeParse(payload);
        if (!refused.success) return { kind: "unanswered" };
        const reason = `postmark_${refused.data.ErrorCode}`;
        return { kind: [300, 406].includes(refused.data.ErrorCode) ? "failed" : "retry", reason };
      } catch {
        return { kind: "unanswered" };
      }
    },
    async search(receiptId: string) {
      try {
        const response = await call(`/messages/outbound?${new URLSearchParams({
          count: "1", offset: "0", metadata_receipt: receiptId,
        })}`);
        if (!response.ok) {
          void response.body?.cancel();
          return { kind: "unavailable" } as const;
        }
        const parsed = searchResults.safeParse(await response.json());
        if (!parsed.success) return { kind: "unavailable" } as const;
        const first = parsed.data.Messages[0];
        if (first) return { kind: "found", messageId: first.MessageID } as const;
        return { kind: parsed.data.TotalCount === 0 ? "absent" : "unavailable" } as const;
      } catch {
        return { kind: "unavailable" } as const;
      }
    },
  };
}
