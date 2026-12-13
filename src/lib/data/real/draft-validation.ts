import { z } from "zod";
import { joinNames, t } from "@/i18n";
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

export type DraftProblem = { code: string; message: string; webMessage: string };

export function duplicateEmailRoles(people: readonly { id: string; email: string }[]) {
  const rolesByAddress = new Map<string, string[]>();
  for (const { id, email } of people) {
    const address = normalizeEmail(email);
    const roles = rolesByAddress.get(address);
    if (roles) roles.push(id);
    else rolesByAddress.set(address, [id]);
  }
  return [...rolesByAddress.values()].find((roles) => roles.length > 1);
}

export function duplicateEmailMessage(roles: readonly string[]) {
  return `Roles ${joinNames(roles.map((id) => JSON.stringify(id)))} share an email address. Each person on an agreement needs their own address.`;
}

export function checkDraftAssignments(
  signers: readonly Pick<AgreementSigner, "id" | "email">[],
  copies: readonly { id: string; email: string }[],
  fields: readonly Pick<AgreementField, "id" | "signerId">[],
): DraftProblem | null {
  const webMessage = t("b2.invalidDraft");
  const duplicate = duplicateEmailRoles([...signers, ...copies]);
  if (duplicate) return { code: "duplicate_email", message: duplicateEmailMessage(duplicate), webMessage };
  for (const group of [signers, copies, fields]) {
    const seen = new Set<string>();
    for (const { id } of group) {
      if (seen.has(id)) {
        return group === fields
          ? { code: "duplicate_field_id", message: `Field "${id}" is repeated. Give each field its own ID.`, webMessage }
          : { code: "duplicate_role_id", message: `Role "${id}" is repeated. Give each role its own ID.`, webMessage };
      }
      seen.add(id);
    }
  }
  return null;
}

export function unknownFieldRole(item: Pick<AgreementField, "id" | "signerId">): DraftProblem {
  return {
    code: "unknown_field_role", message: `Assign field "${item.id}" to a signer role. "${item.signerId}" is not a signer role.`,
    webMessage: t("b2.invalidDraft"),
  };
}

export function sendDraftProblem(
  agreement: Pick<Agreement, "signers" | "fields" | "copyRecipients" | "senderValues">,
  pages: readonly PdfPageSize[],
): DraftProblem | null {
  const assignments = checkDraftAssignments(agreement.signers, agreement.copyRecipients, agreement.fields);
  if (assignments) return assignments;
  const signers = new Map(agreement.signers.map((item) => [item.id, item]));
  const invalidName = agreement.signers.find(({ name }) => !hasPrintableName(name)) ??
    agreement.copyRecipients.find(({ name }) => name && !hasPrintableName(name));
  if (invalidName) {
    return {
      code: "invalid_person_name", message: `Use a printable name for role "${invalidName.id}".`,
      webMessage: t("wizard.people.signerNameUnsupported"),
    };
  }
  const signature = checkRequiredSignatureFields(agreement);
  if (!signature.canProceed) {
    return {
      code: "signature_required",
      message: signature.missingSigners.length
        ? `Add a required signature field for role(s) ${signature.missingSigners.map(({ id }) => JSON.stringify(id)).join(", ")}.`
        : "Add at least one signer role with a required signature field.",
      webMessage: t("b2.signatureRequired"),
    };
  }

  for (const item of agreement.fields) {
    const owner = signers.get(item.signerId);
    if (!owner) return unknownFieldRole(item);
    const parsed = field.safeParse(item);
    if (!parsed.success) {
      return {
        code: "invalid_field", message: `Fix "${parsed.error.issues[0].path.join(".")}" on field "${item.id}" for role "${owner.id}".`,
        webMessage: t("b2.invalidDraft"),
      };
    }
    const { page, x, y, width, height } = item.rect;
    const size = pages[page - 1];
    if (!size || width > size.width - x || height > size.height - y) {
      return {
        code: "field_outside_page", message: `Move field "${item.id}" for role "${owner.id}" inside page ${page}.`,
        webMessage: t("b2.fieldOutsidePage", { page }),
      };
    }
    if (!signerIdentityFieldFits(item, owner)) {
      return {
        code: "identity_field_invalid",
        message: `Use a printable ${item.type} that fits field "${item.id}" for role "${owner.id}", or enlarge the field.`,
        webMessage: t("b2.identityFieldInvalid", { name: owner.name }),
      };
    }
  }
  const overlap = signerFieldValueOverlap(agreement.fields, agreement.senderValues ?? []);
  return overlap ? { code: "sender_field_overlap", message: overlap, webMessage: overlap } : null;
}

export function validateSend(agreement: Parameters<typeof sendDraftProblem>[0], pages: readonly PdfPageSize[]) {
  return sendDraftProblem(agreement, pages)?.webMessage ?? null;
}

export function roleAssignmentMessage(roles: readonly { id: string }[], people: object) {
  const expected = new Set(roles.map(({ id }) => id));
  const missing = [...expected].filter((id) => !Object.hasOwn(people, id));
  const extra = Object.keys(people).filter((id) => !expected.has(id));
  return [
    missing.length && `Assign a person to role(s) ${missing.map((id) => JSON.stringify(id)).join(", ")}.`,
    extra.length && `Remove unknown role(s) ${extra.map((id) => JSON.stringify(id)).join(", ")}.`,
  ].filter(Boolean).join(" ");
}
