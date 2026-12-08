import { en, type TranslationKey } from "./en";

export type { TranslationKey };

export function t(
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  let template: string = en[key];
  if (!params) return template;
  for (const [paramKey, value] of Object.entries(params)) {
    template = template.replaceAll(`{${paramKey}}`, String(value));
  }
  return template;
}

const dateTimes = new Map<string, Intl.DateTimeFormat>();

function workspaceDateParts(iso: string, timeZone: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  let formatter = dateTimes.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone, day: "numeric", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
    });
    dateTimes.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
  if (parts.timeZoneName.startsWith("GMT")) {
    const alternative = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
      .formatToParts(date).find(({ type }) => type === "timeZoneName")?.value;
    if (alternative && !alternative.startsWith("GMT")) parts.timeZoneName = alternative;
  }
  return parts;
}

export function formatDate(iso: string, timeZone = "UTC"): string {
  const parts = workspaceDateParts(iso, timeZone);
  return parts ? `${parts.day} ${parts.month.slice(0, 3)} ${parts.year}` : iso;
}

export function formatShortDate(iso: string, timeZone = "UTC"): string {
  const parts = workspaceDateParts(iso, timeZone);
  return parts ? `${parts.day} ${parts.month.slice(0, 3)}` : iso;
}

export function formatDateTime(iso: string, timeZone = "UTC", showZone = true): string {
  const parts = workspaceDateParts(iso, timeZone);
  return parts ? `${parts.day} ${parts.month.slice(0, 3)} ${parts.year}, ${parts.hour}:${parts.minute}${showZone ? ` ${parts.timeZoneName}` : ""}` : iso;
}

export function formatShortDateTime(iso: string, timeZone = "UTC", showZone = true): string {
  const parts = workspaceDateParts(iso, timeZone);
  return parts ? `${parts.day} ${parts.month.slice(0, 3)}, ${parts.hour}:${parts.minute}${showZone ? ` ${parts.timeZoneName}` : ""}` : iso;
}

export function workspaceCalendarDate(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Joins a list of names in natural English ("A", "A and B", "A, B and C").
 */
export function joinNames(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export { en };
