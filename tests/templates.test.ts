// @vitest-environment node
import { createHash } from "node:crypto";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { canEditTemplate } from "@/lib/auth/permissions";
import { validateSend } from "@/lib/data/real/draft-validation";
import {
  assignTemplateRoles, carryTemplateFields, nextTemplateFieldRect, templateAgreementFolder, templateSettingsSchema, type TemplateRole,
} from "@/lib/domain/templates";
import { writeSenderValues } from "@/lib/pdf/sender-values";

const rect = { page: 1, x: 90, y: 120, width: 180, height: 28 };
const signature = { id: "signature", signerId: "contractor", type: "signature" as const, rect, required: true };
const rate = { id: "rate", label: "Rate", rect };

it("refuses a signer field over a sender value but permits touching edges and different pages", () => {
  const pages = Array.from({ length: 2 }, () => ({ width: 600, height: 800 }));
  const signers = [{
    id: signature.signerId, name: "Anna Nowak", email: "anna@example.test", initials: "AN",
    colorSlot: 1 as const, isOrgMember: false, status: "waiting" as const,
  }];
  const draft = { signers, copyRecipients: [], senderValues: [{ ...rate, value: "EUR 500" }] };
  const check = (fieldRect: typeof rect, label?: string) =>
    validateSend({ ...draft, fields: [{ ...signature, rect: fieldRect, label }] }, pages);
  expect(check({ ...rect, x: rect.x + rect.width - 1 }, "Client signs")).toMatch(/Rate.*Client signs.*page 1/);
  expect(check(rect)).toMatch(/Rate.*Signature.*page 1/);
  expect(check({ ...rect, x: rect.x + rect.width })).toBeNull();
  expect(check({ ...rect, page: 2 })).toBeNull();
});

it("refuses overlapping sender rectangles on the same page and names both fields", () => {
  const start = { ...rate, id: "start", label: "Start date", rect: { ...rect, x: rect.x + rect.width - 1 } };
  const roles = [{ id: "contractor", label: "Contractor", kind: "signer" as const }];
  const settings = { name: "Services", language: "English", folderId: null };
  const check = (values: typeof rate[], fields = [signature]) =>
    templateSettingsSchema.safeParse({ ...settings, definition: { roles, fields, values, signInOrder: false } });
  const overSigner = check([rate]);
  expect(overSigner.success).toBe(false);
  expect(overSigner.error?.issues[0]?.message).toMatch(/Rate.*Signature/);

  const signatureOnPageTwo = { ...signature, rect: { ...rect, page: 2 } };
  const overValue = check([rate, start], [signatureOnPageTwo]);
  expect(overValue.error?.issues[0]?.message).toMatch(/Rate.*Start date/);
  expect(check([rate, { ...start, rect: { ...start.rect, x: rect.x + rect.width } }], [signatureOnPageTwo]).success).toBe(true);
  expect(check([], [signature, { ...signature, id: "second-signature" }]).success).toBe(true);
});

it("places new fields on free space on their page, including beside an occupied column", () => {
  const size = { width: 400, height: 100 };
  const first = nextTemplateFieldRect(1, size, "text", [])!;
  const second = nextTemplateFieldRect(1, size, "text", [{ rect: first }])!;
  expect(second.y + second.height).toBe(first.y);
  expect(nextTemplateFieldRect(2, size, "text", [{ rect: first }])).toEqual({ ...first, page: 2 });
  const covered = { ...first, x: 0, y: 0, width: 220, height: size.height };
  expect(nextTemplateFieldRect(1, size, "text", [{ rect: covered }])).toEqual({ ...first, x: 220 });
  expect(nextTemplateFieldRect(1, size, "text", [{ rect: { ...covered, width: size.width } }])).toBeUndefined();
});

it("assigns people to roles using overrides and defaults while keeping signing ownership", () => {
  const defaultPerson = { name: "Jan Nowak", email: "jan@example.test" };
  const roles: TemplateRole[] = [
    { id: "contractor", label: "Contractor", kind: "signer", defaultPerson },
    { id: "director", label: "Director", kind: "signer", defaultPerson },
    { id: "accounts", label: "Accounts", kind: "copy", defaultPerson },
  ];
  const contractor = { name: "Zofia Łęcka", email: "zofia@example.test" };
  expect(assignTemplateRoles(roles, { contractor })).toEqual({
    signers: [{ id: "contractor", ...contractor, colorSlot: 1 }, { id: "director", ...defaultPerson, colorSlot: 2 }],
    copyRecipients: [{ id: "accounts", ...defaultPerson }],
  });
  expect(assignTemplateRoles(roles, { accounts: { name: "", email: "" } }).copyRecipients[0].email).toBe("");
});

it("uses the template folder initially, then the saved destination and an explicit one-off root", () => {
  expect(templateAgreementFolder({ folderId: "clients" })).toBe("clients");
  expect(templateAgreementFolder({ folderId: "clients", saveFolderId: "signed" })).toBe("signed");
  expect(templateAgreementFolder({ folderId: "clients", saveFolderId: null })).toBeNull();
  expect(templateAgreementFolder({ folderId: "clients", saveFolderId: "signed" }, "other")).toBe("other");
  expect(templateAgreementFolder({ folderId: "clients", saveFolderId: "signed" }, null)).toBeNull();
});

it("retains roles and rectangles on matching pages and lists values and signer fields that fell off", () => {
  const gone = { ...signature, id: "second-page", rect: { ...rect, page: 2 } };
  const clipped = { ...rate, id: "start-date", rect: { ...rect, x: 300 } };
  const result = carryTemplateFields([signature, gone], [rate, clipped], [{ width: 420, height: 300 }]);
  expect(result).toEqual({ fields: [signature], values: [rate], dropped: [gone, clipped] });
});

it("allows only the template's author or an admin in its workspace to edit", () => {
  const template = { workspace_id: "company", author_id: "author" };
  const actor = (memberId: string, orgRole: string, workspaceId = "company") => ({ memberId, orgRole, workspaceId });
  expect(canEditTemplate(actor("author", "org:member"), template)).toBe(true);
  expect(canEditTemplate(actor("admin", "org:admin"), template)).toBe(true);
  expect(canEditTemplate(actor("colleague", "org:member"), template)).toBe(false);
  expect(canEditTemplate(actor("author", "unknown"), template)).toBe(false);
  expect(canEditTemplate(actor("admin", "org:admin", "other"), template)).toBe(false);
});

it("writes sender text at the field position and fingerprints the actual PDF bytes", async () => {
  const original = await PDFDocument.create();
  original.addPage([420, 300]);
  const source = await original.save();
  const value = "€4,200 · Łódź";
  const { bytes, sha256 } = await writeSenderValues(source, [{ ...rate, value }]);
  expect(sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(sha256).not.toBe(createHash("sha256").update(source).digest("hex"));
  const task = getDocument({ data: bytes.slice(), useSystemFonts: false });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const text = (await page.getTextContent()).items.find((item) => "str" in item && item.str === value);
    expect(text).toBeDefined();
    if (!text || !("str" in text)) throw new Error("Missing sender text");
    const [, , , , left, bottom] = text.transform;
    expect(left).toBeCloseTo(rect.x + 4);
    expect(left + text.width).toBeLessThanOrEqual(rect.x + rect.width);
    expect(bottom).toBeGreaterThan(rect.y);
    expect(bottom + text.height).toBeLessThanOrEqual(rect.y + rect.height);
    const viewport = page.getViewport({ scale: 1 });
    type Surface = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
    const canvasFactory = pdf.canvasFactory as {
      create(width: number, height: number): Surface;
      destroy(surface: Surface): void;
    };
    const surface = canvasFactory.create(viewport.width, viewport.height);
    const { canvas, context } = surface;
    try {
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const { data } = context.getImageData(rect.x, viewport.height - rect.y - rect.height, rect.width, rect.height);
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] && data[i] + data[i + 1] + data[i + 2] < 420) ink += 1;
      }
      expect(ink, "Readable body text when the signer views the PDF at 1×").toBeGreaterThan(40);
    } finally { canvasFactory.destroy(surface); }
  } finally { await task.destroy(); }
  for (const invalid of [{ ...rate, value: "" }, { ...rate, value: "W".repeat(80) },
    { ...rate, rect: { ...rect, page: 2 }, value }]) {
    await expect(writeSenderValues(source, [invalid])).rejects.toMatchObject({ fieldLabel: rate.label });
  }
});
