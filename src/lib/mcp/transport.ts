import "server-only";

import { after } from "next/server";
import { z } from "zod";
import { t } from "@/i18n";
import { AuthzError } from "@/lib/auth/errors";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { AgreementInputError, requireMutationOrigin } from "@/lib/data/real/request";
import { readBoundedBody } from "@/lib/data/real/upload-body";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { admitMcpCaller, authorizationUnavailable, McpError, opaqueKey, verifyMcpBearer } from "./access";
import { McpIssueError } from "./document-render";
import { mcpResource } from "./metadata";
import { instructions, knownTool, listTools, tools } from "./tools";

const versions: readonly string[] = ["2025-11-25", "2025-06-18"];
const methods = ["initialize", "ping", "tools/list", "tools/call", "notifications/initialized", "notifications/cancelled"];
// Fully escaped render inputs need 6 × (102,400 + 50 × (32 + 8,000)) bytes plus JSON framing.
const MAX_BODY_BYTES = 3000 * 1024;
const requestEnvelope = z.object({
  jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string().min(1), params: z.record(z.string(), z.unknown()).optional(),
});
const initializeParams = z.object({
  protocolVersion: z.string(), capabilities: z.object({}),
  clientInfo: z.object({ name: z.string().min(1), version: z.string() }),
});
type CallLog = {
  http_method: string; rpc_method: string | null; protocol_version: string | null; method_header: string | null;
  tool: string | null; client: string | null; status: number; outcome: string; duration_ms: number;
};

function label(value: string | null, allowed: readonly string[]) {
  return value === null ? null : allowed.includes(value) ? value : "other";
}

function clientLabel(clientId: string | undefined) {
  if (clientId === "https://chatgpt.com/oauth/client.json") return "ChatGPT";
  return clientId ? "OAuth client" : null;
}

function recordCall(log: CallLog) {
  after(async () => {
    try {
      const { error } = await getSupabaseAdmin().from("mcp_call_log").insert(log);
      if (error) console.error("mcp_call_log_write_failed");
    } catch {
      console.error("mcp_call_log_write_failed");
    }
  });
}

function json(value: unknown, status = 200, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "no-store");
  return Response.json(value, { status, headers: responseHeaders });
}

function retryHeaders(error: McpError): HeadersInit | undefined {
  return error.retryAfter === undefined ? undefined : { "Retry-After": String(error.retryAfter) };
}

function errorBody(error: McpError) {
  return {
    code: error.code, message: error.message,
    ...(error.retryAfter !== undefined && { retry_after: error.retryAfter }),
    ...(error instanceof McpIssueError && { issues: error.issues }),
  };
}

function httpError(error: McpError, bearerPresented: boolean) {
  const headers = new Headers(retryHeaders(error));
  if (error.status === 401) {
    const challenge = 'Bearer resource_metadata="' + mcpResource().metadata + '"';
    headers.set("WWW-Authenticate", challenge + (bearerPresented ? ', error="invalid_token"' : ""));
  }
  if (error.status === 405) headers.set("Allow", "POST");
  return json({ error: errorBody(error) }, error.status, headers);
}

function acceptsJsonAndEvents(headers: Headers) {
  const accepted = (headers.get("accept") ?? "").toLowerCase().split(",").flatMap((entry) => {
    const [type, ...parameters] = entry.trim().split(";");
    const quality = parameters.map((item) => item.trim()).find((item) => item.startsWith("q="));
    return quality && !(Number(quality.slice(2)) > 0) ? [] : [type.trim()];
  });
  return accepted.includes("application/json") && accepted.includes("text/event-stream");
}

function toolError(error: unknown) {
  if (error instanceof McpError) return error;
  if (error instanceof AuthzError && error.status === 404) return new McpError(404, "not_found", "Not found.");
  if (error instanceof AuthzError && error.status === 403) return new McpError(403, "forbidden", "You cannot perform this action.");
  if (error instanceof AgreementInputError) {
    const message = error.toolMessage ?? error.message;
    if (message === t("b2.invalidDraft")) {
      return new McpError(500, "draft_validation_unavailable", "The draft could not be validated. Try again with a fresh render or template.");
    }
    const now = new Date();
    const reset = error.retryAt ? Date.parse(error.retryAt) : error.code === "daily_recipient_limit"
      ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) : undefined;
    const retry = reset === undefined ? undefined : Math.max(1, Math.ceil((reset - now.getTime()) / 1000));
    return new McpError(400, error.code, message, retry);
  }
  return new McpError(500, "tool_unavailable", "The tool could not complete this request. Try again shortly.");
}

async function rpc(request: Request, auth: VerifiedMemberAuth, log: CallLog) {
  function rpcError(id: string | number | null, code: number, message: string, outcome: string) {
    log.outcome = outcome;
    return json({ jsonrpc: "2.0", id, error: { code, message } });
  }
  const bytes = await readBoundedBody(request, MAX_BODY_BYTES, () => new McpError(413, "body_too_large", "Request body is too large."));
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return rpcError(null, -32700, "Parse error", "parse_error");
  }
  if (Array.isArray(body)) return rpcError(null, -32600, "Batch requests are unsupported", "batch_unsupported");
  const parsed = requestEnvelope.safeParse(body);
  if (!parsed.success) return rpcError(null, -32600, "Invalid Request", "invalid_request");
  const { id, method, params } = parsed.data;
  log.rpc_method = label(method, methods);
  if (method === "tools/call") log.tool = knownTool(params?.name) ? params.name : "other";

  if (id === undefined) {
    if (method !== "notifications/initialized" && method !== "notifications/cancelled") log.outcome = "invalid_notification";
    return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
  }
  const result = (value: unknown, headers?: HeadersInit) => json({ jsonrpc: "2.0", id, result: value }, 200, headers);
  switch (method) {
    case "initialize": {
      const init = initializeParams.safeParse(params);
      if (!init.success) return rpcError(id, -32602, "Invalid initialize parameters", "invalid_params");
      return result({
        protocolVersion: versions.includes(init.data.protocolVersion) ? init.data.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: "inwitness", version: "0.1.0" }, instructions,
      });
    }
    case "ping": return result({});
    case "tools/list": return result({ tools: listTools() });
    case "tools/call": {
      if (!knownTool(params?.name)) return rpcError(id, -32602, "Unknown tool", "unknown_tool");
      const tool = tools[params.name];
      const input = params.arguments === undefined ? {} : params.arguments;
      const parsedInput = tool.input.safeParse(input);
      if (!parsedInput.success) {
        const issue = parsedInput.error.issues[0];
        const path = issue.path.length ? issue.path.map((part) => JSON.stringify(String(part))).join(".") : "arguments";
        const detail = `Fix ${path}. ${issue.message}`.slice(0, 512);
        return rpcError(id, -32602, detail, "invalid_arguments");
      }
      try {
        const previews: { type: "image"; data: string; mimeType: "image/png" }[] = [];
        const output = await tool.run({
          auth, headers: request.headers,
          addPreview: (png) => previews.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" }),
        }, input);
        const content: ({ type: "text"; text: string } | typeof previews[number])[] = [
          { type: "text", text: JSON.stringify(output) }, ...previews,
        ];
        if (params.name === "list_templates" && "offset" in parsedInput.data && parsedInput.data.offset === 0 &&
            "templates" in output && output.templates.length === 0) {
          const base = mcpResource().url;
          content.push({ type: "text", text: t("templates.mcpEmptyFirstPage", {
            newTemplateUrl: new URL("/templates/new", base).href,
            guideUrl: new URL("/guides/create-and-use-a-template", base).href,
          }) });
        }
        return result({ content, structuredContent: output });
      } catch (error) {
        const failure = toolError(error);
        log.outcome = failure.code;
        return result({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: errorBody(failure) }) }] },
          retryHeaders(failure));
      }
    }
    default: return rpcError(id, -32601, "Method not found", "unknown_method");
  }
}

export async function handleMcp(request: Request) {
  const started = performance.now();
  const authorization = request.headers.get("authorization");
  const protocol = request.headers.get("mcp-protocol-version");
  const log: CallLog = {
    http_method: label(request.method, ["POST", "GET", "OPTIONS", "HEAD", "DELETE", "PUT", "PATCH"])!,
    rpc_method: null, protocol_version: label(protocol, [...versions, "2026-07-28"]),
    method_header: label(request.headers.get("mcp-method"), methods), tool: null, client: null,
    status: 500, outcome: "ok", duration_ms: 0,
  };
  let response: Response;
  let admitted = false;
  let refusal: string | undefined;
  try {
    const claims = await verifyMcpBearer(authorization);
    log.client = clientLabel(claims.client_id);
    if (!["POST", "GET", "OPTIONS"].includes(request.method)) {
      throw new McpError(405, "method_not_allowed", "Use POST for MCP requests.");
    }
    if (request.headers.has("origin") || request.headers.has("sec-fetch-site")) {
      try {
        requireMutationOrigin(request.headers);
        if (request.headers.has("origin") && request.headers.get("origin") !== new URL(mcpResource().url).origin) throw new Error();
      } catch {
        throw new McpError(403, "origin_forbidden", "This origin cannot access Inwitness MCP.");
      }
    }
    if (request.method !== "POST") throw new McpError(405, "method_not_allowed", "Use POST for MCP requests.");
    if (protocol !== null && !versions.includes(protocol)) throw new McpError(400, "unsupported_protocol", "Use MCP 2025-11-25 or 2025-06-18.");
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      throw new McpError(415, "unsupported_media_type", "Send an application/json body.");
    }
    if (!acceptsJsonAndEvents(request.headers)) {
      throw new McpError(406, "not_acceptable", "Accept application/json and text/event-stream.");
    }
    const auth = await admitMcpCaller(claims, opaqueKey("admission", claims.sub), () => { admitted = true; });
    response = await rpc(request, auth, log);
  } catch (error) {
    const failure = error instanceof McpError ? error : authorizationUnavailable();
    log.outcome = failure.code;
    refusal = failure.reason;
    response = httpError(failure, authorization !== null);
  }
  log.status = response.status;
  log.duration_ms = Math.round(performance.now() - started);
  if (admitted && log.outcome !== "rate_limited") recordCall(log);
  else console.info(JSON.stringify(refusal ? { ...log, reason: refusal } : log));
  return response;
}
