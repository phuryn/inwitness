import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { applyValues, PRINT_STYLESHEET_VERSION, type Issue } from "@/lib/agreement-markdown";
import { MAX_VARIABLES } from "@/lib/agreement-markdown/frontmatter";
import { error } from "@/lib/agreement-markdown/model";
import { MAX_SOURCE_BYTES, parse } from "@/lib/agreement-markdown/parse";
import { renderPreviews } from "@/lib/agreement-markdown/previews";
import { renderAgreement } from "@/lib/agreement-markdown/render";
import { MAX_MULTILINE_VALUE } from "@/lib/agreement-markdown/limits";
import { AuthzError } from "@/lib/auth/errors";
import { getInvitationSenderProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { assertSendingNotPaused } from "@/lib/data/real/agreements";
import { admitUpload, assertDocumentStorageAllowed, assertUploadAllowed, DOCUMENT_BUCKET, sha256, stagedPath } from "@/lib/data/real/documents";
import { checkDb } from "@/lib/data/real/request";
import { reserveWorkspaceRender, UploadBudgetError, UploadBusyError, withRenderPreparationSlot } from "@/lib/data/real/upload-capacity";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { McpDocumentRenderRow, TemplateRow } from "@/lib/supabase/types";
import { McpError, opaqueKey } from "./access";
import { boundedRecord } from "./bounded-record";
import { documentPreviewUrl, readRenderPdf, renderWasSent } from "./render-preview";

export const MCP_RENDER_LIMIT = 30;
export const RENDER_LIFETIME_SECONDS = 30 * 60;
const MAX_PREVIEWS = 3;
const MAX_REPORTED_ISSUES = 20;
const MAX_ISSUE_MESSAGE_LENGTH = 512;

export const markdownSourceInput = z.string().describe(`Inwitness Markdown, up to ${MAX_SOURCE_BYTES} UTF-8 bytes.`);
export const renderInput = z.strictObject({
  source: markdownSourceInput,
  values: boundedRecord(
    z.string().min(1).max(32),
    z.string().max(MAX_MULTILINE_VALUE * 2).describe("Text to substitute for this variable."),
    MAX_VARIABLES,
  ).optional()
    .describe("Supply values by variable id. Omit a value to use its default, if set."),
  preview_pages: z.array(z.number().int().min(1).describe("One-based page number.")).max(MAX_PREVIEWS).optional()
    .describe(`Pages to preview in the requested order. Omit to see the first ${MAX_PREVIEWS} pages.`),
});

export const issue = z.object({
  code: z.string(), severity: z.enum(["error", "warning"]), message: z.string(), line: z.number().optional(), text: z.string().optional(),
});
export const renderOutput = z.union([
  z.object({
    render_id: z.string(), expires_at: z.string(), title: z.string(), page_count: z.number(),
    preview_url: z.url().describe("Give the sender this signed-in preview link."),
    sender: z.object({ name: z.string(), email: z.string() }).describe('Use this person when the user says "me".'),
    roles: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(["signer", "copy"]) })),
    fields: z.array(z.object({
      id: z.string(), type: z.string(), role: z.string(), label: z.string(), required: z.boolean(), page: z.number(),
    })),
    warnings: z.array(issue),
  }),
  z.object({ issues: z.array(issue) }),
]);

export function reportIssues(issues: readonly z.infer<typeof issue>[]): z.infer<typeof issue>[] {
  const report = issues.slice(0, MAX_REPORTED_ISSUES);
  if (issues.length > MAX_REPORTED_ISSUES) {
    report.pop();
    if (report.every(({ severity }) => severity === "warning")) {
      const firstError = issues.find(({ severity }) => severity === "error");
      if (firstError) report[report.length - 1] = firstError;
    }
    report.push({
      code: "ISSUES_TRUNCATED", severity: "warning",
      message: `${issues.length - report.length} more issues. Fix the reported issues and render again.`,
    });
  }
  return report.map((issue) => issue.message.length <= MAX_ISSUE_MESSAGE_LENGTH ? issue : {
    ...issue, message: issue.message.slice(0, MAX_ISSUE_MESSAGE_LENGTH - 1) + "…",
  });
}

export class McpIssueError extends McpError {
  constructor(code: string, message: string, readonly issues: z.infer<typeof issue>[]) {
    super(400, code, message);
  }
}

export async function readDocumentRender(workspace: string, renderId: string) {
  const { data, error } = await getSupabaseAdmin().from("mcp_document_renders").select()
    .eq("workspace_id", workspace).eq("id", renderId).gt("expires_at", new Date().toISOString()).maybeSingle();
  checkDb(error);
  if (!data) throw new McpError(404, "render_not_found", "This render is unavailable or has expired in this workspace. Call render_document again.");
  if (await renderWasSent(data)) throw new McpError(409, "render_already_sent", "This render was already sent. Call render_document again for a new send.");
  return data;
}

const renderBusy = () => error("RENDER_BUSY", "The agreement renderer is busy. Try again shortly.");

export async function renderDocument(
  auth: VerifiedMemberAuth, input: z.infer<typeof renderInput>, addPreview?: (png: Buffer) => void,
): Promise<z.infer<typeof renderOutput>> {
  return withWorkspaceRender(auth, async () => {
    const { member: { name, email } } = await getInvitationSenderProfile(auth).catch(() => {
      throw new McpError(503, "sender_profile_unavailable", "Could not read the sending member's name and email. Try again shortly.");
    });
    const result = await renderForWorkspace(auth, input, { pages: input.preview_pages ?? MAX_PREVIEWS });
    if ("issues" in result) return result;
    const { row, previews } = result;
    for (const { png } of previews) addPreview?.(png);
    return {
      render_id: row.id, expires_at: row.expires_at, title: row.title, page_count: row.page_count, roles: row.roles,
      preview_url: documentPreviewUrl(auth, row.id), sender: { name, email },
      fields: row.fields.map(({ id, type, signerId, label, required, rect }) => ({
        id, type, role: signerId, label, required, page: rect.page,
      })),
      warnings: reportIssues(row.warnings),
    };
  });
}

export async function renderTemplate(
  auth: VerifiedMemberAuth, input: Pick<z.infer<typeof renderInput>, "source" | "values">, requestId: string,
) {
  const result = await withWorkspaceRender(auth, () => renderForWorkspace(auth, input, { requestId }));
  if ("issues" in result) {
    throw new McpIssueError("template_render_issues", "Fix the reported values or template layout and try again.", result.issues);
  }
  return result.row;
}

type PreviewTemplate = Pick<TemplateRow, "id" | "revision">;
type WorkspaceRenderResult = { row: McpDocumentRenderRow; previews: Awaited<ReturnType<typeof renderPreviews>> }
  | { issues: z.infer<typeof issue>[] };
const templatePreviewsInFlight = new Map<string, Promise<WorkspaceRenderResult>>();

function templatePreviewIntent(workspace: string, template: PreviewTemplate) {
  return opaqueKey("template-page-render", JSON.stringify([
    workspace, template.id, template.revision, PRINT_STYLESHEET_VERSION,
  ]));
}

function liveRenders(workspace: string) {
  return getSupabaseAdmin().from("mcp_document_renders").select()
    .eq("workspace_id", workspace).gt("expires_at", new Date().toISOString());
}

async function cachedRender(workspace: string, intentHash: string, creatorId?: string) {
  const query = liveRenders(workspace).eq("intent_hash", intentHash);
  if (creatorId !== undefined) query.eq("creator_id", creatorId);
  const cached = await query.order("expires_at", { ascending: false }).limit(1).maybeSingle();
  checkDb(cached.error);
  return cached.data;
}

export async function renderTemplatePreview(
  auth: VerifiedMemberAuth, template: PreviewTemplate, input: Pick<z.infer<typeof renderInput>, "source" | "values">,
) {
  const intentHash = templatePreviewIntent(auth.workspaceId, template);
  const inFlight = templatePreviewsInFlight.get(intentHash);
  if (inFlight) return inFlight;
  const pending = (async () => {
    const cached = await cachedRender(auth.workspaceId, intentHash);
    if (cached) return { row: cached, previews: [] };
    return withWorkspaceRender(auth, () => renderForWorkspace(auth, input, { previewIntent: intentHash }));
  })().finally(() => templatePreviewsInFlight.delete(intentHash));
  templatePreviewsInFlight.set(intentHash, pending);
  return pending;
}

export async function readTemplatePreview(auth: VerifiedMemberAuth, template: PreviewTemplate, id: string) {
  const { data: row, error } = await liveRenders(auth.workspaceId).eq("id", id).maybeSingle();
  checkDb(error);
  return row && row.intent_hash === templatePreviewIntent(auth.workspaceId, template) ? row : null;
}

async function withWorkspaceRender<T>(auth: VerifiedMemberAuth, render: () => Promise<T>): Promise<T | { issues: Issue[] }> {
  const release = reserveWorkspaceRender(auth.workspaceId);
  if (!release) return { issues: [renderBusy()] };
  try {
    await assertSendingNotPaused(auth.workspaceId);
    return await render();
  } finally {
    release();
  }
}

async function renderForWorkspace(
  auth: VerifiedMemberAuth, input: Pick<z.infer<typeof renderInput>, "source" | "values">,
  mode: { pages: number | number[] } | { requestId: string } | { previewIntent: string },
): Promise<WorkspaceRenderResult> {
  const db = getSupabaseAdmin();
  const budget = await db.rpc("spend_mcp_render_budget", {
    p_workspace_id: auth.workspaceId, p_bucket_key: opaqueKey("workspace", auth.workspaceId), p_limit: MCP_RENDER_LIMIT,
  });
  checkDb(budget.error);
  if (budget.data == null) throw new Error("Could not check the render budget.");
  if (budget.data > 0) {
    throw new McpError(429, "mcp_render_limit",
      `This workspace reached the MCP render limit. Try again in ${budget.data} seconds.`, budget.data);
  }
  if (input.values && Object.keys(input.values).length > MAX_VARIABLES) {
    return { issues: [error("LIMIT_EXCEEDED", `Supply at most ${MAX_VARIABLES} Markdown variable values.`)] };
  }
  const parsed = parse(input.source);
  if (!parsed.model) return { issues: reportIssues(parsed.issues) };
  const resolved = applyValues(parsed.model, input.values);
  const issues = [...parsed.issues, ...resolved.issues];
  if (!resolved.model) return { issues: reportIssues(issues) };
  const model = resolved.model;
  const sourceHash = sha256(Buffer.from(input.source));
  const supplied = input.values ?? {};
  const renderIntent = [
    auth.memberId, PRINT_STYLESHEET_VERSION, sourceHash, Object.keys(supplied).sort().map((id) => [id, supplied[id]]),
  ];
  const isTemplatePreview = "previewIntent" in mode;
  let intentHash = isTemplatePreview ? mode.previewIntent : "requestId" in mode
    ? opaqueKey("template-render", JSON.stringify([mode.requestId, ...renderIntent]))
    : opaqueKey("document-render", JSON.stringify(renderIntent));
  const pages = "pages" in mode ? mode.pages : undefined;
  const pageIssue = (pageCount: number): Issue | undefined => {
    const invalid = Array.isArray(pages) ? pages.find((page) => page > pageCount) : undefined;
    return invalid === undefined ? undefined : error("PREVIEW_PAGE_OUT_OF_RANGE",
      `preview_pages includes page ${invalid}. This agreement has ${pageCount} pages.`);
  };
  const readStored = async (row: McpDocumentRenderRow) => {
    if (pages === undefined || pages === 0 || (Array.isArray(pages) && !pages.length)) return { row, previews: [] };
    const invalid = pageIssue(row.page_count);
    if (invalid) return { issues: [invalid] };
    const pdf = await readRenderPdf(row);
    const previews = await withRenderPreparationSlot(() => renderPreviews(pdf, { pages }));
    return { row, previews };
  };

  try {
    for (;;) {
      const cached = await cachedRender(auth.workspaceId, intentHash, isTemplatePreview ? undefined : auth.memberId);
      if (!cached) break;
      if (pages === undefined || !await renderWasSent(cached)) return await readStored(cached);
      // The registration RPC deduplicates live rows by intent. Advance to
      // the same successor intent on every retry after this render is sent.
      intentHash = opaqueKey("document-render-successor", cached.id);
    }

    if (isTemplatePreview) await assertDocumentStorageAllowed(auth.workspaceId);
    else await assertUploadAllowed(auth.workspaceId);
    const prepared = await withRenderPreparationSlot(async () => {
      const rendered = await renderAgreement(model);
      issues.push(...rendered.issues);
      if (!rendered.ok) return { issues: reportIssues(issues) };
      const invalid = pageIssue(rendered.pages.length);
      if (invalid) return { issues: reportIssues([...issues, invalid]) };
      const previews = pages === undefined ? [] : await renderPreviews(rendered.pdf, { pages });
      return { rendered, previews };
    });
    if (!prepared.rendered) return { issues: prepared.issues };
    const { rendered, previews } = prepared;

    const id = randomUUID();
    const path = stagedPath(auth.workspaceId, id, "pdf");
    if (!isTemplatePreview) await admitUpload(auth.workspaceId, id);
    const bucket = db.storage.from(DOCUMENT_BUCKET);
    checkDb((await bucket.upload(path, rendered.pdf, { contentType: "application/pdf", upsert: false })).error);
    const stored = await db.rpc("register_mcp_document_render", {
      p_lifetime_seconds: RENDER_LIFETIME_SECONDS,
      p_render: {
        id, workspace_id: auth.workspaceId, creator_id: auth.memberId,
        source_sha256: sourceHash, intent_hash: intentHash, title: model.title, paper: model.paper,
        sign_in_order: model.signInOrder, roles: model.roles.map((role) => ({ ...role })),
        fields: rendered.fields.map(({ id, type, role, label, required, rect }) => ({
          id, type, signerId: role, label, required, rect: { ...rect },
        })),
        warnings: issues.filter(({ severity }) => severity === "warning").map((warning) => ({ ...warning, severity: "warning" })),
        page_count: rendered.pages.length, byte_size: rendered.pdf.length, pdf_sha256: sha256(rendered.pdf),
      },
    });
    if (stored.error?.code && /^(?:PT|23|PGRST)/.test(stored.error.code)) {
      await bucket.remove([path]).catch(() => undefined);
    }
    checkDb(stored.error);
    if (!stored.data) throw new Error("Could not record the render.");
    if (stored.data.id === id) return { row: stored.data, previews };
    await bucket.remove([path]).catch(() => undefined);
    return await readStored(stored.data);
  } catch (cause) {
    if (cause instanceof UploadBusyError) {
      return { issues: reportIssues([...issues, renderBusy()]) };
    }
    if (cause instanceof UploadBudgetError || cause instanceof McpError || cause instanceof AuthzError) throw cause;
    const subject = pages === undefined ? "template PDF" : "preview";
    return { issues: reportIssues([...issues, error("RENDER_FAILED", `The ${subject} could not be prepared. Try again shortly.`)]) };
  }
}
