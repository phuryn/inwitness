import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { t } from "@/i18n";
import { createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import type { MemberProfile, VerifiedMemberAuth } from "@/lib/auth/session";
import { markdownTemplateDefinitionSchema, templateAgreementFolder, templateUseSchema } from "@/lib/domain/templates";
import { McpError } from "@/lib/mcp/access";
import { boundedRecord } from "@/lib/mcp/bounded-record";
import { McpIssueError, renderTemplate } from "@/lib/mcp/document-render";
import { readTemplateVersion } from "@/lib/mcp/markdown-templates";
import { MAX_VARIABLES } from "@/lib/agreement-markdown/frontmatter";
import { startRenderedDraft } from "./agreements";
import { roleAssignmentMessage } from "./draft-validation";
import { AgreementInputError } from "./request";
import { requireWorkspaceTemplate } from "./templates";

const markdownUse = templateUseSchema.pick({ revision: true, people: true, folderId: true }).extend({
  values: boundedRecord(z.string().min(1).max(32), z.string(), MAX_VARIABLES),
}).strict();

export async function startMarkdownTemplateDraft(
  auth: VerifiedMemberAuth, profile: MemberProfile, id: string, input: unknown, headers: Headers,
) {
  requireWorkspaceAccess(auth.workspaceId, auth, "agreements:write");
  const template = await requireWorkspaceTemplate(auth, id);
  if (template.format !== "markdown") throw createNotFoundAuthzError();
  const parsed = markdownUse.safeParse(input);
  if (!parsed.success) throw new AgreementInputError(t("templates.invalidUse"));
  const { people, values, revision, folderId } = parsed.data;
  if (template.revision !== revision) throw new AgreementInputError(t("templates.stale"));
  const { roles, variables } = markdownTemplateDefinitionSchema.parse(template.definition);
  if (roleAssignmentMessage(roles, people)) throw new AgreementInputError(t("templates.invalidPeople"));
  for (const { id, required } of variables) {
    if (required && !Object.hasOwn(values, id)) values[id] = "";
  }
  const { source } = await readTemplateVersion(auth, template.id, template.revision);
  try {
    const render = await renderTemplate(auth, { source, values }, randomUUID());
    const draft = await startRenderedDraft(auth, profile, render, people, headers, {
      template, folderId: templateAgreementFolder({ folderId: template.folder_id, saveFolderId: template.save_folder_id }, folderId),
    });
    return { draft };
  } catch (error) {
    if (error instanceof McpIssueError) {
      return { issues: error.issues.flatMap(({ code, message, severity }) => {
        if (severity !== "error" && code !== "ISSUES_TRUNCATED") return [];
        const key = /\{\{([a-z][a-z0-9_-]*)\}\}/u.exec(message)?.[1];
        const variable = variables.find(({ id }) => id === key);
        return [variable ? { variableId: variable.id, message } : { message }];
      }) };
    }
    if (error instanceof McpError && error.retryAfter) {
      throw new AgreementInputError(t("templates.renderRetry", { seconds: error.retryAfter }));
    }
    throw error;
  }
}
