import MarkdownIt, { type Token } from "markdown-it";
import { error, type AgreementMarkdown, type DocumentResult, type Issue, type ResolvedAgreementMarkdown, type Variable } from "./model";

export function readValue(
  variable: Variable, input: unknown, issues: Issue[], line: number, fromDefault = false,
): string | undefined {
  const key = `${fromDefault ? "Default for" : "Value for"} {{${variable.id}}}`;
  const limit = variable.multiline ? 4000 : 255;
  if (typeof input !== "string") {
    issues.push(error("INVALID_VALUE", `${key} must be text. Supply a string.`, line));
    return;
  }
  // Each permitted character occupies at most two UTF-16 code units, including a CRLF pair.
  if (input.length > limit * 2) {
    issues.push(error("VALUE_TOO_LONG", `${key} exceeds ${limit} characters. Shorten it to ${limit} characters or fewer.`, line));
    return;
  }
  const value = input.replace(/\r\n/g, "\n");
  if ([...value].length > limit) {
    issues.push(error("VALUE_TOO_LONG", `${key} exceeds ${limit} characters. Shorten it to ${limit} characters or fewer.`, line));
    return;
  }
  const singleLine = variable.multiline ? value.replace(/\n/g, "") : value;
  if (/\p{Cc}/u.test(singleLine) || (!variable.multiline && /[\p{Zl}\p{Zp}]/u.test(value))) {
    const fix = variable.multiline ? "Remove control characters and use LF or CRLF for line breaks." : "Supply one line of text without control characters.";
    issues.push(error("INVALID_VALUE", `${key} contains disallowed characters. ${fix}`, line));
    return;
  }
  if (variable.required && !value.trim()) {
    issues.push(error(fromDefault ? "INVALID_VALUE" : "MISSING_VALUE", `${key} is required. Supply nonblank text.`, line));
    return;
  }
  return value;
}

function substitute(token: Token, values: ReadonlyMap<string, string>): Token {
  if (token.type !== "inline" || !token.children?.some((child) => child.type === "agreement_variable")) return token;
  return Object.assign(new MarkdownIt.Token(token.type, token.tag, token.nesting), token, {
    children: token.children.map((child) => {
      if (child.type !== "agreement_variable") return child;
      const text = new MarkdownIt.Token("agreement_value", "", 0);
      text.content = values.get(child.content) ?? "";
      return text;
    }),
  });
}

export function applyValues(model: AgreementMarkdown, values: Readonly<Record<string, unknown>> = {}): DocumentResult<ResolvedAgreementMarkdown> {
  const issues: Issue[] = [];
  const declared = new Set(model.variables.map(({ id }) => id));
  const resolved = new Map<string, string>();
  for (const id of Object.keys(values)) {
    if (!declared.has(id)) {
      issues.push(error("UNDECLARED_VARIABLE", `Remove the value for ${JSON.stringify(id)} or declare that variable in frontmatter.`));
    }
  }
  for (const variable of model.variables) {
    const { id, firstUseLine, line, required } = variable;
    if (Object.hasOwn(values, id)) {
      const value = readValue(variable, values[id], issues, firstUseLine ?? line);
      if (value !== undefined) resolved.set(id, value);
    } else if (variable.default !== undefined) {
      resolved.set(id, variable.default);
    } else if (required && firstUseLine !== undefined) {
      issues.push(error("MISSING_VALUE", `Supply a nonblank value for {{${id}}} or define a default in frontmatter.`, firstUseLine));
    }
  }
  if (issues.length) return { model: null, issues };
  return { model: { ...model, body: model.body.map((token) => substitute(token, resolved)), valuesApplied: true }, issues };
}
