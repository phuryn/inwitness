// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFPage } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { CONSENT_TEXT, CONSENT_VERSION } from "@/i18n/en";
import type { AgreementEvidence, EvidenceEvent, EvidenceSigner } from "@/lib/data/agreement-evidence";
import { completionFileName } from "@/lib/data/completion-files";
import { readAgreementEvidence } from "@/lib/data/real/agreement-evidence";
import { ensureCompletionCertificate } from "@/lib/data/real/completion-proof";
import { signerView } from "@/lib/data/real/signing-projection";
import { certificateContent } from "@/lib/pdf/certificate-content";
import { drawCompletionCertificate } from "@/lib/pdf/certificate";
import { drawCombinedProof } from "@/lib/pdf/completion-bundle";
import { createNodePdfStampFontLoader, loadNodeCertificateDocumentFont } from "@/lib/pdf/fonts-node";
import { readSealMaterial } from "@/lib/pdf/seal-material";
import { readStoredSeal, sealAgreementPdf } from "@/lib/pdf/seal";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, SignerRow } from "@/lib/supabase/types";
import { makeSealTestIdentity, startSealTestTsa } from "./fixtures/seal-test-ca.mjs";
import { validateDrawing } from "@/lib/data/real/drawn-signature";
import { DRAWN_FIELD_VALUE } from "@/lib/domain/drawn-signature";
import { drawAgreementPdf } from "@/lib/pdf/stamp";

vi.mock("@/lib/data/real/agreement-evidence", () => ({ readAgreementEvidence: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: vi.fn() }));

const at = "2026-12-04T08:14:07Z";
const contact = "https://inwitness.app/how-signing-works";
const reference = "AGR-7K2M-94QX";
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const loadFonts = createNodePdfStampFontLoader();
const sender = { id: "sender", name: "Agnieszka Łącka", email: "sender@example.test" };
const signer: EvidenceSigner = {
  id: "s1", name: "Zofia Łęcka-Źróbek", email: "Zofia@Example.test", initials: "ZŁ",
  colorSlot: 1, isOrgMember: false, status: "signed", identification: "email_link",
  representedOrganization: "Spółka Źródło", ip: "2001:db8::4", device: "Safari 18 on iPhone",
  adoptedStyle: "script", sentAt: at, openedAt: at, consentedAt: at, signedAt: at, consentVersion: 1,
};
const event: EvidenceEvent = {
  id: "filled", at, kind: "field_filled", signerId: signer.id, ip: signer.ip, device: signer.device,
  actor: { id: signer.id, name: signer.name, email: signer.email, identification: "email_link" },
  field: { id: "f1", type: "text", label: "Contract role", page: 12, source: "save" },
};

it("preserves the published v1 consent bytes and every line printed in the certificate", () => {
  const published = {
    heading: "Agree to sign electronically",
    body: "You agree to receive and sign this document electronically. Your electronic signature counts as your signature.",
    detailsSummary: "What this means",
    bullet1: "You can read and download the whole document before you sign.",
    bullet2: "Inwitness records when you open, agree and sign, with your IP address and device.",
    bullet3: "When everyone has signed, you get the signed PDF by email.",
    agreeCheckbox: "I agree",
  };
  expect(CONSENT_VERSION).toBe(1);
  expect(JSON.stringify(CONSENT_TEXT[1])).toBe(JSON.stringify(published));
  const blocks = certificateContent({ ...evidence, signers: [signer] }, contact);
  expect(blocks.at(-1)).toEqual({
    kind: "box", title: "Consent to sign electronically, text version 1",
    paragraphs: [`Shown to ${signer.name} before signing, in English.`, ...Object.values(published)],
  });
});
const evidence: AgreementEvidence = {
  agreementId: "agreement", reference, title: "Usługi · Łódź", organization: { id: "org", name: "Pracownia Łódź" },
  sender, createdAt: at, sentAt: at, completedAt: at,
  files: {
    original: { id: "doc", fileName: "Załącznik.pdf", originalFileName: "Załącznik.docx",
      pageCount: 12, fileSizeLabel: "3.2 KB", sha256: "ab".repeat(32) },
    signed: { fileName: "Usługi · Łódź_signed.pdf", byteSize: 4000, sha256: "cd".repeat(32) },
  },
  signers: [signer, {
    ...signer, ...sender, representedOrganization: undefined, identification: "member", isOrgMember: true, adoptedStyle: "serif",
  }],
  copyRecipients: [{ id: "copy", name: "Żaneta", email: "copy@example.test", initials: "Ż", sentAt: at }],
  events: [{
    ...event, id: "done", kind: "completed", signerId: null, field: undefined, ip: null,
    actor: { id: null, name: "Inwitness", email: null, identification: "system" }, seal: { at, source: "tsa" },
  }, event],
};

async function draw(input: AgreementEvidence) {
  const fonts = { ...await loadFonts(), document: await loadNodeCertificateDocumentFont() };
  return drawCompletionCertificate(input, contact, fonts);
}

it("stamps drawn signature and initials as proportional vector paths inside their fields", async () => {
  const drawing = validateDrawing({ pointerType: "touch", strokes: [[[10, 10], [200, 150]]] }, "initials");
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const push = vi.spyOn(PDFPage.prototype, "pushOperators");
  const fields = (["signature", "initials"] as const).map((type, i) => ({
    id: type, type, signerId: signer.id, required: true, value: DRAWN_FIELD_VALUE,
    rect: { page: 1, x: 20 + i * 120, y: 30, width: 95, height: 45 },
  }));
  try {
    await drawAgreementPdf(await pdf.save(), { code: reference, fields,
      signers: [{ id: signer.id, drawnAdoption: { signature: drawing, initials: drawing } }],
    }, loadFonts);
    const calls = push.mock.calls.map((operators) => operators.map(String))
      .filter((operators) => operators.some((operator) => operator.endsWith(" Do")));
    expect(calls).toHaveLength(2);
    for (const [i, operators] of calls.entries()) {
      const { x, y, width, height } = fields[i].rect;
      const [position, size] = operators.filter((operator) => operator.endsWith(" cm"))
        .map((operator) => operator.split(" ").map(Number));
      const [, , , , left, top] = position;
      const [scale, , , verticalScale] = size;
      expect(verticalScale).toBe(-scale);
      expect(left + 10 * scale).toBeGreaterThan(x);
      expect(left + 200 * scale).toBeLessThan(x + width);
      expect(top - 150 * scale).toBeGreaterThan(y);
      expect(top - 10 * scale).toBeLessThan(y + height);
    }
  } finally { push.mockRestore(); }
});

it("prints typed and drawn adoption captions and keeps the stroke hash out of the certificate", () => {
  const signature = validateDrawing({ pointerType: "touch", strokes: [[[10, 10], [200, 150]]] }, "signature");
  const input = { ...evidence, signers: [
    { ...signer, adoptedStyle: undefined, drawnAdoption: { signature } },
    { ...signer, ...sender, adoptedStyle: "caveat" as const },
  ] };
  const blocks = certificateContent(input, contact);
  expect(blocks.find((block) => block.kind === "drawn-signature")).toMatchObject({ text: "Drawn on screen · touch" });
  expect(blocks.find((block) => block.kind === "signature")).toMatchObject({ text: "Typed · Caveat" });
  expect(blocks).not.toContainEqual(expect.objectContaining({ sha256: signature.sha256 }));
});

it("draws the issuer's mark and wordmark paths and prints its name in the footer", async () => {
  const paths = Array.from(readFileSync("design/logo/logo.svg", "utf8").matchAll(/<path[^>]+\bd="([^"]+)"/gu),
    (match) => match[1]);
  const drawPath = vi.spyOn(PDFPage.prototype, "drawSvgPath");
  let bytes: Uint8Array;
  try {
    const pdf = await draw(evidence);
    const drawn = drawPath.mock.calls.map(([path]) => path);
    expect.soft(drawn.slice(1, paths.length + 1)).toEqual(paths);
    expect.soft(drawn.length).toBe((paths.length + 1) * pdf.getPageCount());
    expect.soft(pdf.getAuthor()).toBe("Inwitness");
    bytes = await pdf.save();
  } finally { drawPath.mockRestore(); }
  const task = getDocument({ data: bytes, useSystemFonts: false });
  try {
    const page = await (await task.promise).getPage(1);
    const { items } = await page.getTextContent();
    const footer = items.flatMap((item) => "str" in item && item.transform[5] < 49 ? [item.str] : []);
    expect(footer.join(" ")).toContain("Inwitness · Certificate of completion");
  } finally { await task.destroy(); }
});

it("includes the represented organization's details and embeds its logo when supplied", async () => {
  const logo = new Uint8Array(Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
    "base64",
  ));
  const branded = {
    ...evidence, organization: {
      ...evidence.organization, companyAddress: "1 Paper Street", companyNumber: "123456",
    },
  };
  const fonts = { ...await loadFonts(), document: await loadNodeCertificateDocumentFont() };
  const withLogo = await drawCompletionCertificate(branded, contact, fonts, logo);
  const withoutLogo = await drawCompletionCertificate(branded, contact, fonts);
  const images = (pdf: PDFDocument) => pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().length ?? 0;
  expect(images(withLogo)).toBe(1);
  expect(images(withoutLogo)).toBe(0);
  expect(JSON.stringify(certificateContent(branded, contact))).toContain("1 Paper Street");
  expect(JSON.stringify(certificateContent(branded, contact))).toContain("123456");
});

it("uses the projection, names the fingerprinted files and prints published consent without field answers", () => {
  const fieldEvent = { ...event, value: "private field answer" };
  const blocks = certificateContent({ ...evidence, events: [evidence.events[0], fieldEvent] }, contact);
  const printed = JSON.stringify(blocks);
  for (const value of [
    "Agreement ID", "Title", "Sent by", sender.email, "Represented organization", "Created", "Sent", "Completed",
    "All times Europe/Warsaw (UTC+01:00)", "Załącznik.docx, converted to PDF (12 pages)",
    "Załącznik.pdf", "SHA-256 of the original PDF", "SHA-256 of the signed PDF",
    evidence.files.original.sha256, evidence.files.signed!.sha256, evidence.files.signed!.fileName,
    "Any change to the file changes this.", "RFC 3161", "Visible marks", "Signers",
    "Zofia Łęcka-Źróbek", "Zofia@Example.test", "Represents", "Spółka Źródło", "Identified by",
    "Email link", "IP address", "Safari 18 on iPhone", "Typed · Script",
    "Agreed to sign electronically", "Opened", "Signed", "Copy recipients", "Sent 4 Dec 2026 09:14:07",
    "How this was signed", "Only the holder of that mailbox gets the link.",
    "signed in to Inwitness as a member of Pracownia Łódź", "This is a simple electronic signature.",
    "Events", "Filled Text · Contract role (page 12)", "Consent to sign electronically, text version 1",
    CONSENT_TEXT[1].body, contact,
  ]) expect(printed).toContain(value);
  expect(printed).not.toContain("private field answer");
  expect(blocks.filter((block) => block.kind === "pair" && block.label === "Represents")).toHaveLength(1);
});

it("describes clock fallback and labels a missing IP address as not recorded", () => {
  const blocks = certificateContent({
    ...evidence, sentAt: null, copyRecipients: [],
    signers: [{ ...signer, sentAt: undefined, representedOrganization: undefined, ip: null, openedAt: undefined }],
    events: [{ ...evidence.events[0], seal: { source: "clock", at } }],
  }, contact);
  const labels = blocks.flatMap((block) => block.kind === "pair" ? [block.label] : []);
  for (const label of ["Represents", "Opened", "Sent"]) expect(labels).not.toContain(label);
  expect(blocks).toContainEqual({ kind: "pair", label: "IP address", text: "not recorded" });
  expect(JSON.stringify(blocks)).toContain("The time comes from Inwitness’s clock.");
  expect(JSON.stringify(blocks)).not.toContain("Copy recipients");
});

it("credits the Send event's member and dates the takeover in How this was signed", () => {
  const admin = { id: "admin", name: "Bea Tester", email: "admin@example.test" };
  const takeoverAt = "2026-12-04T08:13:00Z";
  const sent: EvidenceEvent = {
    ...event, id: "sent", at: "2026-12-04T08:12:00Z", kind: "sent", signerId: null, field: undefined,
    actor: { ...sender, identification: "member" },
  };
  const takeover: EvidenceEvent = {
    ...sent, id: "takeover", at: takeoverAt, kind: "sender_taken_over",
    actor: { ...admin, identification: "member" }, previousSender: sender,
  };
  const blocks = certificateContent({
    ...evidence, sender: admin, sentAt: sent.at, events: [evidence.events[0], takeover, sent],
  }, contact);

  expect(blocks).toContainEqual({ kind: "pair", label: "Sent by", text: `${sender.name}, ${sender.email}` });
  expect(blocks.find((block) => block.kind === "box" && block.title === "How this was signed")).toMatchObject({
    paragraphs: expect.arrayContaining([
      "Agnieszka Łącka sent this from Pracownia Łódź’s Inwitness account.",
      "Bea Tester took over from Agnieszka Łącka on 4 Dec 2026 09:13:00.",
    ]),
  });
});

it("publishes the committed member marks and seals the certificate when the Clerk logo fetch fails", async () => {
  const [identity, tsa] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
  const request = globalThis.fetch;
  const logo = "https://img.clerk.com/example";
  const fetchLogo = vi.fn().mockRejectedValue(new Error("Clerk image unavailable"));
  const requests = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    String(input).startsWith(logo) ? fetchLogo() : request(input, init));
  try {
    for (const [key, value] of Object.entries({
      APP_BASE_URL: "http://localhost:3000", CLERK_SECRET_KEY: "sk_test_example",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
      SUPABASE_URL: "https://storage.example.test", SUPABASE_SECRET_KEY: "example-placeholder",
      ...identity.env, SEAL_TSA_URLS: tsa.url,
    })) vi.stubEnv(key, value);

    const row = {
      id: evidence.agreementId, workspace_id: "workspace", document_id: "document", reference,
      status: "completed", completed_at: at, certificate_required: true, certificate_sha256: null,
    } as AgreementRow;
    const memberSigner = signerView({
      id: "member-signer", workspace_id: row.workspace_id, agreement_id: row.id, member_id: "member",
      name: null, email: null, display_email: null, position: 0, color_slot: 1, signed_at: at, adopted_style: "print",
    } satisfies Omit<SignerRow, "token_hash" | "drawn_adoption">, {
      id: "member", name: "Anna Nowak-Kowalska", email: "anna@example.test",
    });
    vi.mocked(readAgreementEvidence).mockResolvedValueOnce({
      ...evidence, organization: { ...evidence.organization, logoUrl: logo },
      signers: [{ ...memberSigner, identification: "member", ip: null, device: "Firefox" }],
    });

    const fields = [
      { type: "signature", signer_id: memberSigner.id, value: "Anna Nowak" },
      { type: "initials", signer_id: memberSigner.id, value: "AN" },
    ];
    const upload = vi.fn<(path: string, bytes: Uint8Array) => Promise<{ error: null }>>().mockResolvedValue({ error: null });
    let update: Partial<AgreementRow> = {};
    const agreements = {
      select: () => agreements, eq: () => agreements, is: () => agreements,
      update: (values: Partial<AgreementRow>) => { update = values; return agreements; },
      maybeSingle: () => ({ data: { ...row, ...update }, error: null }),
    };
    const committedFields = {
      select: () => committedFields, eq: () => committedFields, in: () => committedFields, not: () => committedFields,
      order: () => ({ data: fields, error: null }),
    };
    vi.mocked(getSupabaseAdmin).mockReturnValue({
      from: (table: string) => table === "agreements" ? agreements : committedFields,
      storage: { from: () => ({ exists: () => ({ data: false }), upload }) },
    } as unknown as ReturnType<typeof getSupabaseAdmin>);

    const completed = await ensureCompletionCertificate(row);
    const bytes = upload.mock.calls[0][1];
    expect(fetchLogo).toHaveBeenCalledOnce();
    expect(completed.certificate_sha256).toBe(digest(bytes));
    expect(await readStoredSeal(bytes)).toMatchObject({ source: "tsa" });
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().length ?? 0).toBe(0);
    const info = pdf.context.lookup(pdf.context.trailerInfo.Info, PDFDict);
    const sealSigners = info.lookup(PDFName.of("InwitnessSigners"), PDFHexString).decodeText();
    expect.soft(sealSigners).toContain("Anna Nowak (anna@example.test");

    const task = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
    try {
      const printed = await task.promise;
      const text: string[] = [];
      for (let n = 1; n <= printed.numPages; n += 1) {
        const page = await printed.getPage(n);
        text.push(...(await page.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []));
      }
      expect.soft(text).toContain("Signer 1 of 1 · Anna Nowak");
      expect.soft(text).toContain("Anna Nowak");
      expect.soft(text).toContain("AN");
      expect.soft(text.join(" ")).not.toContain("Anna Nowak-Kowalska");
    } finally { await task.destroy(); }
  } finally {
    requests.mockRestore();
    vi.mocked(getSupabaseAdmin).mockReset();
    vi.unstubAllEnvs();
    await tsa.close();
  }
}, 20_000);

it("prints Cyrillic evidence and uses the stamped Script fallback for committed marks", async () => {
  const person = {
    ...signer, name: "Анна Петрова", initials: "АП", committedInitials: "АП", representedOrganization: "Майстерня Ґанок",
  };
  const organization = { ...evidence.organization, name: "Спілка Єдність" };
  const cyrillicSender = { ...sender, name: "Ірина Їжак" };
  const copy = { ...evidence.copyRecipients[0], name: "Єва Гриценко" };
  const title = "Договір оренди";
  // U+04F6 is in Source Sans 3 but absent in the certificate's upright serif.
  const fieldLabel = "Посада Ӷ";
  const drawText = vi.spyOn(PDFPage.prototype, "drawText");
  let bytes: Uint8Array;
  const calls = drawText.mock.calls;
  try {
    const pdf = await draw({
      ...evidence, title, organization, sender: cyrillicSender, signers: [person], copyRecipients: [copy],
      events: [evidence.events[0], {
        ...event, actor: { ...event.actor, name: person.name }, field: { ...event.field!, label: fieldLabel },
      }],
    });
    bytes = await pdf.save();
  } finally { drawText.mockRestore(); }

  const marks = calls.filter(([, options]) => options?.size === 20);
  expect.soft(marks.map(([value, options]) => [value, options?.font?.name])).toEqual([
    ["Анна", "SourceSerif4Italic-Italic"], [" ", "Allura-Regular"],
    ["Петрова", "SourceSerif4Italic-Italic"], ["АП", "SourceSerif4Italic-Italic"],
  ]);
  for (const [value, options] of marks) {
    const glyphs = options?.font?.getCharacterSet() ?? [];
    expect.soft(Array.from(value).every((letter) => glyphs.includes(letter.codePointAt(0)!))).toBe(true);
  }
  expect.soft(calls.some(([value, options]) => value === "Ӷ" && options?.font?.name === "SourceSans3-Roman")).toBe(true);

  const task = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const printed = await task.promise;
    const text: string[] = [];
    for (let n = 1; n <= printed.numPages; n += 1) {
      const page = await printed.getPage(n);
      text.push(...(await page.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []));
    }
    const content = text.join(" ").replace(/\s+/gu, " ");
    expect.soft(content).not.toContain("\uFFFD");
    for (const value of [
      title, organization.name, cyrillicSender.name, `Signer 1 of 1 · ${person.name}`,
      person.representedOrganization, copy.name, `Filled Text · ${fieldLabel} (page 12)`,
      `How this was signed ${cyrillicSender.name}`, `(page 12) ${person.name}`,
    ]) expect.soft(content).toContain(value);
  } finally { await task.destroy(); }

  const output = process.env.P2_CYRILLIC_CERTIFICATE_ARTIFACTS;
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, "certificate-cyrillic.pdf"), bytes);
  }
});

it("wraps 20 long signers, addresses and devices and repeats the page and event headers", async () => {
  const name = "Źdźbło".repeat(32);
  const device = "ExtendedBrowserDeviceLabel".repeat(18);
  const people = Array.from({ length: 20 }, (_, i) => ({
    ...signer, id: `person-${i}`, name: `${i + 1} ${name}`, email: `${"x".repeat(190)}@${"y".repeat(49)}.test`, device,
  }));
  const pdf = await draw({
    ...evidence, signers: people,
    events: people.map((person) => ({ ...event, id: person.id, actor: { ...event.actor, name: person.name }, device })),
  });
  const task = getDocument({ data: await pdf.save(), useSystemFonts: false });
  try {
    const printed = await task.promise;
    expect(printed.numPages).toBeGreaterThan(5);
    let headers = 0;
    const text: string[] = [];
    for (let n = 1; n <= printed.numPages; n += 1) {
      const page = await printed.getPage(n);
      const items = (await page.getTextContent()).items.filter((item) => "str" in item);
      const all = items.map((item) => item.str);
      text.push(...all);
      if (all.includes("Time") && all.includes("Person") && all.includes("Device")) headers += 1;
      expect(all).toContain(`Inwitness · Certificate of completion · ${reference} · Page ${n} of ${printed.numPages}`);
      for (const item of items.filter((item) => item.str.trim())) {
        expect(item.transform[4] + item.width).toBeLessThan(page.view[2] - 42);
        expect(item.transform[5]).toBeGreaterThanOrEqual(33);
      }
    }
    expect(headers).toBeGreaterThan(1);
    expect(text.join(" ")).toContain("Źdźbło");
    expect(text.join(" ")).toContain("Signer 20 of 20");
  } finally { await task.destroy(); }
}, 20_000);

it("covers the certificate and the signed pages followed by the certificate with fresh RFC 3161 seals", async () => {
  const [identity, tsa] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
  try {
    const material = readSealMaterial(identity.env.SEAL_CERTIFICATE, identity.env.SEAL_PRIVATE_KEY);
    const properties = { reference, contact, originalSha256: evidence.files.original.sha256, signers: signer.name };
    const source = await PDFDocument.create();
    source.addPage().drawText("The signed agreement goes first.");
    const signed = await sealAgreementPdf(source, properties, material, [tsa.url]);
    const input = { ...evidence, files: {
      ...evidence.files, signed: { ...evidence.files.signed!, sha256: digest(signed.bytes) },
    } };
    const certificate = await sealAgreementPdf(await draw(input), properties, material, [tsa.url]);
    const combined = await drawCombinedProof(signed.bytes, certificate.bytes, input.title);
    expect(combined.pdf.getForm().getFields()).toHaveLength(0);
    const onePdf = await sealAgreementPdf(combined.pdf, { ...properties, ...combined.properties }, material, [tsa.url]);
    for (const file of [certificate, onePdf]) {
      expect(await readStoredSeal(file.bytes)).toEqual(file.seal);
      expect(file.seal.source).toBe("tsa");
    }
    expect(tsa.requests).toHaveLength(3);
    const task = getDocument({ data: Uint8Array.from(onePdf.bytes), useSystemFonts: false, stopAtErrors: true });
    try {
      const printed = await task.promise;
      const pages = await Promise.all(Array.from({ length: printed.numPages }, (_, index) => printed.getPage(index + 1)));
      const contents = await Promise.all(pages.map(async (page) => {
        return (await page.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []);
      }));
      expect(contents[0]).toContain("The signed agreement goes first.");
      expect(contents[1]).toContain("Certificate of completion");
      expect(contents.flat()).toContain(digest(signed.bytes));
      const annotations = await Promise.all(pages.map((page) => page.getAnnotations()));
      expect(annotations.flat().find((value) => value.url === contact)).toBeDefined();
    } finally { await task.destroy(); }

    const output = process.env.P2S3_FIXTURE_ARTIFACTS;
    if (output) {
      await mkdir(output, { recursive: true });
      await Promise.all([
        writeFile(join(output, "certificate-fixture.pdf"), certificate.bytes),
        writeFile(join(output, "one-pdf-fixture.pdf"), onePdf.bytes),
        writeFile(join(output, "fixture-public.pem"), identity.publicCertificate),
        writeFile(join(output, "fixture-tsa-root.pem"), tsa.rootCertificate),
      ]);
    }
  } finally { await tsa.close(); }
}, 20_000);

it.each([
  [" Zażółć / Gęślą \\ Jaźń.PDF", "Zażółć _ Gęślą _ Jaźń_signed.pdf"],
  ["\u0000 \u202e. ", "_ __signed.pdf"],
  ["...", `${reference}_signed.pdf`],
])("uses a safe title-based name for %s", (title, expected) => {
  expect(completionFileName(title, reference, "signed")).toBe(expected);
  expect(completionFileName(title, reference, "combined")).toBe(expected.replace(/_signed\.pdf$/u, "_signed_with_certificate.pdf"));
  expect(completionFileName(title, reference, "certificate")).toBe(`Certificate_${reference}.pdf`);
});

it.each([
  "website-redesign-fernhill.pdf",
  "website-redesign-fernhill-demo.pdf",
  "completed/website-redesign-fernhill-signed.pdf",
])("numbers the contract sections consecutively in %s", async (file) => {
  const task = getDocument({
    data: Uint8Array.from(readFileSync(`public/samples/${file}`)),
    standardFontDataUrl: join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts") + "/",
    useSystemFonts: false,
  });
  try {
    const pdf = await task.promise;
    const headings: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      for (const item of items) {
        if ("str" in item && /^\d+\. /u.test(item.str)) headings.push(item.str);
      }
    }
    expect(headings).toEqual(["1. Scope of Work", "2. Schedule and Term", "3. Fees and Payment", "4. Signatures"]);
  } finally {
    await task.destroy();
  }
});

it("keeps the Fernhill demo certificate fingerprints aligned without claiming a seal or timestamp", async () => {
  const originalBytes = readFileSync("public/samples/website-redesign-fernhill.pdf");
  const signedBytes = readFileSync("public/samples/completed/website-redesign-fernhill-signed.pdf");
  const certificateBytes = readFileSync("public/samples/completed/website-redesign-fernhill-certificate.pdf");
  const task = getDocument({ data: Uint8Array.from(certificateBytes), useSystemFonts: false });
  try {
    const printed = await task.promise;
    const text: string[] = [];
    for (let n = 1; n <= printed.numPages; n += 1) {
      const page = await printed.getPage(n);
      text.push(...(await page.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []));
    }
    const content = text.join(" ").replace(/\s+/gu, " ");
    for (const expected of [
      "Agreement ID AGR-6F3R-28WJ",
      "Title Website redesign contract — Fernhill Studio",
      "Sent by Julia Wrona, julia@wronadesign.example",
      digest(originalBytes),
      digest(signedBytes),
      "Signer 1 of 2 · Julia Wrona",
      "Signer 2 of 2 · Oliver Grant",
      "Signed in as a member",
      "Email link",
      "1 Dec 2026 17:23:00",
      "4 Dec 2026 18:05:00",
      "Created by Julia Wrona",
      "Oliver Grant signed",
      "Everyone signed",
    ]) expect.soft(content).toContain(expected);
    expect.soft(content).not.toMatch(/\bseal(?:ed)?\b|RFC\s*3161/iu);
    expect.soft(content.match(/Typed · Script/gu)).toHaveLength(2);
    expect.soft(content).not.toContain("(you)");
    expect.soft(content).not.toContain("Completed: Website redesign contract");
    expect.soft(content).not.toContain("notifications@inwitness.app");
  } finally { await task.destroy(); }
});
