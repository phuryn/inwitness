import "server-only";

import { isIP } from "node:net";
import { formatDateTime, t } from "@/i18n";
import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import type { Permission } from "@/lib/auth/permissions";
import { verifySession } from "@/lib/auth/session";
import { previewRequestOrigin } from "@/lib/development-preview";
import { getServerEnv } from "@/lib/env";

export async function requireCurrentWorkspace(workspaceId: string, permission: Permission) {
  const session = await verifySession();
  if (session.kind !== "active") {
    throw new AuthzError("UNAUTHENTICATED", 401, t("b2.signIn"));
  }
  return requireWorkspaceAccess(workspaceId, session, permission);
}

export function requireMutationOrigin(headers: Headers) {
  const fetchSite = headers.get("sec-fetch-site");
  const origin = headers.get("origin");
  const preview = previewRequestOrigin(headers);
  const originAllowed = preview === undefined
    ? (fetchSite === null ? origin === new URL(getServerEnv().APP_BASE_URL).origin : fetchSite === "same-origin")
    : preview !== null && origin === preview && (fetchSite === null || fetchSite === "same-origin");
  if (!originAllowed) throw new AuthzError("FORBIDDEN", 403, t("auth.actionFailed"));
}

function connectionIp(headers: Pick<Headers, "get">) {
  const source = process.env.CLIENT_IP_SOURCE?.trim();
  if (source === "none") return null;
  if (source === "railway-edge") return headers.get("x-real-ip");

  // The Railway edge overwrites X-Real-IP but passes CF-Connecting-IP through.
  const viaRailwayEdge = headers.get("x-railway-edge") !== null ||
    headers.get("x-railway-request-id") !== null;
  if (source === "cloudflare-tunnel") return viaRailwayEdge ? null : headers.get("cf-connecting-ip");
  const preview = previewRequestOrigin(headers);
  if (preview !== undefined) return preview && !viaRailwayEdge ? headers.get("cf-connecting-ip") : null;

  const base = URL.parse(process.env.APP_BASE_URL?.trim() ?? "");
  if (base && (base.hostname === "localhost" || base.hostname === "127.0.0.1") &&
      headers.get("host") === base.host) {
    return headers.get("x-forwarded-for")?.split(",")[0];
  }
  return null;
}

export function eventContext(headers: Pick<Headers, "get">) {
  // Connection details are evidence only. They carry no access authority.
  const ip = connectionIp(headers)?.trim();
  return {
    p_ip: ip && isIP(ip) ? ip : null,
    p_user_agent: headers.get("user-agent")?.slice(0, 1024) || null,
  };
}

export class AgreementInputError extends Error {
  constructor(message: string, readonly code = "agreement_input", readonly retryAt?: string, readonly toolMessage?: string) {
    super(message);
  }
}
export class SampleLimitError extends AgreementInputError {}
export class SendRequestExistsError extends Error {}

export function mcpSendLimitError(retryAt?: string) {
  return new AgreementInputError("This workspace reached the MCP send limit. Try again after the retry interval.", "mcp_send_limit", retryAt);
}

export function checkDb(error: { code?: string; message: string; details?: string } | null) {
  if (!error) return;
  if (error.code === "PT404") throw createNotFoundAuthzError();
  if (error.code === "PT429" && error.message === "workspace_sending_paused") {
    throw new AgreementInputError(t("organization.sendingPaused"), "workspace_sending_paused");
  }
  if (error.code === "PT429" && error.message === "signer_correction_limit") {
    throw new AgreementInputError(t("schedule.signerCorrectionLimit"));
  }
  if (error.code === "PT429" && error.message === "daily_correction_limit") {
    throw new AgreementInputError(t("schedule.dailyCorrectionLimit"));
  }
  if (error.code === "PT429" && error.message === "daily_recipient_limit") {
    throw new AgreementInputError(t("organization.dailyRecipientRefusal"), error.message);
  }
  if (error.code === "PT429" && error.message === "mcp_send_limit") {
    let retryAt: string | undefined;
    try {
      const { reset_at } = JSON.parse(error.details ?? "");
      if (typeof reset_at === "string" && Number.isFinite(Date.parse(reset_at))) retryAt = reset_at;
    } catch {
      // The refusal remains actionable if the reset time is unavailable.
    }
    throw mcpSendLimitError(retryAt);
  }
  if (error.code === "PT429" && error.message === "completed_copy_already_requested") {
    throw new AgreementInputError(t("proof.copyDuplicate"));
  }
  if (error.code === "PT409") {
    if (error.message === "mcp_request_exists") throw new SendRequestExistsError();
    const conflicts = {
      stale_draft: "b2.staleDraft",
      void_before_delete: "erase.voidFirst",
      delete_confirmation_required: "erase.confirmRequired",
      workspace_export_required: "erase.exportRequired",
      workspace_closure_paused: "erase.sendingPaused",
    } as const;
    const conflict = conflicts[error.message as keyof typeof conflicts];
    throw new AgreementInputError(t(conflict ?? "b2.sentDraft"), conflict ? error.message : "draft_already_sent",
      undefined, error.message === "stale_draft" ? "The draft or template changed. Review it and use a new request_id." : undefined);
  }
  if (error.code === "PT429" && ["daily_agreement_limit", "monthly_agreement_limit", "daily_sample_limit"].includes(error.message)) {
    const daily = error.message === "daily_agreement_limit";
    const sample = error.message === "daily_sample_limit";
    let date: string | undefined;
    let retryAt: string | undefined;
    try {
      const { reset_at, timezone } = JSON.parse(error.details ?? "");
      if (typeof reset_at === "string" && Number.isFinite(Date.parse(reset_at)) && typeof timezone === "string") {
        date = formatDateTime(reset_at, timezone);
        retryAt = reset_at;
      }
    } catch {
      // Older API responses can omit the structured reset time.
    }
    if (sample) {
      throw new SampleLimitError(date ? t("homeFirst.sampleLimit", { date }) : t("homeFirst.sampleLimitFallback"));
    }
    throw new AgreementInputError(date
      ? t(daily ? "organization.dailyRefusal" : "organization.monthlyRefusal", { date })
      : t(daily ? "organization.dailyRefusalFallback" : "organization.monthlyRefusalFallback"), error.message, retryAt);
  }
  throw new Error(t("auth.actionFailed"));
}
