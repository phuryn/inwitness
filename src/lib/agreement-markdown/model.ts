import type { Token } from "markdown-it";
import type { FieldType } from "@/lib/data/types";

export type IssueCode =
  | "FRONTMATTER_MISSING" | "FRONTMATTER_INVALID" | "UNKNOWN_KEY" | "LIMIT_EXCEEDED"
  | "TITLE_HAS_LINK" | "MARKDOWN_INVALID" | "PLACEHOLDER_LIMIT" | "PAGE_BREAK_LIMIT"
  | "TABLE_COLUMN_LIMIT" | "BLOCK_NESTING_LIMIT"
  | "EXPANDED_TEXT_LIMIT" | "EXPANDED_LINE_BREAK_LIMIT" | "ISSUES_TRUNCATED"
  | "DUPLICATE_ROLE_ID" | "SIGNER_ROLE_REQUIRED" | "UNDECLARED_ROLE" | "COPY_ROLE_FIELD"
  | "SIGNER_MISSING_REQUIRED_SIGNATURE" | "UNDECLARED_VARIABLE" | "UNUSED_VARIABLE" | "BRACKET_PLACEHOLDER"
  | "MISSING_VALUE" | "INVALID_VALUE" | "VALUE_TOO_LONG" | "UNKNOWN_FIELD_TYPE"
  | "UNKNOWN_FIELD_ATTRIBUTE" | "INVALID_FIELD_TAG" | "FIELD_CANNOT_BE_OPTIONAL" | "DUPLICATE_FIELD_ID"
  | "IMAGE_NOT_SUPPORTED" | "INVALID_KEEP_TOGETHER" | "INVALID_TABLE_ROW" | "FIELD_IN_TABLE_HEADER"
  | "FIELD_MISSING" | "UNEXPECTED_FIELD" | "FIELD_OUT_OF_BOUNDS" | "FIELD_TOO_SMALL"
  | "FIELD_SPLIT_ACROSS_PAGE" | "FIELD_OVERLAP" | "FIELD_CLIPPED" | "SIGNATURE_ALONE_ON_LAST_PAGE"
  | "RENDER_BUSY" | "RENDER_FAILED" | "PDF_INVALID" | "PDF_PAGE_LIMIT" | "PDF_TOO_LARGE" | "PREVIEW_PAGE_OUT_OF_RANGE";

export interface Issue {
  code: IssueCode;
  severity: "error" | "warning";
  message: string;
  line?: number;
  text?: string;
}

export type DocumentResult<Model> = { model: Model | null; issues: Issue[] };

export interface Role {
  id: string;
  label: string;
  kind: "signer" | "copy";
}

export interface Variable {
  id: string;
  label: string;
  multiline: boolean;
  required: boolean;
  default?: string;
  line: number;
  firstUseLine?: number;
}

export type FieldSize = "sm" | "md" | "lg" | "full";

export interface ExpectedField {
  id: string;
  type: FieldType;
  role: string;
  label: string;
  required: boolean;
  size: FieldSize;
  cssWidth: number;
  cssHeight: number;
}

interface AgreementMarkdownDocument {
  title: string;
  paper: "a4" | "letter";
  signInOrder: boolean;
  roles: readonly Role[];
  variables: readonly Variable[];
  fields: readonly ExpectedField[];
  body: readonly Token[];
  bodyLineBreaks: number;
}

export interface AgreementMarkdown extends AgreementMarkdownDocument {
  valuesApplied: false;
}

export interface ResolvedAgreementMarkdown extends AgreementMarkdownDocument {
  valuesApplied: true;
}

export function error(code: IssueCode, message: string, line?: number): Issue {
  return { code, severity: "error", message, line };
}
