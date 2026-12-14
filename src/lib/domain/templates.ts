import { z } from "zod";
import { t } from "@/i18n";
import type { SignerColorSlot, DraftFieldInput, FieldRectPdfPoints, FieldType } from "@/lib/data/types";
import { fieldsThatFitReplacement } from "./agreement-closure";
import { saveInFolder } from "./library";
import { clampPdfRect, DEFAULT_FIELD_DIMENSIONS_PT, type PdfPageSize } from "@/lib/pdf/geometry";

const line = z.string().trim().min(1).max(255).refine((value) => !/\p{Cc}/u.test(value));
const id = z.string().trim().min(1).max(128);
const folderId = z.uuid().nullable();
const person = z.object({ name: line, email: z.string().trim().max(254).email() });
const rect = z.object({
  page: z.number().int().positive(),
  x: z.number().nonnegative(), y: z.number().nonnegative(),
  width: z.number().positive(), height: z.number().positive(),
});
const signerField = z.object({
  id, rect, label: line.optional(), required: z.boolean(), signerId: id,
  type: z.enum(["signature", "initials", "full_name", "email", "company", "job_title", "date_signed", "date", "text", "checkbox"]),
});
const valueField = z.object({ id, rect, label: line });
export const senderValueSchema = valueField.extend({ value: z.string().trim().max(255).refine((value) => !/\p{Cc}/u.test(value)) });
export const MAX_TEMPLATE_ROLES = 100;
export const MAX_TEMPLATE_SENDER_FIELDS = 1000;
export const templateDefinitionSchema = z.object({
  roles: z.array(z.object({ id, label: line, kind: z.enum(["signer", "copy"]), defaultPerson: person.optional() })).max(MAX_TEMPLATE_ROLES),
  fields: z.array(signerField).max(1000),
  values: z.array(valueField).max(MAX_TEMPLATE_SENDER_FIELDS),
  signInOrder: z.boolean(),
}).superRefine(({ roles, fields, values }, ctx) => {
  const signers = new Set(roles.filter(({ kind }) => kind === "signer").map((role) => role.id));
  const signatures = new Set(fields.filter(({ type, required }) => type === "signature" && required).map(({ signerId }) => signerId));
  if (!signers.size || signers.size > 50 || roles.length - signers.size > 50 ||
      new Set(roles.map((role) => role.id)).size !== roles.length ||
      new Set([...fields, ...values].map((field) => field.id)).size !== fields.length + values.length ||
      fields.some(({ signerId }) => !signers.has(signerId)) ||
      [...signers].some((signerId) => !signatures.has(signerId))) {
    ctx.addIssue({ code: "custom", message: "Invalid template roles or fields" });
  }
});
export const markdownTemplateDefinitionSchema = z.object({
  roles: z.array(templateDefinitionSchema.shape.roles.element.omit({ defaultPerson: true })),
  variables: z.array(z.object({
    id: z.string(), label: z.string(), multiline: z.boolean(), required: z.boolean(), default: z.string().optional(),
  })),
});
export const templateSettingsSchema = z.object({
  name: line, language: line, folderId, saveFolderId: folderId.optional(),
  definition: templateDefinitionSchema,
}).superRefine(({ definition }, ctx) => {
  const message = templateValueOverlap(definition);
  if (message) ctx.addIssue({ code: "custom", message, params: { valueOverlap: true } });
});
export const templateUseSchema = z.object({
  revision: z.number().int().nonnegative(),
  people: z.record(id, z.object({ name: z.string().trim().max(255), email: z.string().trim().max(254) })),
  values: z.record(id, senderValueSchema.shape.value),
  folderId: folderId.optional(),
  replacementId: z.uuid().optional(),
  droppedIds: z.array(id).max(2000).optional(),
});
export const templateSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upload"), id: z.uuid() }),
  z.object({ kind: z.literal("library"), id: z.uuid(), version: z.uuid().optional() }),
  z.object({ kind: z.literal("agreement"), id: z.uuid() }),
]);

export type TemplateSettings = z.infer<typeof templateSettingsSchema>;
export type TemplateDefinition = z.infer<typeof templateDefinitionSchema>;
export type MarkdownTemplateDefinition = z.infer<typeof markdownTemplateDefinitionSchema>;
export type TemplatePerson = z.infer<typeof person>;
export type TemplateRole = TemplateDefinition["roles"][number];
export type ValueField = z.infer<typeof valueField>;
export type SenderValue = z.infer<typeof senderValueSchema>;
export type TemplateUse = z.infer<typeof templateUseSchema>;
export type TemplateSource = z.infer<typeof templateSourceSchema>;

function overlapsVertically(a: FieldRectPdfPoints, b: FieldRectPdfPoints) {
  return a.y < b.y + b.height && b.y < a.y + a.height;
}

function rectanglesOverlap(a: FieldRectPdfPoints, b: FieldRectPdfPoints) {
  return a.page === b.page && overlapsVertically(a, b) && a.x < b.x + b.width && b.x < a.x + a.width;
}

type SignerFieldPosition = Pick<DraftFieldInput, "rect" | "label" | "type">;

function overlappingSignerLabel(value: ValueField, fields: readonly SignerFieldPosition[]) {
  const field = fields.find(({ rect }) => rectanglesOverlap(value.rect, rect));
  return field && (field.label || t(`editor.fieldType.${field.type}`));
}

export function signerFieldValueOverlap(fields: readonly SignerFieldPosition[], values: readonly ValueField[]) {
  for (const value of values) {
    const other = overlappingSignerLabel(value, fields);
    if (other !== undefined) {
      return t("editor.senderValueOverlap", { value: value.label, other, page: value.rect.page });
    }
  }
}

export function templateValueOverlap({ fields, values }: Pick<TemplateDefinition, "fields" | "values">) {
  for (const [index, value] of values.entries()) {
    const otherLabel = overlappingSignerLabel(value, fields)
      ?? values.slice(index + 1).find(({ rect }) => rectanglesOverlap(value.rect, rect))?.label;
    if (otherLabel !== undefined) {
      return t("templates.valueOverlap", { value: value.label, other: otherLabel, page: value.rect.page });
    }
  }
}

export function nextTemplateFieldRect(
  page: number, size: PdfPageSize, type: FieldType, items: readonly { rect: FieldRectPdfPoints }[],
  preferred?: FieldRectPdfPoints,
) {
  const start = preferred ?? clampPdfRect({ page, x: 56, y: size.height / 2, ...DEFAULT_FIELD_DIMENSIONS_PT[type] }, size, type);
  const occupied = items.map(({ rect }) => rect).filter((rect) => rect.page === page);
  const maxY = size.height - start.height;
  const rows = new Set([start.y, ...occupied.flatMap(({ y, height }) => [y - start.height, y + height]), 0, maxY]);
  const candidates = [...rows].filter((y) => y >= 0 && y <= maxY).sort((a, b) => Math.abs(a - start.y) - Math.abs(b - start.y));
  for (const y of candidates) {
    const rect = { ...start, y };
    if (!occupied.some((obstacle) => rectanglesOverlap(rect, obstacle))) return rect;
  }
  // At each feasible height, scan from the left edge, skipping occupied horizontal spans.
  const leftToRight = occupied.sort((a, b) => a.x - b.x);
  for (const y of candidates) {
    const rect = { ...start, x: 0, y };
    for (const obstacle of leftToRight) {
      if (rectanglesOverlap(rect, obstacle)) rect.x = obstacle.x + obstacle.width;
    }
    if (rect.x <= size.width - rect.width) return rect;
  }
}

const slots: readonly SignerColorSlot[] = [1, 2, 3, 4];

export function templateSignerSlot(index: number) {
  return slots[index % slots.length];
}

export function assignTemplateRoles(roles: readonly TemplateRole[], people: TemplateUse["people"]) {
  const personFor = (role: TemplateRole) => (Object.hasOwn(people, role.id) ? people[role.id] : role.defaultPerson)
    ?? { name: "", email: "" };
  return {
    signers: roles.filter(({ kind }) => kind === "signer").map((role, index) => ({
      ...personFor(role), id: role.id, colorSlot: templateSignerSlot(index),
    })),
    copyRecipients: roles.filter(({ kind }) => kind === "copy").map((role) => ({
      ...personFor(role), id: role.id,
    })),
  };
}

export function carryTemplateFields<F extends DraftFieldInput, V extends ValueField>(
  fields: readonly F[], values: readonly V[], pages: readonly PdfPageSize[],
) {
  const keptFields = fieldsThatFitReplacement(fields, pages);
  const keptValues = fieldsThatFitReplacement(values, pages);
  const keptIds = new Set([...keptFields, ...keptValues].map(({ id }) => id));
  return { fields: keptFields, values: keptValues, dropped: [...fields, ...values].filter(({ id }) => !keptIds.has(id)) };
}

export function templateAgreementFolder(
  template: Pick<TemplateSettings, "folderId" | "saveFolderId">, override?: string | null,
) {
  return saveInFolder(override, saveInFolder(template.saveFolderId, template.folderId));
}
