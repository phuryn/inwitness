// @vitest-environment node
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSignerToken, hashSignerToken } from "@/lib/auth/signer-token";
import type { MemberProfile } from "@/lib/auth/session";
import type { AgreementField, AgreementSigner } from "@/lib/data/types";
import { sendDraftProblem, validateSend } from "@/lib/data/real/draft-validation";
import { eventContext, requireMutationOrigin } from "@/lib/data/real/request";
import { postmark } from "@/lib/email/postmark";
import { signingDeliveries, type SigningMessage } from "@/lib/email/signing-message";
import { createNodePdfStampFontLoader } from "@/lib/pdf/fonts-node";
import { stampAgreementPdf } from "@/lib/pdf/stamp";

vi.mock("server-only", () => ({}));

afterEach(() => vi.unstubAllEnvs());

const rect = { page: 1, x: 50, y: 80, width: 200, height: 40 };
const signature: AgreementField = { id: "sig", type: "signature", signerId: "reader", required: true, rect };
const signer: AgreementSigner = {
  id: "reader", name: "Ada Reader", initials: "AR", email: "reader@example.test",
  colorSlot: 1, status: "waiting", isOrgMember: false,
};
const draft = { signers: [signer], copyRecipients: [], fields: [signature] };
const pages = [{ width: 300, height: 400 }, { width: 100, height: 90 }];
const message: SigningMessage = {
  subject: "Review the agreement", text: "Open the link.", html: "<p>Open the link.</p>",
  signing_url: "http://localhost:3000/sign/fixture-placeholder",
};

describe("B2 server-side Send validation", () => {
  it("accepts printable data and only validates initials when that field is placed", () => {
    expect(validateSend(draft, pages)).toBeNull();
    const changed = { ...draft, signers: [{ ...signer, name: "ɖela", initials: "ƉE" }] };
    expect(validateSend(changed, pages)).toBeNull();
    expect(validateSend({ ...changed, fields: [signature, { ...signature, id: "init", type: "initials" }] }, pages))
      .toContain("can't be printed");
  });

  it("rejects an invisible name and unsupported or overflowing auto-filled fields", () => {
    expect(validateSend({ ...draft, signers: [{ ...signer, name: "\u200b" }] }, pages)).toContain("characters");
    const email = { ...signature, id: "mail", type: "email" as const };
    expect(validateSend({ ...draft, fields: [signature, email], signers: [{ ...signer, email: "李@example.test" }] }, pages))
      .toContain("can't be printed");
    const name = { ...signature, id: "name", type: "full_name" as const, rect: { ...rect, width: 10 } };
    expect(validateSend({ ...draft, fields: [signature, name] }, pages)).toContain("can't be printed");
  });

  it("rejects missing pages and rectangles outside smaller pages", () => {
    for (const page of [2, 3]) {
      expect(validateSend({ ...draft, fields: [{ ...signature, rect: { ...rect, page } }] }, pages))
        .toContain(`outside page ${page}`);
    }
    expect(validateSend({ ...draft, fields: [{ ...signature, signerId: "unknown" }, signature] }, pages))
      .toContain("Check the document");
    expect(validateSend({ ...draft, fields: [] }, pages)).toContain("signature field");
  });

  it("identifies which placed field or signer role needs fixing", () => {
    const unknownRole = { ...signature, id: "extra", signerId: "unknown" };
    const invalidField = { ...signature, rect: { ...rect, x: -1 } };
    expect(sendDraftProblem({ ...draft, fields: [signature, unknownRole] }, pages)).toMatchObject({
      code: "unknown_field_role", message: 'Assign field "extra" to a signer role. "unknown" is not a signer role.',
    });
    expect(sendDraftProblem({ ...draft, fields: [invalidField] }, pages)).toMatchObject({
      code: "invalid_field", message: 'Fix "rect.x" on field "sig" for role "reader".',
    });
    expect(sendDraftProblem({ ...draft, fields: [signature, signature] }, pages)).toMatchObject({
      code: "duplicate_field_id", message: 'Field "sig" is repeated. Give each field its own ID.',
    });
    expect(sendDraftProblem({ ...draft, fields: [] }, pages)).toMatchObject({
      code: "signature_required", message: 'Add a required signature field for role(s) "reader".',
    });
  });
});

it("generates independent 128-bit tokens and hashes their exact bearer representation", () => {
  const first = generateSignerToken();
  const second = generateSignerToken();
  expect(Buffer.from(first, "base64url").byteLength).toBe(16);
  expect(first).not.toBe(second);
  expect(hashSignerToken(first)).toBe(createHash("sha256").update(first).digest("hex"));
  expect(hashSignerToken(first)).not.toBe(hashSignerToken(second));
});

it("captures event context and confines the raw token to the rendered invitation", () => {
  vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
  vi.stubEnv("DEV_PREVIEW_ORIGIN", undefined);
  vi.stubEnv("CLIENT_IP_SOURCE", undefined);
  const incoming = new Headers({
    host: "localhost:3000",
    "x-forwarded-for": "192.0.2.1, 198.51.100.1",
    "user-agent": "B2 test",
    "sec-fetch-site": "same-origin", origin: "null",
  });
  expect(eventContext(incoming)).toEqual({ p_ip: "192.0.2.1", p_user_agent: "B2 test" });
  expect(() => requireMutationOrigin(incoming)).not.toThrow();
  incoming.set("sec-fetch-site", "cross-site");
  expect(() => requireMutationOrigin(incoming)).toThrow();
  expect(eventContext(new Headers({ "x-forwarded-for": "invalid" }))).toEqual({ p_ip: null, p_user_agent: null });

  const agreement = {
    ...draft, id: "agreement", title: "Test agreement", subject: message.subject, message: "<script>Hello</script>",
    document: { pageCount: 1 }, signers: [signer, { ...signer, id: "self", isOrgMember: true }],
  };
  const profile = {
    member: { name: "Pat Person", firstName: "Pat", email: "sender@example.test", initials: "PP" },
    organization: { name: "Example Studio", logoKind: "monogram" },
  } as MemberProfile;
  const [external, self] = signingDeliveries(agreement, profile, "http://localhost:3000", "2026-12-03T08:00:00Z");
  const token = new URL(external.message!.signing_url).pathname.split("/").at(-1)!;
  expect(external).toEqual({ signer_id: signer.id, token_hash: hashSignerToken(token), message: external.message });
  expect(external.message!.subject).toBe(message.subject);
  expect(external.message!.text).toContain(token);
  expect(external.message!.html).toContain("&lt;script&gt;Hello&lt;/script&gt;");
  expect(self).toEqual({ signer_id: "self", token_hash: expect.stringMatching(/^[a-f0-9]{64}$/), message: null });
  const preview = "https://preview-test.trycloudflare.com";
  const [previewInvitation] = signingDeliveries(agreement, profile, preview, "2026-12-03T08:00:00Z");
  expect(new URL(previewInvitation.message!.signing_url).origin).toBe(preview);
  expect(previewInvitation.message!.html).toContain(previewInvitation.message!.signing_url);
});

it("sends through the Postmark adapter and reconciles ambiguous responses against its receipt", async () => {
  const request = vi.fn<typeof fetch>();
  const adapter = postmark({
    token: "fake-token", from: "sender@example.test", appBaseUrl: "https://preview.example.test",
  }, request);
  request.mockResolvedValueOnce(Response.json({ MessageID: "postmark-id", ErrorCode: 0 }));
  expect(await adapter.send("r1", "reader@example.test", message)).toEqual({ kind: "sent", messageId: "postmark-id" });
  const call = request.mock.calls[0];
  expect(call[0]).toBe("https://api.postmarkapp.com/email");
  expect(JSON.parse(String(call[1]?.body))).toMatchObject({
    To: "reader@example.test", TrackOpens: false, TrackLinks: "None", Metadata: { receipt: "r1" },
    TextBody: expect.stringContaining("Privacy: https://preview.example.test/privacy"),
    HtmlBody: expect.stringContaining('href="https://preview.example.test/privacy"'),
  });
  request.mockResolvedValueOnce(Response.json({ ErrorCode: 406 }, { status: 422 }));
  expect(await adapter.send("r2", "reader@example.test", message)).toEqual({ kind: "failed", reason: "postmark_406" });
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  expect(await adapter.send("r3", "reader@example.test", message)).toEqual({ kind: "retry", reason: "http_503" });
  request.mockRejectedValueOnce(new Error("Timed out"));
  expect(await adapter.send("r4", "reader@example.test", message)).toEqual({ kind: "unanswered" });
  request.mockResolvedValueOnce(Response.json({ TotalCount: 1, Messages: [{ MessageID: "r4-found" }] }));
  expect(await adapter.search("r4")).toEqual({ kind: "found", messageId: "r4-found" });
  expect(request.mock.lastCall?.[0]).toContain("metadata_receipt=r4");
});

it("stamps a Polish signature at the saved PDF position on Node using the shipped fonts", async () => {
  const input = await PDFDocument.create();
  input.addPage([300, 400]);
  const bytes = await stampAgreementPdf(await input.save(), {
    code: "AGR-B2-TEST", signers: [{ id: signer.id, adoptedStyle: "print" }],
    fields: [{ ...signature, value: "Zażółć Gęślą" }],
  }, createNodePdfStampFontLoader());
  const task = getDocument({ data: bytes, useWasm: false });
  try {
    const page = await (await task.promise).getPage(1);
    const { items } = await page.getTextContent();
    const text = items.find((item) => "str" in item && item.str === "Zażółć Gęślą");
    if (!text || !("transform" in text)) throw new Error("Missing signature text run.");
    const { x, y, width, height } = signature.rect;
    expect(Math.abs(text.transform[4] + text.width / 2 - (x + width / 2))).toBeLessThan(3);
    expect(text.transform[5]).toBeGreaterThan(y);
    expect(text.transform[5]).toBeLessThan(y + height);
  } finally {
    await task.destroy();
  }
});
