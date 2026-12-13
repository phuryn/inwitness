import "server-only";

import { createHmac, createPublicKey, verify, type KeyObject } from "node:crypto";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { z } from "zod";
import { hasPermission } from "@/lib/auth/permissions";
import { getOAuthClerkClient, type VerifiedMemberAuth } from "@/lib/auth/session";
import { ensureWorkspace } from "@/lib/auth/workspace";
import { getServerEnv } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { mcpResource } from "./metadata";

export class McpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: number, readonly reason?: string) {
    super(message);
  }
}

export const authorizationUnavailable = () =>
  new McpError(503, "authorization_unavailable", "Authorization is temporarily unavailable. Try again shortly.");

function invalidToken(reason: string) {
  return new McpError(401, "invalid_token", "Sign in again to connect to Inwitness.", undefined, reason.slice(0, 300));
}

// Hosting-log detail for a refused token: URL origins and paths, field names and header labels only.
function urlShape(value: unknown) {
  if (typeof value !== "string") return typeof value;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ? parsed.origin + parsed.pathname : "non_https";
  } catch {
    return "not_url";
  }
}

export function opaqueKey(purpose: string, value: string) {
  return createHmac("sha256", getServerEnv().CLERK_SECRET_KEY).update(purpose).update("\0").update(value).digest("hex");
}

const header = z.object({ typ: z.enum(["at+jwt", "application/at+jwt"]), alg: z.literal("RS256"), kid: z.string().min(1).max(128) });
const claims = z.object({
  iss: z.string(), aud: z.union([z.string(), z.array(z.string())]).optional(),
  sub: z.string().regex(/^user_[A-Za-z0-9]+$/).max(128),
  org_id: z.string().regex(/^org_[A-Za-z0-9]+$/).max(128).optional(),
  exp: z.number().int(), nbf: z.number().int().optional(), client_id: z.string().max(2048).optional(),
});

const KEY_REFRESH_MS = 60_000;
const KEY_RETRY_MS = 5_000;
let lastSigningKeys: Map<string, KeyObject> | undefined;
let signingKeyRefresh: Promise<Map<string, KeyObject>> | undefined;
let refreshKeysAt = 0;

async function signingKeys() {
  const { keys } = await getOAuthClerkClient().jwks.getJwks();
  const usable = new Map<string, KeyObject>();
  for (const key of keys ?? []) {
    if (key.kty === "RSA" && key.kid && (!key.alg || key.alg === "RS256") && (!key.use || key.use === "sig")) {
      usable.set(key.kid, createPublicKey({ format: "jwk", key: { ...key } }));
    }
  }
  if (!usable.size) throw new Error();
  return usable;
}

function getSigningKeys() {
  if (signingKeyRefresh) return signingKeyRefresh;
  if (Date.now() < refreshKeysAt) {
    if (lastSigningKeys) return lastSigningKeys;
    throw authorizationUnavailable();
  }
  signingKeyRefresh = signingKeys().then((keys) => {
    lastSigningKeys = keys;
    refreshKeysAt = Date.now() + KEY_REFRESH_MS;
    return keys;
  }, () => {
    refreshKeysAt = Date.now() + KEY_RETRY_MS;
    if (lastSigningKeys) return lastSigningKeys;
    throw authorizationUnavailable();
  }).finally(() => { signingKeyRefresh = undefined; });
  return signingKeyRefresh;
}

export async function verifyMcpBearer(authorization: string | null) {
  if (authorization === null) throw new McpError(401, "authentication_required", "Connect with your Inwitness account.");
  const match = authorization.length <= 16_384 &&
    /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization);
  if (!match) throw invalidToken("format");
  const [encodedHeader, encodedClaims, signature] = match[1].split(".");
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
  } catch {
    throw invalidToken("header:unreadable,alg:unreadable");
  }
  const parsed = header.safeParse(raw);
  if (!parsed.success) {
    const fields = raw as { typ?: unknown; alg?: unknown } | null;
    const type = typeof fields?.typ === "string" ? fields.typ.toLowerCase() : "";
    const typ = type === "at+jwt" || type === "application/at+jwt" ? "at+jwt" : type === "jwt" ? "jwt" : "other";
    const alg = fields?.alg === "RS256" ? "rs256" : "other";
    throw invalidToken(`header:${typ},alg:${alg}`);
  }
  const parsedHeader = parsed.data;

  const keys = await getSigningKeys();
  const key = keys.get(parsedHeader.kid);
  if (!key) throw invalidToken("kid");
  if (!verify("RSA-SHA256", Buffer.from(encodedHeader + "." + encodedClaims), key, Buffer.from(signature, "base64url"))) {
    throw invalidToken("signature");
  }

  const { url, issuer } = mcpResource();
  const now = Math.floor(Date.now() / 1000);
  let payload: z.infer<typeof claims>;
  try {
    payload = claims.parse(JSON.parse(Buffer.from(encodedClaims, "base64url").toString("utf8")));
  } catch (error) {
    const fields = error instanceof z.ZodError ? error.issues.map((issue) => issue.path.join(".") || "root").join(",") : "unreadable";
    throw invalidToken("claims:" + fields);
  }
  if (payload.iss !== issuer) throw invalidToken("issuer:" + urlShape(payload.iss));
  // Clerk issues ChatGPT's CIMD connection a token with no audience. This instance issues OAuth tokens only for this
  // endpoint, so a missing audience is accepted; a token made out to any other audience is still refused.
  if (payload.aud !== undefined && ![payload.aud].flat().includes(url)) {
    throw invalidToken("audience:" + [payload.aud].flat().map(urlShape).join(","));
  }
  if (payload.exp <= now) throw invalidToken("expired");
  if (payload.nbf !== undefined && payload.nbf > now) throw invalidToken("not_yet_valid");
  return payload;
}

export async function spendMcpBudget(scope: "admission" | "actor" | "workspace", key: string) {
  const { data, error } = await getSupabaseAdmin().rpc("spend_mcp_budget", { p_scope: scope, p_key: key });
  if (error || data === null) throw authorizationUnavailable();
  if (data > 0) throw new McpError(429, "rate_limited", "Too many Inwitness requests. Try again shortly.", data);
}

export async function admitMcpCaller(
  claims: Awaited<ReturnType<typeof verifyMcpBearer>>,
  actor: string,
  onAdmission: () => void,
): Promise<VerifiedMemberAuth> {
  const { sub: userId, org_id: organizationId } = claims;
  const db = getSupabaseAdmin();
  await spendMcpBudget("admission", actor);
  onAdmission();
  if (!organizationId) throw new McpError(403, "organization_required", "Choose an organization when connecting Inwitness.");

  const { organizations } = getOAuthClerkClient();
  let orgRole: string | undefined;
  try {
    const { data } = await organizations.getOrganizationMembershipList({
      organizationId, userId: [userId], limit: 1,
    });
    orgRole = data.find((membership) => membership.publicUserData?.userId === userId)?.role;
  } catch (error) {
    if (!isClerkAPIResponseError(error) || error.status !== 404) throw authorizationUnavailable();
  }
  if (!orgRole || !hasPermission(orgRole, "agreements:send")) {
    throw new McpError(403, "forbidden", "You need permission to send agreements in this organization.");
  }

  const lookup = await db.from("workspaces").select("id, timezone")
    .eq("clerk_org_id", organizationId).maybeSingle();
  if (lookup.error) throw authorizationUnavailable();
  let workspace = lookup.data;
  if (!workspace) {
    let provisioned;
    try {
      const { createdBy } = await organizations.getOrganization({ organizationId });
      if (createdBy) provisioned = await ensureWorkspace(db, organizationId, createdBy);
    } catch {
      throw authorizationUnavailable();
    }
    if (!provisioned) throw authorizationUnavailable();
    if (provisioned === "closing") {
      throw new McpError(403, "workspace_closing", "This organization's workspace is closed.");
    }
    if (provisioned === "limit-reached") {
      throw new McpError(403, "workspace_creation_limit",
        "The account that created this organization has reached its limit of new Inwitness organizations.");
    }
    workspace = provisioned;
  }

  const workspaceId = workspace.id;
  const identity = {
    kind: "active", clerkUserId: userId, clerkOrgId: organizationId, orgRole, workspaceId, workspaceTimezone: workspace.timezone,
  } as const;
  await spendMcpBudget("actor", opaqueKey("workspace-actor", workspaceId + ":" + userId));
  await spendMcpBudget("workspace", opaqueKey("workspace", workspaceId));

  const existing = await db.from("workspace_members").select("id")
    .eq("workspace_id", workspaceId).eq("clerk_user_id", userId).maybeSingle();
  if (existing.error) throw authorizationUnavailable();
  if (existing.data) return { ...identity, memberId: existing.data.id };
  const member = await db.rpc("ensure_workspace_member", { p_workspace_id: workspaceId, p_clerk_user_id: userId });
  if (member.error || !member.data) throw authorizationUnavailable();
  return { ...identity, memberId: member.data.id };
}
