import { describe, expect, it } from "vitest";
import { folderDestinations, libraryName, saveInFolder } from "@/lib/domain/library";
import { agreementFileCopies, libraryFilePaths } from "@/lib/domain/library-files";
import { sha256, verifyDocumentFingerprint } from "@/lib/data/real/documents";

const root = { id: "parent", parentId: null, name: "Clients" };
const child = { id: "child", parentId: root.id, name: "Fernhill" };
const grandchild = { id: "grandchild", parentId: child.id, name: "Work" };
const folders = [grandchild, child, root];

describe("library rules", () => {
  it("offers the top and other branches but excludes the moving folder and all descendants", () => {
    expect(folderDestinations(folders, root.id)).toEqual([]);
    expect(folderDestinations(folders, child.id)).toEqual([
      { ...root, depth: 0, path: "Clients" },
    ]);
    expect(folderDestinations(folders).map(({ path }) => path)).toEqual(["Clients", "Clients / Fernhill", "Clients / Fernhill / Work"]);
  });

  it("normalizes names and rejects blank names, controls, separators and overlong names", () => {
    expect(libraryName("  Fernhill Studio ")).toBe("Fernhill Studio");
    for (const value of ["", " ", "a/b", "a\\b", "a\nb", "a".repeat(256)]) {
      expect(libraryName(value)).toBeNull();
    }
  });

  it("uses the source or starting folder and respects an explicit choice of the top", () => {
    expect(saveInFolder(undefined, child.id)).toBe(child.id);
    expect(saveInFolder(null, child.id)).toBeNull();
    expect(saveInFolder(root.id, child.id)).toBe(root.id);
    expect(saveInFolder(undefined, null)).toBeNull();
  });

  it("copies both original and prepared bytes to independent agreement paths", () => {
    const source = libraryFilePaths("workspace", "version", "docx");
    expect(agreementFileCopies("workspace", "version", "agreement-file", "docx")).toEqual([
      { source: source.frozen, target: "workspace/agreement-file/frozen.pdf" },
      { source: source.original, target: "workspace/agreement-file/original.docx" },
    ]);
    expect(source).toEqual({
      frozen: "workspace/library/version/frozen.pdf", original: "workspace/library/version/original.docx",
    });
  });

  it("verifies the independent copy against its recorded SHA-256 and refuses changed bytes at Send", () => {
    const prepared = new Uint8Array([37, 80, 68, 70, 45, 49]);
    const recorded = sha256(prepared);
    const copy = new Uint8Array(prepared);
    expect(() => verifyDocumentFingerprint(copy, recorded)).not.toThrow();
    copy[5] = 50;
    expect(() => verifyDocumentFingerprint(copy, recorded)).toThrow();
    expect(sha256(prepared)).toBe(recorded);
  });
});
