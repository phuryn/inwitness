import MarkdownIt, { type StateBlock, type StateInline } from "markdown-it";
import type { IssueCode } from "./model";

const MAX_BLOCK_NESTING = 32;
export const markdown = new MarkdownIt("commonmark", { html: false, linkify: false, maxNesting: 64 }).enable("table");

export class MarkdownSourceError extends Error {
  constructor(readonly code: IssueCode, message: string, readonly line: number) {
    super(message);
  }
}

// markdown-it silently stops parsing blocks when it reaches maxNesting. Stop with a source line first.
const tokenize = markdown.block.tokenize;
markdown.block.tokenize = function (state, startLine, endLine) {
  if (state.level >= MAX_BLOCK_NESTING) {
    throw new MarkdownSourceError("LIMIT_EXCEEDED", "Reduce list and block quote nesting. The Markdown body is nested too deeply here.", startLine);
  }
  tokenize.call(this, state, startLine, endLine);
};

function tableColumns(state: StateBlock, line: number) {
  const start = state.bMarks[line] + state.tShift[line];
  const row = state.src.slice(start, state.eMarks[line]).trim();
  const cells = row.split(/(?<!\\)\|/);
  return cells.length - Number(cells[0] === "") - Number(cells.at(-1) === "");
}

// The table rule is first in the pinned parser. Keep its GFM parsing, and reject cells it would discard.
const [parseTable] = markdown.block.ruler.getRules("");
markdown.block.ruler.at("table", (state, startLine, endLine, silent) => {
  const matched = parseTable(state, startLine, endLine, silent);
  if (matched && !silent) {
    const columns = tableColumns(state, startLine);
    for (let line = startLine + 2; line < state.line; line++) {
      if (tableColumns(state, line) > columns) {
        throw new MarkdownSourceError("INVALID_TABLE_ROW", `Bring this row down to ${columns} cells or add matching columns to the header and separator. Escape literal pipes as \\|.`, line);
      }
    }
  }
  return matched;
}, { alt: ["paragraph", "reference"] });

const directives = new Map([
  [":::keep-together", "agreement_keep_open"],
  [":::", "agreement_keep_close"],
  ["[[page-break]]", "agreement_page_break"],
]);

markdown.block.ruler.before("table", "agreement_directive", (state, startLine, _endLine, silent) => {
  // A root table checks for a terminator with its table and tbody tokens still open.
  const endingTable = silent && state.parentType === "table" && state.blkIndent === 0;
  if ((!endingTable && state.level !== 0) || state.sCount[startLine] >= 4) return false;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const directive = directives.get(state.src.slice(start, state.eMarks[startLine]).trimEnd());
  if (!directive) return false;
  const lineStart = state.src.lastIndexOf("\n", start - 1) + 1;
  if (!/^ {0,3}$/.test(state.src.slice(lineStart, start))) return false;
  if (!silent) {
    state.push(directive, "", 0).map = [startLine, startLine + 1];
    state.line = startLine + 1;
  }
  return true;
}, { alt: ["paragraph", "reference", "blockquote"] });

// Paragraphs and headings carry a source map. Table cells inherit their row's map.
markdown.core.ruler.at("inline", (state) => {
  let rowLine = 0;
  for (const token of state.tokens) {
    if (token.type === "tr_open" && token.map) rowLine = token.map[0];
    if (token.type !== "inline" || !token.children) continue;
    state.env.agreementInlineLine = token.map?.[0] ?? rowLine;
    state.md.inline.parse(token.content, state.md, state.env, token.children);
  }
});

markdown.inline.State = class extends markdown.inline.State {
  private lineOffset = 0;
  private nextNewline = this.src.indexOf("\n");

  override push(type: string, tag: string, nesting: -1 | 0 | 1) {
    const token = super.push(type, tag, nesting);
    if (type === "image" || type.startsWith("agreement_")) {
      while (this.nextNewline !== -1 && this.nextNewline < this.pos) {
        this.lineOffset++;
        this.nextNewline = this.src.indexOf("\n", this.nextNewline + 1);
      }
      const line = Number(this.env.agreementInlineLine) + this.lineOffset;
      token.map = [line, line + 1];
    }
    return token;
  }
};

function fieldTag(state: StateInline, silent: boolean) {
  const start = state.pos;
  let end = start + 2;
  let quoted = false;
  while (end < state.posMax && state.src[end] !== "\n") {
    if (state.src[end] === '"') quoted = !quoted;
    if (quoted && state.src[end] === "\\" && /["\\]/.test(state.src[end + 1] ?? "")) end++;
    if (!quoted && state.src.startsWith("]]", end) && end + 2 <= state.posMax) {
      if (!silent) state.push("agreement_field", "", 0).content = state.src.slice(start + 2, end);
      state.pos = end + 2;
      return true;
    }
    end++;
  }
  if (!silent) state.push("agreement_unclosed_field", "", 0);
  state.pos = end;
  return true;
}

markdown.inline.ruler.before("link", "agreement_tag", (state, silent) => {
  if (state.src.startsWith("[[", state.pos) && state.pos + 2 <= state.posMax) return fieldTag(state, silent);
  if (!state.src.startsWith("{{", state.pos)) return false;
  const variable = /\{\{([a-z][a-z0-9_]{0,31})\}\}/y;
  variable.lastIndex = state.pos;
  const match = variable.exec(state.src);
  if (!match || variable.lastIndex > state.posMax) return false;
  if (!silent) state.push("agreement_variable", "", 0).content = match[1];
  state.pos = variable.lastIndex;
  return true;
});

// All link destinations become escaped text, including schemes that would be unsafe in an href.
markdown.validateLink = () => true;
