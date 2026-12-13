import type { Token } from "markdown-it";
import { readField } from "./fields";
import { readFrontmatter } from "./frontmatter";
import { markdown, MarkdownSourceError } from "./markdown";
import { error, type AgreementMarkdown, type DocumentResult, type Issue } from "./model";
import { countLineBreaks, expandedLineBreakIssue, MAX_EXPANDED_LINE_BREAKS } from "./values";

export const MAX_SOURCE_BYTES = 100 * 1024;
const MAX_FIELDS = 100;
const MAX_PLACEHOLDERS = 1000;
const MAX_PAGE_BREAKS = 100;
const MAX_BRACKET_WARNINGS = 5;

export function parse(source: string): DocumentResult<AgreementMarkdown> {
  try {
    return parseSource(source);
  } catch {
    return { model: null, issues: [error("MARKDOWN_INVALID", "Correct the Markdown body. It could not be parsed.")] };
  }
}

function parseSource(source: string): DocumentResult<AgreementMarkdown> {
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
  let metadata: ReturnType<typeof readFrontmatter>;
  try {
    metadata = readFrontmatter(lines.slice(1, end).join("\n"), issues);
  } catch {
    issues.push(error("FRONTMATTER_INVALID", "Correct the YAML syntax and simplify the frontmatter nesting.", 1));
    return failed();
  }
  if (!metadata) return failed();

  const bodyStart = end + 2;
  const bodySource = lines.slice(end + 1).join("\n");
  const bodyLineBreaks = countLineBreaks(bodySource);
  if (bodyLineBreaks > MAX_EXPANDED_LINE_BREAKS) {
    issues.push(expandedLineBreakIssue());
    return failed();
  }
  let body: Token[];
  try {
    body = markdown.parse(bodySource, {});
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
  let placeholderCount = 0;
  let bracketWarnings = 0;
  let pageBreakCount = 0;
  let inTableHeader = false;

  for (const block of body) {
    const blockLine = bodyStart + (block.map?.[0] ?? 0);
    if (block.type === "thead_open") inTableHeader = true;
    if (block.type === "thead_close") inTableHeader = false;
    if (block.type === "agreement_keep_open") {
      if (keepLines.length) {
        issues.push(error("INVALID_KEEP_TOGETHER", "Keep-together blocks cannot be nested.", blockLine));
      }
      keepLines.push(blockLine);
    }
    if (block.type === "agreement_keep_close" && keepLines.pop() === undefined) {
      issues.push(error("INVALID_KEEP_TOGETHER", "Remove this closing ::: or insert a matching :::keep-together before it.", blockLine));
    }
    if (block.type === "agreement_page_break") {
      if (++pageBreakCount > MAX_PAGE_BREAKS) {
        issues.push(error("PAGE_BREAK_LIMIT", `Remove explicit page breaks or split the agreement. Use at most ${MAX_PAGE_BREAKS} page breaks.`, blockLine));
        return failed();
      }
      if (keepLines.length) {
        issues.push(error("INVALID_KEEP_TOGETHER", "Move [[page-break]] outside the keep-together block.", blockLine));
      }
    }

    const linkDestinations: string[] = [];
    for (const token of block.children ?? []) {
      const line = bodyStart + (token.map?.[0] ?? block.map?.[0] ?? 0);
      switch (token.type) {
        case "agreement_bracket_placeholder": {
          if (bracketWarnings < MAX_BRACKET_WARNINGS) {
            bracketWarnings++;
            issues.push({
              code: "BRACKET_PLACEHOLDER", severity: "warning", line, text: token.content,
              message: "Possible unfilled placeholder " + token.content + ". Use a {{variable}} with a value or ask the person what belongs here.",
            });
          }
          token.type = "text";
          break;
        }
        case "agreement_variable": {
          if (++placeholderCount > MAX_PLACEHOLDERS) {
            issues.push(error("PLACEHOLDER_LIMIT", `Remove repeated placeholders or split the agreement. Use at most ${MAX_PLACEHOLDERS} placeholder occurrences.`, line));
            return failed();
          }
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
          if (field.type === "signature") signatures.add(field.role);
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
      issues.push(error("SIGNER_MISSING_REQUIRED_SIGNATURE", `Add a signature for this signer with [[signature role=${role.id}]].`, line));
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
  return {
    model: {
      title, paper, signInOrder, roles: [...roles.values()], variables: [...variables.values()], fields, body, bodyLineBreaks, valuesApplied: false,
    },
    issues,
  };
}
