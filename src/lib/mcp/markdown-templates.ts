import "server-only";

import { z } from "zod";
import { t } from "@/i18n";
import { parse } from "@/lib/agreement-markdown/parse";
import { AuthzError } from "@/lib/auth/errors";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import { canEditTemplate, hasPermission } from "@/lib/auth/permissions";
import { getMemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { checkDb } from "@/lib/data/real/request";
import { requireWorkspaceTemplate } from "@/lib/data/real/templates";
import { markdownTemplateDefinitionSchema } from "@/lib/domain/templates";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { MarkdownTemplateVersionRow } from "@/lib/supabase/types";
import { McpError, opaqueKey } from "./access";
import { issue, markdownSourceInput, McpIssueError, reportIssues } from "./document-render";

const MAX_TEMPLATE_VERSIONS = 50;
const templateId = z.uuid().describe("Template ID from list_templates.");
const templateNotFound = (write = false) => new McpError(404, "template_not_found", write
  ? "This template is unavailable for editing. Choose a Markdown template you authored or ask a workspace admin to save the version."
  : "This template is unavailable. Use list_templates to get a current template_id you can access.");
const templateNotMarkdown = () => new McpError(400, "template_not_markdown", "This template is a PDF. Choose a Markdown template from list_templates.");
const requestConflict = () => new McpError(409, "request_conflict", "This request_id was used with different inputs. Use a new ID for a different save.");

export const saveTemplateInput = z.strictObject({
  request_id: z.uuid().describe("Generate one UUID for this save. Retry with identical inputs and the same UUID."),
  source: markdownSourceInput,
  template_id: templateId.optional().describe("Markdown template ID from list_templates or get_template_source. Omit to create a template."),
});

export const saveTemplateOutput = markdownTemplateDefinitionSchema.extend({
  template_id: z.string(), version: z.number(), name: z.string(), warnings: z.array(issue),
});

export const templateSourceInput = z.strictObject({
  template_id: templateId,
  version: z.number().int().min(1).max(MAX_TEMPLATE_VERSIONS).optional().describe("Saved version number. Omit to read the latest version."),
});

export const templateSourceOutput = z.object({
  template_id: z.string(), version: z.number(), latest_version: z.number(), name: z.string(), source: z.string(), updated_at: z.string(),
});

export async function readMcpTemplate(auth: VerifiedMemberAuth, id: string, write = false) {
  try {
    return await requireWorkspaceTemplate(auth, id, write);
  } catch (error) {
    if (error instanceof AuthzError && error.status === 404) throw templateNotFound(write);
    throw error;
  }
}

export async function readTemplateVersion(auth: VerifiedMemberAuth, id: string, version: number) {
  const { data, error } = await getSupabaseAdmin().from("markdown_template_versions")
    .select("name,source,created_at").eq("workspace_id", auth.workspaceId)
    .eq("template_id", id).eq("version", version).maybeSingle();
  checkDb(error);
  if (!data) throw new McpError(404, "template_version_not_found", "This version is unavailable. Omit version to read the latest saved source.");
  return { name: data.name, source: Buffer.from(data.source.slice(2), "hex").toString("utf8"), updated_at: data.created_at };
}

export async function getTemplateSource(auth: VerifiedMemberAuth, input: z.infer<typeof templateSourceInput>) {
  requireWorkspaceAccess(auth.workspaceId, auth, "agreements:write");
  const template = await readMcpTemplate(auth, input.template_id.toLowerCase());
  if (template.format !== "markdown") throw templateNotMarkdown();
  const version = input.version ?? template.revision;
  const source = await readTemplateVersion(auth, template.id, version);
  return { template_id: template.id, version, latest_version: template.revision, ...source };
}

function saveResult(row: Pick<MarkdownTemplateVersionRow, "template_id" | "version" | "name" | "definition" | "warnings">) {
  return {
    template_id: row.template_id, version: row.version, name: row.name,
    ...markdownTemplateDefinitionSchema.parse(row.definition), warnings: row.warnings,
  };
}

export async function saveTemplate(auth: VerifiedMemberAuth, input: z.infer<typeof saveTemplateInput>) {
  requireWorkspaceAccess(auth.workspaceId, auth, "documents:write");
  const db = getSupabaseAdmin();
  const id = input.template_id?.toLowerCase() ?? null;
  const requestId = input.request_id.toLowerCase();
  const intentHash = opaqueKey("template-save", JSON.stringify([id, input.source]));
  const receipt = await db.from("markdown_template_save_requests").select("template_id,version,intent_hash")
    .eq("workspace_id", auth.workspaceId).eq("member_id", auth.memberId).eq("request_id", requestId).maybeSingle();
  checkDb(receipt.error);
  if (receipt.data) {
    if (receipt.data.intent_hash !== intentHash) throw requestConflict();
    const saved = await db.from("markdown_template_versions").select("template_id,version,name,definition,warnings")
      .eq("workspace_id", auth.workspaceId).eq("template_id", receipt.data.template_id).eq("version", receipt.data.version).maybeSingle();
    checkDb(saved.error);
    if (!saved.data) throw templateNotFound(true);
    return saveResult(saved.data);
  }
  if (id) {
    const template = await readMcpTemplate(auth, id, true);
    if (template.format !== "markdown") throw templateNotMarkdown();
    if (!canEditTemplate(auth, template)) throw templateNotFound(true);
  }
  const parsed = parse(input.source);
  if (!parsed.model) {
    throw new McpIssueError("template_source_issues", "Fix the reported Markdown issues and save again.", reportIssues(parsed.issues));
  }
  const { title, roles, variables } = parsed.model;
  const definition = {
    roles: roles.map((role) => ({ ...role })),
    variables: variables.map(({ id, label, multiline, required, default: defaultValue }) => ({
      id, label, multiline, required, ...(defaultValue === undefined ? {} : { default: defaultValue }),
    })),
  };
  const warnings = reportIssues(parsed.issues).map((warning) => ({ ...warning, severity: "warning" as const }));
  const { member } = await getMemberProfile(auth);
  const { data, error } = await db.rpc("save_markdown_template_version", {
    p_workspace_id: auth.workspaceId, p_member_id: auth.memberId, p_edit_all: hasPermission(auth.orgRole, "organization:manage"),
    p_author_name: member.name, p_template_id: id, p_request_id: requestId, p_intent_hash: intentHash, p_name: title,
    p_source: "\\x" + Buffer.from(input.source).toString("hex"), p_definition: definition, p_warnings: warnings,
  });
  switch (error?.message) {
    case "template_not_found": throw templateNotFound(true);
    case "template_not_markdown": throw templateNotMarkdown();
    case "request_conflict": throw requestConflict();
    case "daily_upload_limit": throw new McpError(429, "daily_upload_limit", t("b2.dailyUploadLimit"));
    case "template_limit": throw new McpError(409, "template_limit", t("templates.markdownLimit"));
    case "template_version_limit": throw new McpError(409, "template_version_limit",
      `This template already has ${MAX_TEMPLATE_VERSIONS} versions. Omit template_id and use a new request_id to save a new template.`);
  }
  checkDb(error);
  if (!data) throw new Error("Could not save the Markdown template.");
  return saveResult(data);
}
