import { z } from "zod";
import { t, workspaceCalendarDate } from "@/i18n";
import type { AgreementField, AgreementSigner, SignatureStyle } from "@/lib/data/types";
import { DRAWN_FIELD_VALUE, type DrawnAdoption } from "@/lib/domain/drawn-signature";
import { getAutoFilledSignerValue, isFieldValueFilled, isReadOnlySignerField } from "@/lib/domain/rules";
import { SIGNATURE_STYLES } from "@/lib/domain/signature-styles";
import { validateFieldTextForPdf, validatePrintableNameForPdf } from "@/lib/pdf/fit";

type Values = Record<string, string | boolean>;
type SignerIdentity = Pick<AgreementSigner, "name" | "email" | "initials" | "consentedAt">;

export class SigningInputError extends Error {}

const revision = z.number().int().nonnegative();
export const signingOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("consent") }),
  z.object({ kind: z.literal("field"), revision,
    fieldId: z.string().min(1).max(128), value: z.union([z.string().max(1000), z.boolean()]) }),
  z.object({ kind: z.literal("style"), revision, style: z.enum(SIGNATURE_STYLES) }),
  z.strictObject({ kind: z.literal("drawn"), revision, signature: z.unknown(), initials: z.unknown().optional() }),
  z.object({ kind: z.literal("finish"), revision }),
]);

function isAdoptedField(field: AgreementField): field is AgreementField & { type: "signature" | "initials" } {
  return field.type === "signature" || field.type === "initials";
}

export function projectSignerField(
  field: AgreementField, signer: SignerIdentity, values: Values, style: SignatureStyle | null, drawn?: DrawnAdoption,
): AgreementField {
  const identity = getAutoFilledSignerValue(field.type, signer);
  const adopted = isAdoptedField(field)
    ? drawn?.[field.type] ? DRAWN_FIELD_VALUE : style ? signer[field.type === "signature" ? "name" : "initials"] : undefined
    : undefined;
  return { ...field, value: identity ?? adopted ?? (Object.hasOwn(values, field.id) ? values[field.id] : undefined) };
}

export function validateEditableValue(field: AgreementField, value: string | boolean) {
  if (isReadOnlySignerField(field.type) || isAdoptedField(field) ||
      typeof value !== (field.type === "checkbox" ? "boolean" : "string")) {
    throw new SigningInputError(t("b3.invalidField"));
  }
  if (typeof value !== "string") return value;
  const clean = value.trim();
  if (clean.length > 1000 || /\p{Cc}/u.test(clean) || (field.type === "date" && clean && !z.iso.date().safeParse(clean).success)) {
    throw new SigningInputError(t("b3.invalidField"));
  }
  validateText(field, clean);
  return clean;
}

function validateText(field: AgreementField, value: string) {
  if (isAdoptedField(field)) {
    if (!validatePrintableNameForPdf(value).ok) throw new SigningInputError(t("b3.invalidField"));
    return;
  }
  const result = validateFieldTextForPdf(field, value);
  if (result.ok) return;
  throw new SigningInputError(result.reason === "too_long"
    ? t("sign.fieldDialogTooLongError")
    : t("sign.fieldDialogUnsupportedCharsError", { chars: result.chars.join(" ") }));
}

export function validateFinish(
  fields: AgreementField[], signer: SignerIdentity, draft: Values, style: SignatureStyle | null,
  at: Date, timeZone: string, drawn?: DrawnAdoption,
): Values {
  if (!signer.consentedAt) throw new SigningInputError(t("sign.consent.agreeRequired"));
  if (Boolean(style) === Boolean(drawn) || !fields.some((field) => field.type === "signature")) {
    throw new SigningInputError(t("b3.signatureRequired"));
  }
  const values = new Map<string, string | boolean>();
  for (const field of fields) {
    if (drawn && isAdoptedField(field)) {
      if (!drawn[field.type]) throw new SigningInputError(t("sign.drawing.initialsRequired"));
      values.set(field.id, DRAWN_FIELD_VALUE);
      continue;
    }
    const projected = projectSignerField(field, signer, draft, style);
    if (field.type === "date_signed") projected.value = workspaceCalendarDate(at, timeZone);
    if (field.required && !isFieldValueFilled(projected)) throw new SigningInputError(t("b3.requiredFields"));
    if (typeof projected.value === "string") validateText(field, projected.value);
    if (projected.value !== undefined) values.set(field.id, projected.value);
  }
  return Object.fromEntries(values);
}
