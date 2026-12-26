const libraryKinds = ["all", "documents", "agreements", "templates"] as const;
export type LibraryKind = (typeof libraryKinds)[number];

type Params = Pick<URLSearchParams, "get">;

export function readLibraryKind(params: Params): LibraryKind {
  return libraryKinds.find((kind) => kind === params.get("kind")) ?? "all";
}

export function readTemplatesMine(params: Params): boolean {
  return params.get("owner") === "mine";
}

function isCalendarDate(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function readAgreementFilters(params: Params, options: {
  folderIds: ReadonlySet<string>;
  senderIds: ReadonlySet<string>;
  canFilterMetadata: boolean;
  canFilterDeadline: boolean;
}) {
  const folder = params.get("folder") ?? "";
  const sender = params.get("sender") ?? "";
  const date = params.get("date") ?? "";
  return {
    folder: options.canFilterMetadata && (folder === "root" || options.folderIds.has(folder)) ? folder : "*",
    sender: options.canFilterMetadata && options.senderIds.has(sender) ? sender : "",
    date: options.canFilterMetadata && isCalendarDate(date) ? date : "",
    deadline: options.canFilterDeadline && params.get("deadline") === "week",
  };
}

type FilterParam = "folder" | "sender" | "date" | "deadline" | "kind" | "owner";

export function listFilterHref(href: string, changes: Partial<Record<FilterParam, string | null>>) {
  const url = new URL(href);
  for (const [key, value] of Object.entries(changes)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url.pathname + url.search + url.hash;
}

export function selectListFilters(changes: Parameters<typeof listFilterHref>[1]) {
  const href = listFilterHref(window.location.href, changes);
  if (href !== window.location.pathname + window.location.search + window.location.hash) {
    window.history.pushState(null, "", href);
  }
}
