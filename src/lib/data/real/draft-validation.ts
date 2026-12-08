import { z } from "zod";
import { t } from "@/i18n";
import type { Agreement, AgreementField, AgreementSigner } from "@/lib/data/types";
import { checkRequiredSignatureFields, getAutoFilledSignerValue, isValidEmail, normalizeEmail } from "@/lib/domain/rules";
import { signerFieldValueOverlap } from "@/lib/domain/templates";
import { validateFieldTextForPdf, validatePrintableNameForPdf } from "@/lib/pdf/fit";
import type { PdfPageSize } from "@/lib/pdf/geometry";
import { isPublicId } from "./public-id";

const id = z.string().trim().min(1).max(128);
const email = z.string().trim().max(254).refine(
  (value) => isValidEmail(value) && !/[,\p{C}<>";()\\]/u.test(value),
);
const printableLine = z.string().trim().max(255).refine((value) => !/\p{Cc}/u.test(value));
const fieldType = z.enum([
  "signature", "initials", "full_name", "email", "company", "job_title",
  "date_signed", "date", "text", "checkbox",
]);
const field = z.object({
  id, type: fieldType, label: printableLine.min(1).optional(), signerId: id, required: z.boolean(),
  rect: z.object({
    page: z.number().int().positive(),
    x: z.number().nonnegative(), y: z.number().nonnegative(),
    width: z.number().positive(), height: z.number().positive(),
  }),
});
const signer = z.object({
  id, name: printableLine.min(1), email, colorSlot: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
});
export const signerCorrectionInput = signer.pick({ name: true, email: true }).extend({
  identityVersion: z.number().int().nonnegative(),
}).refine(({ name }) => hasPrintableName(name));
export const copyRecipientInput = z.object({ name: printableLine.optional(), email });
const recipient = copyRecipientInput.extend({ id });

export const draftSchema = z.object({
  title: printableLine.min(1),
  folderId: z.uuid().nullable().optional(),
  signInOrder: z.boolean().optional(),
  documentId: z.string().refine(isPublicId),
  subject: printableLine.optional(),
  message: z.string().trim().max(5000).refine((value) => !value.includes("\0")).optional(),
  fields: z.array(field).max(1000).optional(),
  signers: z.array(signer).max(50).optional(),
  copyRecipients: z.array(recipient).max(50).optional(),
});
export const patchSchema = draftSchema.partial();
export type ParsedDraft = z.infer<typeof draftSchema>;

export function hasPrintableName(name: string) {
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) && validatePrintableNameForPdf(name).ok;
}

export function signerIdentityFieldFits(item: AgreementField, signer: Pick<AgreementSigner, "name" | "email" | "initials">) {
  const value = item.type === "initials" ? signer.initials : getAutoFilledSignerValue(item.type, signer);
  return value === undefined || (hasPrintableName(value) && validateFieldTextForPdf(item, value).ok);
}

export function validateSend(
  agreement: Pick<Agreement, "signers" | "fields" | "copyRecipients" | "senderValues">,
  pages: readonly PdfPageSize[],
): string | null {
  const signers = new Map(agreement.signers.map((item) => [item.id, item]));
  const addresses = [...agreement.signers, ...agreement.copyRecipients].map((person) => normalizeEmail(person.email));
  if (new Set(addresses).size !== addresses.length ||
    signers.size !== agreement.signers.length ||
    new Set(agreement.fields.map((item) => item.id)).size !== agreement.fields.length) {
    return t("b2.invalidDraft");
  }
  if (!agreement.signers.every((item) => hasPrintableName(item.name)) ||
      !agreement.copyRecipients.every((item) => !item.name || hasPrintableName(item.name))) {
    return t("wizard.people.signerNameUnsupported");
  }
  if (!checkRequiredSignatureFields(agreement).canProceed) return t("b2.signatureRequired");

  for (const item of agreement.fields) {
    const owner = signers.get(item.signerId);
    if (!owner || !field.safeParse(item).success) return t("b2.invalidDraft");
    const { page, x, y, width, height } = item.rect;
    const size = pages[page - 1];
    if (!size || width > size.width - x || height > size.height - y) {
      return t("b2.fieldOutsidePage", { page });
    }
    if (!signerIdentityFieldFits(item, owner)) {
      return t("b2.identityFieldInvalid", { name: owner.name });
    }
  }
  return signerFieldValueOverlap(agreement.fields, agreement.senderValues ?? []) ?? null;
}
