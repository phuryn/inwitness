// @vitest-environment node
import { createHmac, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as issue } from "@/app/api/documents/route";
import { POST as finalize } from "@/app/api/documents/finalize/route";
import { POST as library } from "@/app/api/library/route";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { sendPracticeAgreement } from "@/lib/data/real/agreements";
import { withPreparationSlot, withRenderPreparationSlot } from "@/lib/data/real/upload-capacity";
import * as checker from "@/lib/pdf/prepare-upload";
import { sha256 } from "@/lib/data/real/documents";
import { sweepAbandonedUploads, sweepExpiredDocumentRenders } from "@/lib/data/real/erasure";
import { MAX_UPLOAD_BYTES, readUpload } from "@/lib/data/real/upload-body";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import { pageFixture } from "./fixtures/pdf-pages";

const { storage, find, insert, requireWorkspace, rpc, expiredRenders, removeRenderRows } = vi.hoisted(() => ({
  storage: {
    createSignedUploadUrl: vi.fn(), createSignedUrl: vi.fn(),
    upload: vi.fn(), copy: vi.fn(), remove: vi.fn(),
  },
  find: vi.fn(), insert: vi.fn(), requireWorkspace: vi.fn(), rpc: vi.fn(),
  expiredRenders: vi.fn(), removeRenderRows: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    rpc,
    from: (table: string) => {
      if (table === "mcp_document_renders") return {
        select: () => ({ lte: (column: string, at: string) => ({
          order: () => ({ limit: () => expiredRenders(column, at) }),
        }) }),
        delete: () => ({ lte: (column: string, at: string) => ({
          in: (key: string, ids: string[]) => removeRenderRows(column, at, key, ids),
        }) }),
      };
      const read = { eq: () => read, or: () => read, order: () => read, limit: () => read, maybeSingle: find };
      return { select: () => read, insert };
    },
    storage: { from: () => storage },
  }),
}));
vi.mock("@/lib/data/real/request", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/real/request")>(),
  requireCurrentWorkspace: requireWorkspace,
}));

const site = "https://dev.example.test";
const workspaceId = "workspace-a";
const memberId = "member-a";
const request = vi.fn<typeof fetch>();
let saved: object | null;
const success = <T,>(data: T) => ({ data, error: null });
const actor = (workspace: string) => ({ kind: "active", workspaceId: workspace, memberId, orgRole: "org:member" } as VerifiedMemberAuth);

function control(payload: object, workspace = workspaceId, fileName = "agreement.pdf", client: "current" | "earlier" = "current") {
  return new Request(site + "/api/documents", {
    method: "POST",
    headers: {
      origin: site, "x-inwitness-workspace": workspace, "x-inwitness-filename": fileName,
      "content-type": "application/json", ...(client === "current" && { "x-inwitness-posts-pdf": "1" }),
    },
    body: JSON.stringify(payload),
  });
}

async function issued(size = 1024, fileName?: string) {
  const response = await issue(control({ size }, workspaceId, fileName));
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json() as Promise<{ uploadUrl?: string; contentType: string; ticket: string }>;
}

// An already issued PDF ticket predates the inline transport flag.
function stagedPdfTicket() {
  const id = randomUUID();
  const grant = Buffer.from(JSON.stringify({ id, fileName: "agreement.pdf", expiresAt: Date.now() + 60_000 })).toString("base64url");
  const signature = createHmac("sha256", "example-placeholder")
    .update(JSON.stringify(["document-upload-v1", workspaceId, memberId, grant])).digest("base64url");
  return { ticket: grant + "." + signature, path: workspaceId + "/" + id + "/incoming.pdf" };
}

beforeEach(() => {
  rpc.mockResolvedValue(success(null));
  storage.createSignedUploadUrl.mockResolvedValue(success({ signedUrl: "https://storage.example.test/upload" }));
  storage.createSignedUrl.mockResolvedValue(success({ signedUrl: "https://storage.example.test/read" }));
  storage.upload.mockResolvedValue(success({}));
  storage.copy.mockResolvedValue(success({}));
  storage.remove.mockResolvedValue(success([]));
  saved = null;
  find.mockImplementation(async () => success(saved));
  insert.mockImplementation((row) => ({ select: () => ({
    single: () => { saved = row; return success(row); },
  }) }));
  requireWorkspace.mockImplementation(async (workspace) => actor(workspace));
  const env = {
    APP_BASE_URL: site, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example", CLERK_SECRET_KEY: "sk_test_example",
    SUPABASE_URL: "https://storage.example.test", SUPABASE_SECRET_KEY: "example-placeholder",
    DEV_PREVIEW_ORIGIN: undefined, EMAIL_TRANSPORT: undefined, GOTENBERG_URL: undefined,
    GOTENBERG_USERNAME: undefined, GOTENBERG_PASSWORD: undefined,
    POSTMARK_SERVER_TOKEN: undefined, POSTMARK_FROM_EMAIL: undefined, CRON_SECRET: undefined,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", request);
});

it("removes only the stale upload paths returned by the database through the Storage API", async () => {
  const paths = ["workspace/document/incoming.pdf", "workspace/library/version/incoming.docx"];
  rpc.mockResolvedValueOnce(success(paths)).mockResolvedValueOnce(success([]));
  await sweepAbandonedUploads();
  await sweepAbandonedUploads();
  expect(rpc.mock.calls).toEqual([["stale_upload_objects"], ["stale_upload_objects"]]);
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith(paths);
});

it("keeps expired render rows for retry until their staged PDFs are removed", async () => {
  const rows = [{ id: "render-a", workspace_id: workspaceId }, { id: "render-b", workspace_id: "workspace-b" }];
  expiredRenders.mockResolvedValue(success(rows));
  removeRenderRows.mockResolvedValue(success(null));
  storage.remove.mockResolvedValueOnce({ error: { message: "storage unavailable" } });
  await expect(sweepExpiredDocumentRenders()).rejects.toThrow();
  expect(removeRenderRows).not.toHaveBeenCalled();
  await sweepExpiredDocumentRenders();
  expect(storage.remove).toHaveBeenNthCalledWith(2, [
    "workspace-a/render-a/incoming.pdf", "workspace-b/render-b/incoming.pdf",
  ]);
  expect(expiredRenders).toHaveBeenLastCalledWith("expires_at", expect.any(String));
  expect(removeRenderRows).toHaveBeenCalledExactlyOnceWith(
    "expires_at", expiredRenders.mock.calls[1][1], "id", ["render-a", "render-b"],
  );
});

it("sweeps expired renders in 50-row chunks and continues after Storage and row-delete errors", async () => {
  const rows = Array.from({ length: 151 }, (_, index) => ({ id: `render-${index}`, workspace_id: workspaceId }));
  expiredRenders.mockResolvedValue(success(rows));
  storage.remove.mockResolvedValueOnce({ error: { message: "storage unavailable" } });
  removeRenderRows.mockResolvedValueOnce({ error: { message: "row delete unavailable" } }).mockResolvedValue(success(null));
  await expect(sweepExpiredDocumentRenders()).rejects.toThrow();
  expect(storage.remove.mock.calls.map(([paths]) => paths.length)).toEqual([50, 50, 50, 1]);
  expect(removeRenderRows.mock.calls.map(([, , , ids]) => ids)).toEqual([
    rows.slice(50, 100).map(({ id }) => id),
    rows.slice(100, 150).map(({ id }) => id),
    ["render-150"],
  ]);
});

it.each([
  ["daily_upload_limit", "Your organization reached its daily upload limit. It resets at 00:00 UTC."],
  ["document_storage_limit", "Your organization reached its document storage limit. Contact contact@inwitness.app."],
])("refuses document grants, direct uploads and library grants at the %s limit", async (code, message) => {
  rpc.mockResolvedValue({ data: null, error: { code: "PT429", message: code } });
  const direct = new Request(site + "/api/documents", {
    method: "POST", headers: { origin: site, "x-inwitness-workspace": workspaceId, "x-inwitness-filename": "agreement.pdf" },
    body: "PDF",
  });
  const responses = [
    await issue(control({ size: 1024 })),
    await issue(direct),
    await library(control({ size: 1024, fileName: "agreement.pdf", target: { operation: "upload", folderId: null } })),
  ];
  for (const response of responses) {
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: message });
  }
  expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  expect(storage.upload).not.toHaveBeenCalled();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const wordName = "railway-umowa.docx";
const converterUrl = "http://gotenberg.railway.internal:3000";
const wordUnavailable = "This Word file couldn't be converted. Save it as a PDF and upload that instead.";
const basic = "Basic " + Buffer.from("fixture-user:fixture-password").toString("base64");
const busyMessage = "Document preparation is busy. Try again shortly.";

function rawPdf(bytes: Uint8Array<ArrayBuffer>, ticket?: string) {
  return new Request(site + "/api/documents", {
    method: "POST", body: bytes,
    headers: {
      origin: site, "x-inwitness-workspace": workspaceId, "x-inwitness-filename": "agreement.pdf",
      "content-type": "application/pdf", ...(ticket && { "x-inwitness-ticket": ticket }),
    },
  });
}

it.each(["direct", "agreement or template", "library", "replacement"])(
  "refuses a partial last page before storing it and counts the attempt (%s)", async (entry) => {
    const bytes = await pageFixture("broken");
    let response: Response;
    if (entry === "direct") response = await issue(rawPdf(bytes));
    else if (entry === "agreement or template") response = await finalize(rawPdf(bytes, (await issued(bytes.length)).ticket));
    else {
      const documentId = crypto.randomUUID();
      if (entry === "replacement") saved = { id: documentId, version_id: crypto.randomUUID() };
      const target = entry === "replacement" ? { operation: "replace", documentId } : { operation: "upload", folderId: null };
      const grant = await library(control({ size: bytes.length, fileName: "agreement.pdf", target }));
      expect(grant.status).toBe(201);
      response = await library(rawPdf(bytes, (await grant.json()).ticket));
    }
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Upload failed. Parts of this PDF may not display. Export it again or print it to PDF, then upload the new file." });
    expect(rpc.mock.calls.map(([, args]) => args.p_upload_id)).toEqual([null, expect.any(String)]);
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.copy).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  },
);

it.each(["ordinary", "scan", "cjk", "missing-font"] as const)("accepts the %s page", async (kind) => {
  const result = await issue(rawPdf(await pageFixture(kind)));
  expect(result.status).toBe(201);
  expect(await result.json()).toMatchObject({ pageCount: 1 });
  expect(rpc.mock.calls.map(([, args]) => args.p_upload_id)).toEqual([null, expect.any(String)]);
});

it("accepts every sample PDF through intake", async () => {
  const root = new URL("../public/samples/", import.meta.url);
  const files = (await readdir(root, { recursive: true })).filter((name) => name.endsWith(".pdf"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const bytes = new Uint8Array(await readFile(new URL(file, root)));
    const result = await issue(rawPdf(bytes));
    expect(result.status, file).toBe(201);
  }
});

it("stores the original and checked PDF once and replays the ticket without another start", async () => {
  const bytes = await pageFixture("scan");
  const grant = await issued(bytes.length);
  expect(grant.uploadUrl).toBeUndefined();
  expect((await finalize(control({ ticket: grant.ticket }))).status).toBe(404);
  const result = await finalize(rawPdf(bytes, grant.ticket));
  expect(result.status).toBe(201);
  const document = await result.json();
  expect(await (await finalize(rawPdf(bytes, grant.ticket))).json()).toEqual(document);
  expect(storage.upload).toHaveBeenCalledTimes(2);
  expect(storage.upload.mock.calls[0][0]).toBe(workspaceId + "/" + document.id + "/frozen.pdf");
  expect(storage.upload.mock.calls[1]).toEqual([workspaceId + "/" + document.id + "/original.pdf", bytes,
    { contentType: "application/pdf", upsert: false }]);
  expect(rpc.mock.calls.map(([, args]) => args.p_upload_id)).toEqual([null, document.id]);
});

it("stores both Library files after checking and keeps the version on replay", async () => {
  const bytes = await pageFixture("cjk");
  const grant = await library(control({
    size: bytes.length, fileName: "agreement.pdf", target: { operation: "upload", folderId: null },
  }));
  const { ticket, uploadUrl } = await grant.json();
  expect(uploadUrl).toBeUndefined();
  const result = await library(rawPdf(bytes, ticket));
  expect(result.status).toBe(201);
  const { id } = await result.json();
  expect(await (await library(rawPdf(bytes, ticket))).json()).toEqual({ id });
  expect(rpc.mock.calls.map(([, args]) => args.p_upload_id)).toEqual([null, id]);
  expect(storage.upload).toHaveBeenCalledTimes(2);
  expect(storage.upload.mock.calls[1][1]).toEqual(bytes);
  expect(storage.remove).not.toHaveBeenCalled();
  expect(insert).toHaveBeenCalledOnce();
});

it("uses the start before checking a posted PDF and stops at the daily limit", async () => {
  const refused = vi.spyOn(console, "warn").mockImplementation(() => {});
  const bytes = await pageFixture("broken");
  const grant = await issued(bytes.length);
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PT429", message: "daily_upload_limit" } });
  expect((await finalize(rawPdf(bytes, grant.ticket))).status).toBe(429);
  expect(refused).not.toHaveBeenCalled();
  expect(storage.upload).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
});

it("checks a refused PDF once per ticket", async () => {
  const refused = vi.spyOn(console, "warn").mockImplementation(() => {});
  const bytes = await pageFixture("broken");
  const { ticket } = await issued(bytes.length);
  expect((await finalize(rawPdf(bytes, ticket))).status).toBe(400);
  expect(refused).toHaveBeenCalledExactlyOnceWith("PDF upload refused", { status: "incomplete", reason: "drawing", page: 2 });
  // The database keeps one start per ticket and day.
  rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "duplicate key value" } });
  const again = await finalize(rawPdf(bytes, ticket));
  expect(again.status).toBe(400);
  expect(await again.json()).toEqual({ error: "The upload couldn't be saved. Try again." });
  expect(refused).toHaveBeenCalledOnce();
});

it("asks for a lower resolution when an image is too large, without suggesting a retry", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const result = await issue(rawPdf(await pageFixture("huge-image")));
  expect(result.status).toBe(400);
  expect(await result.json()).toEqual({ error: "Upload failed. An image in this PDF is too large. Scan or save it at a lower resolution, then upload the new file." });
  expect(storage.upload).not.toHaveBeenCalled();
});

it("logs a server fault without the file's name and doesn't blame the PDF", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const bytes = await pageFixture("ordinary");
  // A build without the check's own files.
  vi.spyOn(process, "cwd").mockReturnValue(tmpdir());
  const result = await issue(rawPdf(bytes));
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: "The upload couldn't be saved. Try again." });
  expect(log).toHaveBeenCalledExactlyOnceWith("PDF upload check failed", { code: 1, signal: null });
  expect(storage.upload).not.toHaveBeenCalled();
});

it.each(["agreement", "library"])("gives a tab opened before the release an upload URL and checks its %s PDF", async (entry) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const send = entry === "agreement" ? finalize : library;
  const grant = async () => {
    const response = await (entry === "agreement"
      ? issue(control({ size: 1024 }, workspaceId, "agreement.pdf", "earlier"))
      : library(control({
        size: 1024, fileName: "agreement.pdf", target: { operation: "upload", folderId: null },
      }, workspaceId, "agreement.pdf", "earlier")));
    expect(response.status).toBe(201);
    const issued = await response.json();
    expect(issued.uploadUrl).toBe("https://storage.example.test/upload");
    const path = storage.createSignedUploadUrl.mock.lastCall?.[0] as string;
    expect(path).toMatch(/\/incoming\.pdf$/);
    return { ticket: issued.ticket as string, path };
  };
  const finish = (ticket: string) => send(control({ ticket }, workspaceId, "agreement.pdf", "earlier"));

  const broken = await grant();
  // Its start is used when the URL is issued, as that client expects.
  expect(rpc.mock.calls.map(([, args]) => args.p_upload_id)).toEqual([expect.any(String)]);
  request.mockResolvedValueOnce(new Response(await pageFixture("broken")));
  const refused = await finish(broken.ticket);
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toMatch(/^Upload failed\. Parts of this PDF may not display/);
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith([broken.path]);
  expect(storage.upload).not.toHaveBeenCalled();

  const good = await grant();
  request.mockResolvedValueOnce(new Response(await pageFixture("scan")));
  expect((await finish(good.ticket)).status).toBe(201);
  expect(insert).toHaveBeenCalledOnce();
  // One start for each URL and one for each check.
  expect(new Set(rpc.mock.calls.map(([, args]) => args.p_upload_id)).size).toBe(4);
});

/** Keeps one start per ID, as the database does. */
function recordStarts() {
  const used = new Set<string>();
  rpc.mockImplementation(async (_name, { p_upload_id: id }) => {
    if (id !== null && used.has(id)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
    used.add(id);
    return success(null);
  });
}

it.each(["agreement", "library"])("checks a staged %s PDF once per ticket and leaves its file to the first request", async (entry) => {
  const refused = vi.spyOn(console, "warn").mockImplementation(() => {});
  recordStarts();
  const grant = await (entry === "agreement"
    ? issue(control({ size: 1024 }, workspaceId, "agreement.pdf", "earlier"))
    : library(control({
      size: 1024, fileName: "agreement.pdf", target: { operation: "upload", folderId: null },
    }, workspaceId, "agreement.pdf", "earlier")));
  const { ticket } = await grant.json();
  const bytes = await pageFixture("broken");
  // The same file is there each time, as if it had been uploaded again.
  request.mockImplementation(async () => new Response(bytes));
  const finish = () => (entry === "agreement" ? finalize : library)(control({ ticket }, workspaceId, "agreement.pdf", "earlier"));
  const responses = await Promise.all([finish(), finish(), finish()]);
  expect(responses.map(({ status }) => status)).toEqual([400, 400, 400]);
  expect((await responses[1].json()).error).toBe("The upload couldn't be saved. Try again.");
  expect(refused).toHaveBeenCalledOnce();
  expect(storage.remove).toHaveBeenCalledOnce();
});

it.each(["exact", "short", "missing", "invalid"])("keeps frozen bytes and SHA-256 with content length %s", async (length) => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Prepared agreement");
  const input = new Uint8Array(await pdf.save());
  const previous = new Uint8Array(MAX_UPLOAD_BYTES);
  previous.set(input);
  const header = { exact: String(input.length), short: "10", missing: undefined, invalid: "1.5" }[length];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(input.subarray(0, 10));
      controller.enqueue(input.subarray(10));
      controller.close();
    },
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const bytes = await readUpload(new Response(stream, { headers: header ? { "content-length": header } : {} }));
    expect(bytes.buffer.byteLength).toBeLessThan(MAX_UPLOAD_BYTES);
    if (length === "exact") expect(bytes.buffer.byteLength).toBe(input.length);
    const before = await freezePdfDocument(previous.subarray(0, input.length), sha256);
    const after = await freezePdfDocument(bytes, sha256);
    expect(after.bytes).toEqual(before.bytes);
    expect(after.sha256).toBe(before.sha256);
  } finally {
    vi.useRealTimers();
  }
});

it("checks the practice file once across workspaces and writes separate documents", async () => {
  const check = vi.spyOn(checker, "prepareUploadedPdf");
  const stop = new Error("stop at document insert");
  insert.mockImplementation(() => { throw stop; });
  const profile = { member: { emailVerified: true } } as Parameters<typeof sendPracticeAgreement>[1];
  await Promise.all(["a", "b"].map((workspace) =>
    expect(sendPracticeAgreement(actor(workspace), profile, new Headers())).rejects.toBe(stop)));
  expect(check).toHaveBeenCalledOnce();
  const rows = insert.mock.calls.map(([row]) => row);
  expect(rows.map((row) => row.workspace_id).sort()).toEqual(["a", "b"]);
  expect(rows[0].id).not.toBe(rows[1].id);
  expect(rows[0].sha256).toBe(rows[1].sha256);
  expect(storage.upload).toHaveBeenCalledTimes(4);
  expect(rpc).not.toHaveBeenCalled();
});

it.each(["idle", "overall"])("cancels the upload at the %s deadline even if cancellation stalls", async (mode) => {
  vi.useFakeTimers();
  let end!: () => void;
  let result: Promise<Response> | undefined;
  try {
    let push!: () => void;
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = () => controller.enqueue(Uint8Array.of(1));
        end = () => { if (!cancel.mock.calls.length) controller.error(new Error("test ended")); };
      }, cancel,
    });
    result = issue(new Request(site + "/api/documents", {
      method: "POST", headers: { origin: site, "x-inwitness-workspace": workspaceId, "x-inwitness-filename": "agreement.pdf" },
      body: stream, duplex: "half",
    } as RequestInit));
    for (let i = 0; i < (mode === "idle" ? 0 : 11); i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      push();
    }
    await vi.advanceTimersByTimeAsync(mode === "idle" ? 29_999 : 19_999);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cancel).toHaveBeenCalledOnce();
    expect((await result).status).toBe(429);
    expect(stream.locked).toBe(false);
    expect(rpc.mock.calls.map(([, args]) => args.p_upload_id)).toEqual([null]);
  } finally {
    vi.useRealTimers();
    end();
    await result;
  }
});

it("leaves preparation slots free while staged, Library and direct uploads read bytes", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = new Uint8Array(await pdf.save());
  const release = Promise.withResolvers<void>();
  const readStarted = vi.fn();
  const body = () => new ReadableStream<Uint8Array>({
    async pull(controller) {
      readStarted();
      await release.promise;
      controller.enqueue(bytes);
      controller.close();
    },
  }, { highWaterMark: 0 });
  request.mockImplementation(async () => new Response(body()));
  const { ticket } = stagedPdfTicket();
  const libraryGrant = await library(control({
    size: bytes.length, fileName: "agreement.pdf", target: { operation: "upload", folderId: null },
  }, "workspace-b"));
  expect(libraryGrant.status).toBe(201);
  const libraryTicket = (await libraryGrant.json()).ticket;
  const direct = (workspace: string) => issue(new Request(site + "/api/documents", {
    method: "POST", headers: { origin: site, "x-inwitness-workspace": workspace, "x-inwitness-filename": "agreement.pdf" },
    body: body(), duplex: "half",
  } as RequestInit));

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const libraryRequest = new Request(site + "/api/library", {
    method: "POST", headers: { origin: site, "x-inwitness-workspace": "workspace-b", "x-inwitness-ticket": libraryTicket },
    body: body(), duplex: "half",
  } as RequestInit);
  const active = [finalize(control({ ticket })), library(libraryRequest), direct("workspace-c")];
  const render = vi.fn(async () => {});
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(readStarted).toHaveBeenCalledTimes(3);
    const rendering = withRenderPreparationSlot(render);
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenCalledOnce();
    await rendering;
  } finally {
    release.resolve();
    await Promise.all(active);
    vi.useRealTimers();
  }
  for (const result of await Promise.all(active)) expect(result.status).toBe(201);
});

it("shares three slots, with only one preparation per workspace and a 20 second wait", async () => {
  vi.useFakeTimers();
  const release = Promise.withResolvers<void>();
  const started: string[] = [];
  const hold = (workspace: string) => withPreparationSlot(async () => {
    started.push(workspace);
    await release.promise;
  }, workspace);
  const active = ["a", "a", "b", "c"].map(hold);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["a", "b", "c"]);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(started).toHaveLength(3);
    const refusal = expect(active[1]).rejects.toThrow(busyMessage);
    await vi.advanceTimersByTimeAsync(1);
    await refusal;
  } finally {
    release.resolve();
    await Promise.allSettled(active);
    vi.useRealTimers();
  }
});

async function stageWord() {
  vi.stubEnv("GOTENBERG_URL", converterUrl);
  vi.stubEnv("GOTENBERG_USERNAME", "fixture-user");
  vi.stubEnv("GOTENBERG_PASSWORD", "fixture-password");
  const original = new Uint8Array(await readFile(new URL("./fixtures/" + wordName, import.meta.url)));
  request.mockResolvedValueOnce(new Response(original));
  const { ticket, contentType } = await issued(original.byteLength, wordName);
  const sourcePath = storage.createSignedUploadUrl.mock.lastCall?.[0] as string;
  expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(sourcePath, { upsert: false });
  expect(sourcePath).toMatch(/\/original\.docx$/);
  return { ticket, original, sourcePath, contentType };
}

it("holds a Word conversion at the workspace limit and leaves the staged file for retry", async () => {
  const { ticket } = await stageWord();
  rpc.mockResolvedValue({ data: null, error: { code: "PT429", message: "word_conversion_limit" } });
  const result = await finalize(control({ ticket }));
  expect(result.status).toBe(429);
  expect(await result.json()).toEqual({ error: "Your organization has Word conversions in progress. Try again shortly." });
  expect(request).toHaveBeenCalledTimes(1);
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.upload).not.toHaveBeenCalled();
});

it("serializes Word conversions in one workspace without consuming extra starts", async () => {
  vi.stubEnv("GOTENBERG_URL", converterUrl);
  vi.stubEnv("GOTENBERG_USERNAME", "fixture-user");
  vi.stubEnv("GOTENBERG_PASSWORD", "fixture-password");
  const original = new Uint8Array(await readFile(new URL("./fixtures/" + wordName, import.meta.url)));
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const converted = new Uint8Array(await pdf.save());
  const release = Promise.withResolvers<void>();
  const converter = vi.fn(async () => {
    await release.promise;
    return new Response(converted);
  });
  request.mockImplementation(async (url) => String(url).startsWith(converterUrl) ? converter() : new Response(original));
  rpc.mockImplementation(async (_name, args) => args.p_conversion_slot > 2
    ? { data: null, error: { code: "PT429", message: "word_conversion_limit" } } : success(null));
  const grants = await Promise.all(Array.from({ length: 3 }, () => issued(original.byteLength, wordName)));
  const inFlight = grants.map(({ ticket }) => finalize(control({ ticket })));
  try {
    await vi.waitFor(() => expect(converter).toHaveBeenCalled());
    expect(converter).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    await Promise.all(inFlight);
  }
  expect((await Promise.all(inFlight)).map(({ status }) => status)).toEqual([201, 201, 201]);
  expect(rpc.mock.calls.map(([, args]) => args.p_conversion_slot)).toEqual([0, 0, 0, 1, 1, 1]);
});

it.each(["huge-image", "broken-font", "bad-image"] as const)("checks converted Word output like uploaded PDFs (%s)", async (kind) => {
  const bytes = await pageFixture(kind);
  const pdf = await issue(rawPdf(bytes));
  expect(pdf.status).toBe(400);
  const { ticket } = await stageWord();
  request.mockResolvedValueOnce(new Response(bytes));
  const result = await finalize(control({ ticket }));
  expect(result.status).toBe(400);
  expect(await result.json()).toEqual(await pdf.json());
  expect(storage.upload).not.toHaveBeenCalled();
});

function assertConverterRequest() {
  expect(request).toHaveBeenCalledTimes(2);
  const [url, options] = request.mock.calls[1];
  expect(String(url)).toBe(converterUrl + "/forms/libreoffice/convert");
  expect(options).toMatchObject({ method: "POST", cache: "no-store", redirect: "manual", signal: expect.any(AbortSignal) });
  expect(new Headers(options?.headers).get("authorization")).toBe(basic);
  return options?.body as FormData;
}

it("authenticates Word conversion and keeps the original beside the frozen PDF", async () => {
  const { ticket, original, sourcePath, contentType } = await stageWord();
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Converted fixture");
  request.mockResolvedValueOnce(new Response(new Uint8Array(await pdf.save())));

  const result = await finalize(control({ ticket }));
  expect(result.status).toBe(201);
  expect(await result.json()).toMatchObject({
    fileName: "railway-umowa.pdf", originalFileName: wordName, pageCount: 1,
  });
  const file = assertConverterRequest().get("files");
  expect(file).toBeInstanceOf(File);
  expect(file).toMatchObject({ name: wordName, type: contentType });
  expect(new Uint8Array(await (file as File).arrayBuffer())).toEqual(original);
  expect(storage.createSignedUrl).toHaveBeenCalledExactlyOnceWith(sourcePath, 60);
  expect(storage.upload).toHaveBeenCalledExactlyOnceWith(
    sourcePath.replace("original.docx", "frozen.pdf"), expect.any(Uint8Array), { contentType: "application/pdf", upsert: false },
  );
  expect(storage.remove).not.toHaveBeenCalled();
});

it("refuses a converter non-2xx with the plain Word message", async () => {
  const { ticket, sourcePath } = await stageWord();
  request.mockResolvedValueOnce(new Response("Private LibreOffice diagnostic", { status: 422 }));

  const result = await finalize(control({ ticket }));
  assertConverterRequest();
  expect(result.status).toBe(400);
  expect(await result.json()).toEqual({ error: wordUnavailable });
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith([sourcePath]);
  expect(storage.upload).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
});

it.each(["declared size", "streamed size"])("rejects a converter response past the %s limit before parsing", async (mode) => {
  const { ticket } = await stageWord();
  const cancel = vi.fn();
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return controller.close();
      sent = true;
      controller.enqueue(new Uint8Array(mode === "declared size" ? 1 : 18_000_001));
    },
    cancel,
  }, { highWaterMark: 0 });
  const response = new Response(stream, mode === "declared size" ? { headers: { "content-length": "18000001" } } : {});
  const buffer = vi.spyOn(response, "arrayBuffer");
  request.mockResolvedValueOnce(response);
  const result = await finalize(control({ ticket }));
  expect(result.status).toBe(413);
  expect(await result.json()).toEqual({ error: "Choose a file up to 18 MB." });
  expect(buffer).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
  expect(storage.upload).not.toHaveBeenCalled();
});

it("aborts an unresponsive authenticated converter at its request deadline", async () => {
  const { ticket } = await stageWord();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 45_000 ? 10 : ms));
  const aborted = vi.fn();
  request.mockImplementationOnce(async (_url, options) => {
    const signal = options!.signal!;
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => { aborted(); reject(signal.reason); }, { once: true });
    });
  });
  const result = await finalize(control({ ticket }));
  assertConverterRequest();
  expect(deadline).toHaveBeenCalledWith(45_000);
  expect(aborted).toHaveBeenCalledTimes(1);
  expect(result.status).toBe(429);
  expect(await result.json()).toEqual({ error: busyMessage, code: "upload_busy" });
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.upload).not.toHaveBeenCalled();
});

it.each([429, 502, 503, 504, "network", "response stream"] as const)("keeps the staged Word file on converter %s and accepts the same ticket", async (failure) => {
  const { ticket, original } = await stageWord();
  if (failure === "network") request.mockRejectedValueOnce(new TypeError("fetch failed"));
  else if (failure === "response stream") {
    request.mockResolvedValueOnce(new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("terminated")) })));
  } else request.mockResolvedValueOnce(new Response(null, { status: failure }));
  const result = await finalize(control({ ticket }));
  expect(result.status).toBe(429);
  expect(await result.json()).toEqual({ error: busyMessage, code: "upload_busy" });
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.upload).not.toHaveBeenCalled();

  const pdf = await PDFDocument.create();
  pdf.addPage();
  request.mockResolvedValueOnce(new Response(original)).mockResolvedValueOnce(new Response(new Uint8Array(await pdf.save())));
  expect((await finalize(control({ ticket }))).status).toBe(201);
  expect(storage.createSignedUploadUrl).toHaveBeenCalledTimes(1);
  expect(rpc.mock.calls.filter(([, args]) => args.p_conversion_slot === 0)).toHaveLength(1);
});

it("refuses a Word file over the cap before calling the converter", async () => {
  const { ticket, sourcePath } = await stageWord();
  request.mockReset().mockResolvedValueOnce(new Response(null, { headers: { "content-length": "18000001" } }));
  const result = await finalize(control({ ticket }));
  expect(result.status).toBe(413);
  expect(await result.json()).toEqual({ error: "Choose a file up to 18 MB." });
  expect(request).toHaveBeenCalledTimes(1);
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith([sourcePath]);
});

it("finishes an older staged PDF ticket and replays the same document without writing twice", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = await pdf.save();
  request.mockImplementation(async () => new Response(new Uint8Array(bytes)));
  const grant = stagedPdfTicket();
  const path = grant.path;
  expect(path).toMatch(/^workspace-a\/[\da-f-]{36}\/incoming\.pdf$/);
  const response = await finalize(control({ ticket: grant.ticket, path: "workspace-b/foreign.pdf" }));
  expect(response.status).toBe(201);
  const document = await response.json();
  expect(document).toMatchObject({ fileName: "agreement.pdf", pageCount: 1 });
  expect(storage.createSignedUrl).toHaveBeenCalledExactlyOnceWith(path, 60);
  expect(storage.copy).toHaveBeenCalledExactlyOnceWith(path, path.replace("incoming.pdf", "original.pdf"));
  expect(storage.upload).toHaveBeenCalledWith(path.replace("incoming.pdf", "frozen.pdf"), expect.any(Uint8Array), {
    upsert: false, contentType: "application/pdf",
  });
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith([path]);
  const replay = await finalize(control({ ticket: grant.ticket }));
  expect(replay.status).toBe(201);
  expect(await replay.json()).toStrictEqual(document);
  expect(insert).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
});

it("refuses a grant from another workspace and a forged document path before accessing Storage", async () => {
  const { ticket } = await issued();
  const [payload, signature] = ticket.split(".");
  const changed = { ...JSON.parse(Buffer.from(payload, "base64url").toString()), id: "00000000-0000-4000-8000-000000000001" };
  const forged = Buffer.from(JSON.stringify(changed)).toString("base64url") + "." + signature;
  const foreign = await finalize(control({ ticket }, "workspace-b"));
  const tampered = await finalize(control({ ticket: forged }));
  expect([foreign.status, tampered.status]).toEqual([404, 404]);
  expect(await foreign.text()).toBe(await tampered.text());
  expect(find).not.toHaveBeenCalled();
  expect(storage.createSignedUrl).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
});

it("freezes 500 pages and refuses 501 with plain copy", async () => {
  const pdf = await PDFDocument.create();
  for (let page = 0; page < 500; page++) pdf.addPage();
  const bytes = await pdf.save();
  const allowed = await issued(bytes.length);
  const accepted = await finalize(rawPdf(new Uint8Array(bytes), allowed.ticket));
  expect(accepted.status).toBe(201);
  expect(await accepted.json()).toMatchObject({ pageCount: 500 });

  saved = null;
  pdf.addPage();
  const overLimit = await pdf.save();
  const refused = await issued(overLimit.length);
  const rejected = await finalize(rawPdf(new Uint8Array(overLimit), refused.ticket));
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toEqual({ error: "Choose a PDF with 500 pages or fewer." });
  expect(storage.upload).toHaveBeenCalledTimes(2);
  expect(storage.remove).not.toHaveBeenCalled();
  expect(insert).toHaveBeenCalledTimes(1);
});

it.each([
  { headers: { "content-length": "18000001" }, status: 413, message: "Choose a file up to 18 MB." },
  { headers: { "content-length": "9" }, status: 400, message: "Could not read that PDF file. Make sure it is a valid, unencrypted PDF." },
])("deletes an invalid staged object and returns $status", async ({ headers, status, message }) => {
  const { ticket, path } = stagedPdfTicket();
  request.mockResolvedValueOnce(new Response("not a PDF", { headers }));
  const response = await finalize(control({ ticket }));
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: message });
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith([path]);
  expect(insert).not.toHaveBeenCalled();
});
