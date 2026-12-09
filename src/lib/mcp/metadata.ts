import "server-only";

import { getServerEnv } from "@/lib/env";

export const MCP_PATH = "/mcp";
const metadataPath = "/.well-known/oauth-protected-resource";
export const authorizationServerPath = "/.well-known/oauth-authorization-server";
export const workspaceScope = "user:org:read";
export const oauthScopes = ["openid", "profile", "email", workspaceScope];

export function mcpResource() {
  const { APP_BASE_URL, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY } = getServerEnv();
  if (!NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) throw new Error("Clerk issuer is unavailable.");
  const encodedHost = NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.replace(/^pk_(test|live)_/, "");
  const host = Buffer.from(encodedHost, "base64").toString("utf8").replace(/\$$/, "");
  return {
    url: new URL(MCP_PATH, APP_BASE_URL).href,
    metadata: new URL(metadataPath + MCP_PATH, APP_BASE_URL).href,
    issuer: new URL("https://" + host).origin,
  };
}

const publicHeaders = { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" };

export function protectedResource() {
  const { url, issuer } = mcpResource();
  return Response.json({
    resource: url, authorization_servers: [issuer], scopes_supported: oauthScopes,
    bearer_methods_supported: ["header"],
  }, { headers: publicHeaders });
}

export async function authorizationServer() {
  try {
    const { issuer } = mcpResource();
    const response = await fetch(issuer + authorizationServerPath, {
      redirect: "error", signal: AbortSignal.timeout(5000), next: { revalidate: 3600 },
    });
    if (!response.ok) throw new Error();
    const document = await response.json();
    if (document?.issuer !== issuer) throw new Error();
    return Response.json(document, { headers: publicHeaders });
  } catch {
    return Response.json({ error: { code: "authorization_unavailable", message: "Authorization is temporarily unavailable." } },
      { status: 502, headers: { ...publicHeaders, "Cache-Control": "no-store" } });
  }
}
