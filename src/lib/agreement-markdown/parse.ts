import type { Token } from "markdown-it";
import { readField } from "./fields";
import { readFrontmatter } from "./frontmatter";
import { markdown, MarkdownSourceError } from "./markdown";
import { error, type AgreementMarkdown, type DocumentResult, type Issue } from "./model";

export const MAX_SOURCE_BYTES = 100 * 1024;
const MAX_FIELDS = 100;

export function parse(source: string): DocumentResult<AgreementMarkdown> {
  const issues: Issue[] = [];
  const failed = () => ({ model: null, issues });
  if (source.length > MAX_SOURCE_BYTES || new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) {
    issues.push(error("LIMIT_EXCEEDED", `Shorten the source to at most ${MAX_SOURCE_BYTES} UTF-8 bytes.`));
    return failed();
  }

  const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  if (!/^---[ \t]*$/.test(lines[0])) {
    issues.push(error("FRONTMATTER_MISSING", "Start line 1 with --- followed by the YAML frontmatter, then close it with --- on its own line.", 1));
    return failed();
  }
  const end = lines.findIndex((line, index) => index > 0 && /^---[ \t]*$/.test(line));
  if (end === -1) {
    issues.push(error("FRONTMATTER_INVALID", "Close the YAML frontmatter with --- on its own line before the Markdown body.", 1));
    return failed();
  }
  const metadata = readFrontmatter(lines.slice(1, end).join("\n"), issues);
  if (!metadata) return failed();

  const bodyStart = end + 2;
  let body: Token[];
  try {
    body = markdown.parse(lines.slice(end + 1).join("\n"), {});
  } catch (issue) {
    if (!(issue instanceof MarkdownSourceError)) throw issue;
    issues.push(error(issue.code, issue.message, bodyStart + issue.line));
    return failed();
  }

  const { title, paper, signInOrder, variables } = metadata;
  const roles = new Map([...metadata.roles].map(([id, { role }]) => [id, role]));
  const pending: { token: Token; field: NonNullable<ReturnType<typeof readField>> }[] = [];
  const assignedIds = new Map<string, number>();
  const signatures = new Set<string>();
  const keepLines: number[] = [];
  let fieldCount = 0;
  let inTableHeader = false;

  for (const block of body) {
    const blockLine = bodyStart + (block.map?.[0] ?? 0);
    if (block.type === "thead_open") inTableHeader = true;
    if (block.type === "thead_close") inTableHeader = false;
    if (block.type === "agreement_keep_open") keepLines.push(blockLine);
    if (block.type === "agreement_keep_close" && keepLines.pop() === undefined) {
      issues.push(error("INVALID_KEEP_TOGETHER", "Remove this closing ::: or insert a matching :::keep-together before it.", blockLine));
    }
    if (block.type === "agreement_page_break" && keepLines.length) {
      issues.push(error("INVALID_KEEP_TOGETHER", "Move [[page-break]] outside the keep-together block.", blockLine));
    }

    const linkDestinations: string[] = [];
    for (const token of block.children ?? []) {
      const line = bodyStart + (token.map?.[0] ?? block.map?.[0] ?? 0);
      switch (token.type) {
        case "agreement_variable": {
          const variable = variables.get(token.content);
          if (variable) variable.firstUseLine ??= line;
          else issues.push(error("UNDECLARED_VARIABLE", `Declare {{${token.content}}} in frontmatter variables or remove the placeholder.`, line));
          break;
        }
        case "agreement_unclosed_field":
          issues.push(error("INVALID_FIELD_TAG", 'Close the field with ]] on the same line and close any quoted label with ".', line));
          break;
        case "agreement_field": {
          if (inTableHeader) {
            issues.push(error("FIELD_IN_TABLE_HEADER", "Move the field to a table body row. Headers repeat on each page.", line));
            break;
          }
          fieldCount++;
          if (fieldCount === MAX_FIELDS + 1) {
            issues.push(error("LIMIT_EXCEEDED", `Keep at most ${MAX_FIELDS} fields. Remove fields or split the agreement.`, line));
          }
          const field = readField(token.content, line, roles, issues);
          if (!field) break;
          if (field.id) {
            const previousLine = assignedIds.get(field.id);
            if (previousLine !== undefined) {
              issues.push(error("DUPLICATE_FIELD_ID", `Field id ${JSON.stringify(field.id)} was first used on line ${previousLine}. Change or omit this id.`, line));
            } else {
              assignedIds.set(field.id, line);
            }
          }
          if (field.type === "signature" && field.required) signatures.add(field.role);
          pending.push({ token, field });
          break;
        }
        case "image":
          issues.push(error("IMAGE_NOT_SUPPORTED", "Remove the Markdown image or replace it with text describing the image.", line));
          break;
        case "link_open":
          linkDestinations.push(String(token.attrGet("href") ?? ""));
          break;
        case "link_close":
          token.content = linkDestinations.pop() ?? "";
          break;
      }
    }
  }

  for (const line of keepLines) {
    issues.push(error("INVALID_KEEP_TOGETHER", "Close this keep-together block with ::: on its own top-level line.", line));
  }
  for (const { role, line } of metadata.roles.values()) {
    if (role.kind === "signer" && !signatures.has(role.id)) {
      issues.push(error("SIGNER_MISSING_REQUIRED_SIGNATURE", `Add [[signature role=${role.id}]] or mark an existing signature for that role required=true.`, line));
    }
  }
  for (const variable of variables.values()) {
    if (variable.firstUseLine === undefined) {
      issues.push({ code: "UNUSED_VARIABLE", severity: "warning", message: `Use {{${variable.id}}} in the body or remove its declaration.`, line: variable.line });
    }
  }
  if (issues.some(({ severity }) => severity === "error")) return failed();

  let nextId = 1;
  const fields = pending.map(({ token, field }) => {
    while (assignedIds.has(`field_${nextId}`)) nextId++;
    const id = field.id ?? `field_${nextId++}`;
    token.content = id;
    return { ...field, id };
  });
  return { model: { title, paper, signInOrder, roles: [...roles.values()], variables: [...variables.values()], fields, body, valuesApplied: false }, issues };
}
