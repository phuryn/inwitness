import { Composer, CST, isAlias, isCollection, isMap, isNode, isPair, isScalar, isSeq, LineCounter, Parser } from "yaml";
import { webLink } from "@/lib/domain/web-link";
import { isLabel } from "./fields";
import { error, type AgreementMarkdown, type Issue, type Role, type Variable } from "./model";
import { readValue } from "./values";

const identifier = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_FRONTMATTER_BYTES = 64 * 1024;
const MAX_YAML_DEPTH = 8;
export const MAX_VARIABLES = 50;
const rootKeys = ["title", "paper", "signing_order", "roles", "variables"];
const roleKeys = ["id", "label", "kind"];
const variableKeys = ["label", "multiline", "required", "default"];
const identifierFix = "Use a lowercase ASCII letter followed by up to 31 lowercase letters, digits, or underscores.";
type Metadata = Pick<AgreementMarkdown, "title" | "paper" | "signInOrder"> & {
  roles: Map<string, { role: Role; line: number }>;
  variables: Map<string, Variable>;
};

export function readFrontmatter(yaml: string, issues: Issue[]): Metadata | undefined {
  const lines = new LineCounter();
  const invalid = (message: string, line: number) => issues.push(error("FRONTMATTER_INVALID", message, line));
  if (Buffer.byteLength(yaml) > MAX_FRONTMATTER_BYTES) {
    invalid(`Shorten the YAML frontmatter to at most ${MAX_FRONTMATTER_BYTES} UTF-8 bytes.`, 1);
    return;
  }
  const tokens = [...new Parser(lines.addNewLine).parse(yaml)];
  // Inspect the concrete syntax tree before the composer recurses into collections.
  for (const token of tokens) {
    if (token.type !== "document") continue;
    const pending = [{ node: token.value, depth: 1 }];
    while (pending.length) {
      const { node, depth } = pending.pop()!;
      if (!CST.isCollection(node)) continue;
      if (depth > MAX_YAML_DEPTH) {
        invalid(`Reduce YAML nesting to at most ${MAX_YAML_DEPTH} levels of mappings and lists.`, lines.linePos(node.offset).line + 1);
        return;
      }
      for (const { key, value } of node.items) {
        if (key) pending.push({ node: key, depth: depth + 1 });
        if (value) pending.push({ node: value, depth: depth + 1 });
      }
    }
  }
  const [document, extra] = new Composer({ schema: "core", stringKeys: true }).compose(tokens, true, yaml.length);
  if (!document || extra) {
    invalid("Write the frontmatter as one YAML document.", 1);
    return;
  }
  const lineOf = (node: unknown, fallback = 2) => isNode(node) && node.range ? lines.linePos(node.range[0]).line + 1 : fallback;
  for (const issue of [...document.errors, ...document.warnings]) {
    invalid(`Correct the YAML frontmatter. ${issue.message}`, lines.linePos(issue.pos[0]).line + 1);
  }
  if (issues.length) return;

  const nodes: unknown[] = [document.contents];
  while (nodes.length) {
    const node = nodes.pop();
    if (isAlias(node) || (isNode(node) && (node.tag || ("anchor" in node && node.anchor)))) {
      invalid("Write frontmatter as plain YAML mappings, sequences, and values. Remove anchors, aliases, and explicit tags.", lineOf(node));
      return;
    }
    if (isCollection(node)) {
      for (const item of node.items) nodes.push(item);
    }
    if (isPair(node)) nodes.push(node.key, node.value);
  }

  function mapping(node: unknown, keys: string[] | null, name: string, line: number) {
    if (!isMap(node)) {
      invalid(`Set ${name} to a YAML mapping.`, line);
      return;
    }
    const map = new Map<string, { node: unknown; line: number }>();
    for (const pair of node.items) {
      if (!isScalar(pair.key) || typeof pair.key.value !== "string") continue;
      const key = pair.key.value;
      const keyLine = lineOf(pair.key, line);
      if (keys && !keys.includes(key)) {
        issues.push(error("UNKNOWN_KEY", `Remove ${JSON.stringify(key)} from ${name} or use one of ${keys.join(", ")}.`, keyLine));
      } else {
        map.set(key, { node: pair.value, line: keyLine });
      }
    }
    return map;
  }

  type Entry = { node: unknown; line: number } | undefined;
  const scalar = (entry: Entry) => isScalar(entry?.node) ? entry.node.value : undefined;
  function label(entry: Entry, name: string, fallback: number) {
    const value = scalar(entry);
    if (isLabel(value)) return value.trim();
    invalid(`Set ${name} to a nonblank string of at most 255 characters on one line, without control characters.`, entry?.line ?? fallback);
  }
  function boolean(entry: Entry, name: string, fallback: boolean) {
    if (!entry) return fallback;
    const value = scalar(entry);
    if (typeof value === "boolean") return value;
    invalid(`Set ${name} to the YAML boolean true or false.`, entry.line);
    return fallback;
  }

  const root = mapping(document.contents, rootKeys, "frontmatter", 2);
  if (!root) return;
  const titleEntry = root.get("title");
  const title = label(titleEntry, "title", 2);
  if (title && webLink.test(title)) {
    issues.push(error("TITLE_HAS_LINK", "Remove web links from title. The title appears in signing invitations.", titleEntry?.line ?? 2));
  }
  const paperEntry = root.get("paper");
  const paper = paperEntry ? scalar(paperEntry) : "a4";
  if (paper !== "a4" && paper !== "letter") invalid("Set paper to a4 or letter.", paperEntry?.line ?? 2);
  const signInOrder = boolean(root.get("signing_order"), "signing_order", false);

  const roles = new Map<string, { role: Role; line: number }>();
  const roleEntry = root.get("roles");
  const roleNode = roleEntry?.node;
  if (!isSeq(roleNode) || !roleNode.items.length) {
    invalid("Set roles to a nonempty YAML list of role mappings.", roleEntry?.line ?? 2);
  } else if (roleNode.items.length > 100) {
    issues.push(error("LIMIT_EXCEEDED", "Keep at most 100 roles.", lineOf(roleNode.items[100])));
  } else {
    for (const item of roleNode.items) {
      const line = lineOf(item, roleEntry?.line);
      const entry = mapping(item, roleKeys, "a role", line);
      if (!entry) continue;
      const idEntry = entry.get("id");
      const id = scalar(idEntry);
      const roleLabel = label(entry.get("label"), "role label", line);
      const kindEntry = entry.get("kind");
      const kind = kindEntry ? scalar(kindEntry) : "signer";
      if (kind !== "signer" && kind !== "copy") invalid("Set role kind to signer or copy.", kindEntry?.line ?? line);
      if (typeof id !== "string" || !identifier.test(id)) {
        invalid(`Set a valid role id. ${identifierFix}`, idEntry?.line ?? line);
      } else if (roles.has(id)) {
        issues.push(error("DUPLICATE_ROLE_ID", `Role ${JSON.stringify(id)} is already declared. Give this role a unique id.`, idEntry?.line ?? line));
      } else if (roleLabel && (kind === "signer" || kind === "copy")) {
        roles.set(id, { role: { id, label: roleLabel, kind }, line: idEntry?.line ?? line });
      }
    }
    if (roles.size === roleNode.items.length) {
      const signers = [...roles.values()].filter(({ role }) => role.kind === "signer");
      const copies = [...roles.values()].filter(({ role }) => role.kind === "copy");
      if (!signers.length) issues.push(error("SIGNER_ROLE_REQUIRED", "Declare at least one role of kind signer.", roleEntry?.line));
      if (signers.length > 50) issues.push(error("LIMIT_EXCEEDED", "Keep at most 50 signer roles.", signers[50].line));
      if (copies.length > 50) issues.push(error("LIMIT_EXCEEDED", "Keep at most 50 copy roles.", copies[50].line));
    }
  }

  const variables = new Map<string, Variable>();
  const variableEntry = root.get("variables");
  if (variableEntry) {
    const declarations = mapping(variableEntry.node, null, "variables", variableEntry.line);
    if (declarations && declarations.size > MAX_VARIABLES) {
      issues.push(error("LIMIT_EXCEEDED", `Keep at most ${MAX_VARIABLES} variables.`, [...declarations.values()][MAX_VARIABLES].line));
    } else if (declarations) {
      for (const [id, { node, line }] of declarations) {
        if (!identifier.test(id)) {
          invalid(`Set a valid variable id. ${identifierFix}`, line);
          continue;
        }
        const entry = mapping(node, variableKeys, `variable ${JSON.stringify(id)}`, line);
        if (!entry) continue;
        const variableLabel = label(entry.get("label"), "variable label", line);
        const multiline = boolean(entry.get("multiline"), "multiline", false);
        const required = boolean(entry.get("required"), "required", true);
        if (!variableLabel) continue;
        const variable: Variable = { id, label: variableLabel, multiline, required, line };
        const defaultEntry = entry.get("default");
        if (defaultEntry) {
          variable.default = readValue(variable, scalar(defaultEntry), issues, lineOf(defaultEntry.node, defaultEntry.line), true);
        }
        variables.set(id, variable);
      }
    }
  }

  if (issues.length || !title || (paper !== "a4" && paper !== "letter")) return;
  return { title, paper, signInOrder, roles, variables };
}
