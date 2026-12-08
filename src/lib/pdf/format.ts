import { formatDate } from "@/i18n";
import type { AgreementField } from "@/lib/data";

const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats any date or date_signed field value into the app's canonical
 * "3 Dec 2026" display format (never raw ISO "2026-12-03").
 */
export function formatDateFieldValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (ISO_DATE_ONLY.test(trimmed)) {
    return formatDate(`${trimmed}T12:00:00Z`);
  }
  return formatDate(trimmed);
}

/**
 * Canonical string representation of a filled field value shared by
 * client overlays and PDF stamping so on-screen and downloaded PDFs match.
 */
export function formatStampedFieldText(field: AgreementField): string {
  if (
    field.value === undefined ||
    field.value === "" ||
    field.value === false
  ) {
    return "";
  }
  if (field.type === "checkbox") {
    return field.value === true ? "X" : "";
  }
  const str = String(field.value);
  if (field.type === "date_signed" || field.type === "date") {
    return formatDateFieldValue(str);
  }
  return str;
}
