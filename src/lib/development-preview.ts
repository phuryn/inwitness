import "server-only";

import { hasDevelopmentMailboxIdentity, isDevelopmentPreviewOrigin, validateServerEnv, type ServerEnv } from "@/lib/env";

const localhostOrigin = "http://localhost:3000";
const tunnelHost = /(?:^|\.)trycloudflare\.com\.?(:\d+)?$/i;

export function developmentMailboxEnabled(env: ServerEnv, host?: string | null) {
  if (env.EMAIL_TRANSPORT === "postmark" || !hasDevelopmentMailboxIdentity(env)) return false;
  const preview = env.DEV_PREVIEW_ORIGIN;
  const { host: configuredHost, origin } = new URL(env.APP_BASE_URL);
  if (host !== undefined && host !== configuredHost) return false;
  const originAllowed = preview
    ? isDevelopmentPreviewOrigin(preview) && env.APP_BASE_URL === preview
    : origin === localhostOrigin;
  return env.EMAIL_TRANSPORT === "mailbox" || (originAllowed && !env.POSTMARK_SERVER_TOKEN);
}

/** Returns the authorized preview origin, null for a refused preview, or undefined for normal traffic. */
export function previewRequestOrigin(
  headers: Pick<Headers, "get">,
  rawEnv: Record<string, string | undefined> = process.env,
): string | null | undefined {
  const host = headers.get("host");
  const origin = headers.get("origin") ?? "";
  const originHost = URL.canParse(origin) ? new URL(origin).host : "";
  const configured = rawEnv.DEV_PREVIEW_ORIGIN?.trim();
  if (!configured && !tunnelHost.test(host ?? "") && !tunnelHost.test(originHost)) return undefined;
  if (!configured) return null;

  const env = validateServerEnv(rawEnv).data;
  return env?.DEV_PREVIEW_ORIGIN && developmentMailboxEnabled(env, host) ? env.DEV_PREVIEW_ORIGIN : null;
}
