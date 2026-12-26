import { describe, expect, it } from "vitest";
import { listFilterHref, readAgreementFilters, readLibraryKind, readTemplatesMine } from "@/lib/domain/list-filters";

const available = {
  folderIds: new Set(["folder-current"]),
  senderIds: new Set(["member-current"]),
  canFilterMetadata: true,
  canFilterDeadline: true,
};
const defaults = { folder: "*", sender: "", date: "", deadline: false };

describe("list URL filters", () => {
  it("reads a valid folder and sender id, a calendar date, and the deadline token", () => {
    const params = new URLSearchParams("view=waiting&folder=folder-current&sender=member-current&date=2028-02-29&deadline=week");
    expect(readAgreementFilters(params, available)).toEqual({
      folder: "folder-current", sender: "member-current", date: "2028-02-29", deadline: true,
    });
    expect(readAgreementFilters(new URLSearchParams("folder=root"), available).folder).toBe("root");
    expect(readAgreementFilters(params, { ...available, canFilterMetadata: false, canFilterDeadline: false })).toEqual(defaults);
  });

  it.each(["date=2027-02-29", "date=2026-02-31", "date=0000-01-01", "date=2026-2-3", "deadline=true", "folder=deleted&sender=departed"])(
    "defaults an unknown or stale %s", (query) => {
      expect(readAgreementFilters(new URLSearchParams(query), available)).toEqual(defaults);
    },
  );

  it("removes cleared parameters, keeping the view and fragment", () => {
    const href = listFilterHref("http://localhost/agreements?view=waiting&folder=folder-current&sender=member-current&date=2026-01-01&deadline=week#list", {
      folder: null, sender: null, date: null, deadline: null,
    });
    expect(href).toBe("/agreements?view=waiting#list");
    expect(readAgreementFilters(new URLSearchParams(), available)).toEqual(defaults);
  });

  it("reads fixed Library and Templates options and defaults unknown or cleared values", () => {
    for (const kind of ["documents", "agreements", "templates"]) {
      expect(readLibraryKind(new URLSearchParams({ kind }))).toBe(kind);
    }
    expect(readTemplatesMine(new URLSearchParams("owner=mine"))).toBe(true);
    expect(readLibraryKind(new URLSearchParams("kind=pdf"))).toBe("all");
    expect(readTemplatesMine(new URLSearchParams("owner=me"))).toBe(false);
    expect(listFilterHref("http://localhost/library/folder?kind=documents", { kind: null })).toBe("/library/folder");
    expect(listFilterHref("http://localhost/templates?owner=mine", { owner: null })).toBe("/templates");
  });
});
