// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as documentPdf } from "@/app/api/documents/[id]/route";
import { GET as memberPdf } from "@/app/api/agreements/[id]/signing-pdf/route";
import { GET as signedPdf } from "@/app/api/agreements/[id]/signed-pdf/route";
import { GET as invitationPdf } from "@/app/sign/[token]/pdf/route";
import { GET as downloadPdf } from "@/app/download/[token]/route";
import { createNotFoundAuthzError } from "@/lib/auth/errors";

const mocks = vi.hoisted(() => ({
  verifySession: vi.fn(), requireCurrentWorkspace: vi.fn(), requireMemberDocument: vi.fn(),
  requireMemberSigner: vi.fn(), requireSigner: vi.fn(), visibleAgreementRow: vi.fn(),
  query: vi.fn(), bucket: vi.fn(), exists: vi.fn(), createSignedUrl: vi.fn(), fetch: vi.fn<typeof fetch>(),
}));
vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/session")>(),
  verifySession: mocks.verifySession, getMemberProfile: vi.fn(),
}));
vi.mock("@/lib/auth/guards", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/guards")>(), requireSigner: mocks.requireSigner,
}));
vi.mock("@/lib/data/real/request", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/request")>(),
  requireCurrentWorkspace: mocks.requireCurrentWorkspace,
}));
vi.mock("@/lib/data/real/documents", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/documents")>(),
  requireMemberDocument: mocks.requireMemberDocument,
}));
vi.mock("@/lib/data/real/signing", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/signing")>(),
  requireMemberSigner: mocks.requireMemberSigner,
}));
vi.mock("@/lib/data/real/agreements", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/agreements")>(),
  visibleAgreementRow: mocks.visibleAgreementRow,
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({ from: mocks.query, storage: { from: mocks.bucket } }),
}));

const signedUrl = "https://storage.example.test/signed-file";
const actor = { workspaceId: "workspace", agreementId: "agreement" };
const request = new Request("http://localhost:3000", { headers: { "x-inwitness-workspace": "workspace" } });
const id = { params: Promise.resolve({ id: "resource-id" }) };
const token = { params: Promise.resolve({ token: "A".repeat(22) }) };
const large = 20_391_678;
let document: { id: string; workspace_id: string; file_name: string; byte_size: number };
let agreement: { id: string; workspace_id: string; document_id: string; status: string; signed_pdf_byte_size: number };
let grant: boolean;
let grantExpiresAt: number;
let fromStorage: Response;

const routes = [
  { route: "document", open: () => documentPdf(request, id), deny: mocks.requireMemberDocument, signed: false,
    denialBody: JSON.stringify({ error: "Agreement not found" }) },
  { route: "member signing", open: () => memberPdf(request, id), deny: mocks.requireMemberSigner, signed: false },
  { route: "member signed PDF", open: () => signedPdf(request, id), deny: mocks.visibleAgreementRow, signed: true },
  { route: "invitation PDF", open: () => invitationPdf(request, token), deny: mocks.requireSigner, signed: false },
  { route: "email download", open: () => downloadPdf(request, token), deny: null, signed: true },
];

beforeEach(() => {
  grant = true;
  grantExpiresAt = Date.now() + 3_600_000;
  document = { id: "document", workspace_id: "workspace", file_name: "Agreement.pdf", byte_size: 19_000_000 };
  agreement = { id: "agreement", workspace_id: "workspace", document_id: "document", status: "waiting", signed_pdf_byte_size: 19_000_000 };
  mocks.verifySession.mockResolvedValue({ kind: "active", workspaceId: "workspace" });
  mocks.requireCurrentWorkspace.mockResolvedValue({ workspaceId: "workspace" });
  mocks.requireMemberDocument.mockResolvedValue(document);
  mocks.requireMemberSigner.mockResolvedValue(actor);
  mocks.requireSigner.mockResolvedValue(actor);
  mocks.visibleAgreementRow.mockImplementation(async () => agreement);
  mocks.bucket.mockReturnValue({ createSignedUrl: mocks.createSignedUrl, exists: mocks.exists });
  mocks.exists.mockResolvedValue({ data: false, error: null });
  mocks.query.mockImplementation((table: string) => {
    let finishGrant = false;
    const query = {
      select: () => query,
      eq: (column: string) => { finishGrant ||= column === "finish_download_token_hash"; return query; },
      gt: () => query,
      maybeSingle: () => ({
        data: table === "documents" ? document :
          table === "email_outbox" ? (grant ? {
            workspace_id: "workspace", agreement_id: "agreement", download_expires_at: new Date(grantExpiresAt).toISOString(),
          } : null) :
          finishGrant ? null : agreement,
        error: null,
      }),
      single: () => query.maybeSingle(),
    };
    return query;
  });
  mocks.createSignedUrl.mockImplementation(async (_path, seconds: number) => {
    const exp = Math.floor(Date.now() / 1000) + seconds;
    const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
    return { data: { signedUrl: `${signedUrl}?token=header.${payload}.signature` }, error: null };
  });
  mocks.fetch.mockImplementation(async () => fromStorage);
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each(routes)("streams the authorized $route at the 19 MB threshold", async ({ open, signed }) => {
  if (signed) agreement.status = "completed";
  fromStorage = new Response("pdf", { headers: { "content-length": "19000000" } });
  const response = await open();
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
  expect(await response.text()).toBe("pdf");
  expect(response.headers.get("content-disposition")).toContain(signed ? "Agreement_signed.pdf" : "Agreement.pdf");
});

it.each(routes.filter(({ route }) => !route.includes("signing") && route !== "invitation PDF"))(
  "redirects the authorized oversized $route to a named 60-second Storage URL", async ({ open, signed }) => {
  if (signed) agreement.status = "completed";
  document.byte_size = large;
  agreement.signed_pdf_byte_size = large;
  fromStorage = new Response("pdf", { headers: { "content-length": String(large) } });
  const response = await open();
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  expect(location.origin + location.pathname).toBe(signedUrl);
  expect(location.searchParams.get("download")).toBe(signed ? "Agreement_signed.pdf" : "Agreement.pdf");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(await response.text()).toBe("");
  expect(mocks.createSignedUrl).toHaveBeenCalledExactlyOnceWith(
    signed ? "workspace/document/signed-agreement.pdf" : "workspace/document/frozen.pdf",
    60, { download: signed ? "Agreement_signed.pdf" : "Agreement.pdf" },
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("serves a larger generated PDF from the private proof bucket", async () => {
  agreement.status = "completed";
  agreement.signed_pdf_byte_size = large;
  mocks.exists.mockResolvedValue({ data: true, error: null });
  expect((await signedPdf(request, id)).status).toBe(302);
  expect(mocks.bucket.mock.calls).toEqual([["agreement-proofs"], ["agreement-proofs"]]);
  expect(mocks.exists).toHaveBeenCalledWith("workspace/document/signed-agreement.pdf");
});

it.each([memberPdf, invitationPdf])("streams a legacy oversized signing PDF through the signing gate", async (open) => {
  document.byte_size = large;
  fromStorage = new Response("pdf", { headers: { "content-length": String(large) } });
  const response = open === memberPdf ? await memberPdf(request, id) : await invitationPdf(request, token);
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
});

it("keeps signing PDF bytes when the Storage response is collected before the app starts writing", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.7\nfixture");
  fromStorage = new Response(pdf, { headers: { "content-length": String(pdf.length) } });
  const response = await memberPdf(request, id);
  const upstream = fromStorage.body!;

  // Undici cancels an unread, unlocked fetch body when its Response is collected.
  if (!upstream.locked && !fromStorage.bodyUsed) await upstream.cancel();

  const chunks: Uint8Array[] = [];
  await response.body!.pipeTo(new WritableStream({ write: (chunk) => { chunks.push(chunk); } }));
  expect(response.status).toBe(200);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(pdf));
});

it("cancels the Storage stream when signing access is revoked during the read", async () => {
  const cancel = vi.fn();
  fromStorage = new Response(new ReadableStream({ cancel }));
  const originalQuery = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation((table: string) => {
    const query = originalQuery(table);
    if (table === "agreement_signers") query.maybeSingle = () => ({ data: null, error: null });
    return query;
  });

  const response = await memberPdf(request, id);
  expect(response.status).toBe(410);
  expect(cancel).toHaveBeenCalledOnce();
});

it("caps an oversized email download at its remaining grant lifetime", async () => {
  const now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    grantExpiresAt = now + 8_300;
    agreement.status = "completed";
    agreement.signed_pdf_byte_size = large;
    const response = await downloadPdf(request, token);
    expect(response.status).toBe(302);
    expect(mocks.createSignedUrl).toHaveBeenCalledWith(
      "workspace/document/signed-agreement.pdf", 8, { download: "Agreement_signed.pdf" },
    );
    const jwt = new URL(response.headers.get("location")!).searchParams.get("token")!;
    expect(JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).exp * 1000).toBeLessThanOrEqual(grantExpiresAt);
  } finally { clock.mockRestore(); }
});

it("does not mint a Storage URL for the grant of a voided agreement", async () => {
  agreement.status = "voided";
  agreement.signed_pdf_byte_size = large;
  const response = await downloadPdf(request, token);
  expect(response.status).toBe(410);
  expect(await response.text()).toBe("Agreement voided");
  expect(mocks.createSignedUrl).not.toHaveBeenCalled();
});

it("redirects when the Storage stream exceeds the threshold despite older size metadata", async () => {
  fromStorage = new Response("pdf", { headers: { "content-length": "19000001" } });
  const response = await documentPdf(request, id);
  expect(response.status).toBe(302);
  expect(fromStorage.bodyUsed).toBe(true);
  expect(mocks.createSignedUrl).toHaveBeenNthCalledWith(2, "workspace/document/frozen.pdf", 60, { download: "Agreement.pdf" });
});

it.each(routes)("refuses an unauthorized oversized $route without issuing a URL", async ({ open, deny, signed, denialBody }) => {
  if (signed) agreement.status = "completed";
  document.byte_size = large;
  agreement.signed_pdf_byte_size = large;
  deny?.mockRejectedValueOnce(createNotFoundAuthzError());
  grant = false;
  const response = await open();
  expect(response.status).toBe(404);
  expect(await response.text()).toBe(denialBody ?? "Not found.");
  expect(response.headers.get("location")).toBeNull();
  expect(mocks.createSignedUrl).not.toHaveBeenCalled();
});

it.each([
  ["certificate", "Certificate_AGR-7K2M-94QX.pdf"],
  ["combined", "Zażółć_signed_with_certificate.pdf"],
])("redirects an oversized %s only after the member or grant check", async (file, fileName) => {
  Object.assign(agreement, {
    status: "completed", title: "Zażółć", reference: "AGR-7K2M-94QX", certificate_required: true,
    certificate_sha256: "a".repeat(64), certificate_byte_size: large, combined_byte_size: large,
  });
  const selection = new Request("http://localhost:3000?file=" + file);
  for (const response of [await signedPdf(selection, id), await downloadPdf(selection, token)]) {
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("download")).toBe(fileName);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  }
  expect(mocks.createSignedUrl).toHaveBeenLastCalledWith(
    `workspace/document/${file}-agreement.pdf`, 60, { download: fileName },
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
  grant = false;
  expect((await downloadPdf(selection, token)).status).toBe(404);
  mocks.visibleAgreementRow.mockRejectedValueOnce(createNotFoundAuthzError());
  expect((await signedPdf(selection, id)).status).toBe(404);
  expect(mocks.createSignedUrl).toHaveBeenCalledTimes(2);
});

it("keeps missing personal signing PDFs private", async () => {
  mocks.requireSigner.mockRejectedValueOnce(createNotFoundAuthzError());
  const response = await invitationPdf(request, token);
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
