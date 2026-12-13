import { t } from "@/i18n";
import type { FieldType } from "@/lib/data/types";
import { error, type ExpectedField, type FieldSize, type Issue, type Role } from "./model";

const sizes = ["sm", "md", "lg", "full"] as const;
const dimensions = {
  signature: { sm: [160, 48], md: [264, 60], lg: [320, 72], full: [632, 72] },
  initials: { sm: [88, 36], md: [104, 44], lg: [144, 52], full: [632, 52] },
  standard: { sm: [184, 40], md: [240, 40], lg: [312, 48], full: [632, 48] },
  checkbox: { sm: [36, 36], md: [36, 36], lg: [36, 36], full: [36, 36] },
} as const satisfies Record<string, Record<FieldSize, readonly [number, number]>>;

const fieldTypes = {
  signature: ["signature", "md"],
  initials: ["initials", "sm"],
  full_name: ["standard", "md"],
  email: ["standard", "md"],
  company: ["standard", "md"],
  job_title: ["standard", "md"],
  date_signed: ["standard", "sm"],
  date: ["standard", "sm"],
  text: ["standard", "md"],
  checkbox: ["checkbox", "sm"],
} as const satisfies Record<FieldType, readonly [keyof typeof dimensions, FieldSize]>;

const attributes = new Set(["role", "id", "label", "required", "size"]);
const fieldId = /^[a-z][a-z0-9_-]{0,63}$/;

export function isLabel(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 255 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

type PendingField = Omit<ExpectedField, "id"> & { id?: string };

export function readField(
  tag: string, line: number, roles: ReadonlyMap<string, Role>, issues: Issue[],
): PendingField | undefined {
  const [type] = tag.trim().split(/\s+/, 1);
  if (type === "page-break") {
    issues.push(error("INVALID_FIELD_TAG", "Put [[page-break]] on its own top-level line.", line));
    return;
  }
  if (!Object.hasOwn(fieldTypes, type)) {
    issues.push(error("UNKNOWN_FIELD_TYPE", `Field type ${JSON.stringify(type)} is unknown. Use ${Object.keys(fieldTypes).join(", ")}.`, line));
    return;
  }
  const fieldType = type as FieldType;
  const body = tag.trim().slice(type.length);
  const attribute = /[ \t]+([A-Za-z_][A-Za-z0-9_-]*)=("(?:[^"\\]|\\["\\])*"|[^\s"=\[\]]+)/y;
  const parsed = new Map<string, string>();
  const issueCount = issues.length;
  while (attribute.lastIndex < body.length) {
    const match = attribute.exec(body);
    if (!match) {
      issues.push(error("INVALID_FIELD_TAG", 'Write field attributes as name=value. Double-quote label and escape quotes or backslashes with a backslash.', line));
      return;
    }
    const [, name, value] = match;
    if (!attributes.has(name)) {
      issues.push(error("UNKNOWN_FIELD_ATTRIBUTE", `Remove ${JSON.stringify(name)} or use role, id, label, required, or size.`, line));
    } else if (parsed.has(name)) {
      issues.push(error("INVALID_FIELD_TAG", `Keep only one ${name}= attribute in this field.`, line));
    } else {
      parsed.set(name, value);
    }
  }

  const role = parsed.get("role");
  const id = parsed.get("id");
  const rawLabel = parsed.get("label");
  const required = parsed.get("required");
  const [dimension, defaultSize] = fieldTypes[fieldType];
  const size = parsed.get("size") ?? defaultSize;
  const label = rawLabel === undefined ? t(`editor.fieldType.${fieldType}`) : rawLabel.slice(1, -1).replace(/\\(["\\])/g, "$1");

  if (!role) {
    issues.push(error("INVALID_FIELD_TAG", "Add role= followed by a declared signer role id.", line));
  } else if (!roles.has(role)) {
    issues.push(error("UNDECLARED_ROLE", `Declare signer role ${JSON.stringify(role)} in roles or point this field to a declared signer.`, line));
  } else if (roles.get(role)?.kind === "copy") {
    issues.push(error("COPY_ROLE_FIELD", `Assign this field to a signer. Copy role ${JSON.stringify(role)} only receives the signed document.`, line));
  }
  if (id !== undefined && !fieldId.test(id)) {
    issues.push(error("INVALID_FIELD_TAG", "Use a field id starting with a lowercase ASCII letter, then up to 63 lowercase letters, digits, underscores, or hyphens.", line));
  }
  if (rawLabel !== undefined && (!rawLabel.startsWith('"') || !isLabel(label))) {
    issues.push(error("INVALID_FIELD_TAG", 'Write label="…" with a nonblank single line of at most 255 characters and no control characters.', line));
  }
  if (required !== undefined && required !== "true" && required !== "false") {
    issues.push(error("INVALID_FIELD_TAG", "Set required=true or required=false.", line));
  } else if (required === "false" && (fieldType === "signature" || fieldType === "initials")) {
    issues.push(error("FIELD_CANNOT_BE_OPTIONAL", "Signature and initials fields are always filled when the signer finishes. Move optional content to a separate agreement or use a checkbox or text field.", line));
  }
  if (!sizes.some((allowed) => allowed === size)) {
    issues.push(error("INVALID_FIELD_TAG", "Set size=sm, size=md, size=lg, or size=full.", line));
  }
  if (!role || issues.length !== issueCount) return;

  const [cssWidth, cssHeight] = dimensions[dimension][size as FieldSize];
  return { id, type: fieldType, role, label: label.trim(), required: required !== "false", size: size as FieldSize, cssWidth, cssHeight };
}
