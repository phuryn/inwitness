import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { applyValues, PRINT_STYLESHEET_VERSION, type Issue } from "@/lib/agreement-markdown";
import { MAX_VARIABLES } from "@/lib/agreement-markdown/frontmatter";
import { error } from "@/lib/agreement-markdown/model";
import { MAX_SOURCE_BYTES, parse } from "@/lib/agreement-markdown/parse";
import { renderPreviews } from "@/lib/agreement-markdown/previews";
import { renderAgreement } from "@/lib/agreement-markdown/render";
import { MAX_MULTILINE_VALUE } from "@/lib/agreement-markdown/values";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { assertSendingNotPaused } from "@/lib/data/real/agreements";
import { admitUpload, assertUploadAllowed, DOCUMENT_BUCKET, fetchDocumentObject, sha256, stagedPath, verifyDocumentFingerprint } from "@/lib/data/real/documents";
import { checkDb } from "@/lib/data/real/request";
import { reserveWorkspaceRender, UploadBudgetError, UploadBusyError, withRenderPreparationSlot } from "@/lib/data/real/upload-capacity";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { McpDocumentRenderRow } from "@/lib/supabase/types";
import { McpError, opaqueKey } from "./access";
import { boundedRecord } from "./bounded-record";

export const MCP_RENDER_LIMIT = 30;
export const RENDER_LIFETIME_SECONDS = 30 * 60;
const MAX_PREVIEWS = 3;
const MAX_REPORTED_ISSUES = 20;
const MAX_ISSUE_MESSAGE_LENGTH = 512;

export const renderInput = z.strictObject({
  source: z.string().describe(`Inwitness Markdown, up to ${MAX_SOURCE_BYTES} UTF-8 bytes.`),
  values: boundedRecord(
    z.string().min(1).max(32),
    z.string().max(MAX_MULTILINE_VALUE * 2).describe("Text to substitute for this variable."),
    MAX_VARIABLES,
  ).optional()
    .describe("Supply values by variable id. Omit a value to use its default, if set."),
  preview_pages: z.array(z.number().int().min(1).describe("One-based page number.")).max(MAX_PREVIEWS).optional()
    .describe(`Pages to preview in the requested order. Omit to see the first ${MAX_PREVIEWS} pages.`),
});

const issue = z.object({
  code: z.string(), severity: z.enum(["error", "warning"]), message: z.string(), line: z.number().optional(),
});
export const renderOutput = z.union([
  z.object({
    render_id: z.string(), expires_at: z.string(), title: z.string(), page_count: z.number(),
    roles: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(["signer", "copy"]) })),
    fields: z.array(z.object({
      id: z.string(), type: z.string(), role: z.string(), label: z.string(), required: z.boolean(), page: z.number(),
    })),
    warnings: z.array(issue),
  }),
  z.object({ issues: z.array(issue) }),
]);

function reportIssues(issues: readonly z.infer<typeof issue>[]): z.infer<typeof issue>[] {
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

export async function readDocumentRender(workspace: string, renderId: string) {
  const { data, error } = await getSupabaseAdmin().from("mcp_document_renders").select()
    .eq("workspace_id", workspace).eq("id", renderId).gt("expires_at", new Date().toISOString()).maybeSingle();
  checkDb(error);
  if (!data) throw new McpError(404, "render_not_found", "This render is unavailable or has expired in this workspace. Call render_document again.");
  return data;
}

async function previewPdf(row: McpDocumentRenderRow) {
  const response = await fetchDocumentObject(stagedPath(row.workspace_id, row.id, "pdf"), "Could not read the render.");
  const pdf = new Uint8Array(await response.arrayBuffer());
  verifyDocumentFingerprint(pdf, row.pdf_sha256);
  return pdf;
}

const renderBusy = () => error("RENDER_BUSY", "The agreement renderer is busy. Try again shortly.");

export async function renderDocument(
  auth: VerifiedMemberAuth, input: z.infer<typeof renderInput>, addPreview?: (png: Buffer) => void,
): Promise<z.infer<typeof renderOutput>> {
  const release = reserveWorkspaceRender(auth.workspaceId);
  if (!release) return { issues: [renderBusy()] };
  try {
    return await renderForWorkspace(auth, input, addPreview);
  } finally {
    release();
  }
}

async function renderForWorkspace(
  auth: VerifiedMemberAuth, input: z.infer<typeof renderInput>, addPreview?: (png: Buffer) => void,
): Promise<z.infer<typeof renderOutput>> {
  await assertSendingNotPaused(auth.workspaceId);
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
  const parsed = parse(input.source);
  if (!parsed.model) return { issues: reportIssues(parsed.issues) };
  const resolved = applyValues(parsed.model, input.values);
  const issues = [...parsed.issues, ...resolved.issues];
  if (!resolved.model) return { issues: reportIssues(issues) };
  const model = resolved.model;
  const sourceHash = sha256(Buffer.from(input.source));
  const supplied = input.values ?? {};
  const intentHash = opaqueKey("document-render", JSON.stringify([
    PRINT_STYLESHEET_VERSION, sourceHash, Object.keys(supplied).sort().map((id) => [id, supplied[id]]),
  ]));
  const pages = input.preview_pages ?? MAX_PREVIEWS;
  const pageIssue = (pageCount: number): Issue | undefined => Array.isArray(pages) && pages.some((page) => page > pageCount)
    ? error("PREVIEW_PAGE_OUT_OF_RANGE", `This agreement has ${pageCount} pages. Request preview_pages within that range.`)
    : undefined;
  const response = (row: McpDocumentRenderRow, previews: Awaited<ReturnType<typeof renderPreviews>>) => {
    for (const { png } of previews) addPreview?.(png);
    return {
      render_id: row.id, expires_at: row.expires_at, title: row.title, page_count: row.page_count, roles: row.roles,
      fields: row.fields.map(({ id, type, signerId, label, required, rect }) => ({
        id, type, role: signerId, label, required, page: rect.page,
      })),
      warnings: reportIssues(row.warnings),
    };
  };
  const previewStored = async (row: McpDocumentRenderRow) => {
    const invalid = pageIssue(row.page_count);
    if (invalid) return { issues: [invalid] };
    const pdf = await previewPdf(row);
    const previews = await withRenderPreparationSlot(() => renderPreviews(pdf, { pages }));
    return response(row, previews);
  };

  try {
    const cached = await db.from("mcp_document_renders").select().eq("workspace_id", auth.workspaceId)
      .eq("intent_hash", intentHash).gt("expires_at", new Date().toISOString())
      .order("expires_at", { ascending: false }).limit(1).maybeSingle();
    checkDb(cached.error);
    if (cached.data) return await previewStored(cached.data);

    await assertUploadAllowed(auth.workspaceId);
    const prepared = await withRenderPreparationSlot(async () => {
      const rendered = await renderAgreement(model);
      issues.push(...rendered.issues);
      if (!rendered.ok) return { issues: reportIssues(issues) };
      const invalid = pageIssue(rendered.pages.length);
      if (invalid) return { issues: reportIssues([...issues, invalid]) };
      const previews = await renderPreviews(rendered.pdf, { pages });
      return { rendered, previews };
    });
    if (!prepared.rendered) return { issues: prepared.issues };
    const { rendered, previews } = prepared;

    const id = randomUUID();
    const path = stagedPath(auth.workspaceId, id, "pdf");
    await admitUpload(auth.workspaceId, id);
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
    if (stored.data.id === id) return response(stored.data, previews);
    await bucket.remove([path]).catch(() => undefined);
    return await previewStored(stored.data);
  } catch (cause) {
    if (cause instanceof UploadBusyError) {
      return { issues: reportIssues([...issues, renderBusy()]) };
    }
    if (cause instanceof UploadBudgetError) throw cause;
    return { issues: reportIssues([...issues, error("RENDER_FAILED", "The preview could not be prepared. Try again shortly.")]) };
  }
}
