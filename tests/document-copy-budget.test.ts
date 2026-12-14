// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { MemberProfile, VerifiedMemberAuth } from "@/lib/auth/session";
import { copyMemberAgreement, startLibraryDraft, startTemplateDraft } from "@/lib/data/real/agreements";
import { sha256, UploadBudgetError } from "@/lib/data/real/documents";
import { createTemplate, fromAgreementDocument, stagePdfWithSenderValues } from "@/lib/data/real/templates";
import type { TemplateDefinition } from "@/lib/domain/templates";
import type { DocumentRow } from "@/lib/supabase/types";

const { read, insert, rpc, storage } = vi.hoisted(() => ({
  read: vi.fn(),
  insert: vi.fn(),
  rpc: vi.fn(),
  storage: {
    createSignedUrl: vi.fn(),
    copy: vi.fn(),
    upload: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    rpc,
    from: (table: string) => {
      const query = {
        eq: () => query,
        is: () => query,
        maybeSingle: () => read(table),
        neq: () => read(table),
      };
      return { insert, select: () => query };
    },
    storage: { from: () => storage },
  }),
}));

const auth = {
  kind: "active", orgRole: "org:member", workspaceId: randomUUID(), memberId: randomUUID(),
  clerkUserId: "user_sender", clerkOrgId: "org_sender", workspaceTimezone: "UTC",
} satisfies VerifiedMemberAuth;
const profile = {
  member: { name: "Sender", addSelfAsSignerByDefault: false },
} as MemberProfile;
const documentId = randomUUID();
const agreementId = randomUUID();
const libraryId = randomUUID();
const templateId = randomUUID();
const headers = new Headers();
const settings = {
  name: "Service agreement", language: "English", folderId: null,
  definition: {
    roles: [{ id: "client", label: "Client", kind: "signer" }],
    fields: [{
      id: "signature", signerId: "client", type: "signature", required: true,
      rect: { page: 1, x: 30, y: 30, width: 140, height: 50 },
    }],
    values: [{ id: "fee", label: "Fee", rect: { page: 1, x: 30, y: 130, width: 140, height: 30 } }],
    signInOrder: false,
  } satisfies TemplateDefinition,
};
const useTemplate = {
  revision: 1,
  people: { client: { name: "Client", email: "client@example.test" } },
  values: { fee: "100" },
};

let bytes: Uint8Array<ArrayBuffer>;
let document: DocumentRow;

beforeAll(async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  bytes = new Uint8Array(await pdf.save());
  document = {
    id: documentId, workspace_id: auth.workspaceId, uploaded_by: auth.memberId,
    file_name: "agreement.pdf", original_file_name: "agreement.pdf", original_pdf_available: true,
    byte_size: bytes.byteLength, page_count: 1, sha256: sha256(bytes),
  } as DocumentRow;
});

beforeEach(() => {
  vi.clearAllMocks();
  const records = {
    agreements: {
      id: agreementId, workspace_id: auth.workspaceId, sender_id: auth.memberId, document_id: documentId,
      status: "waiting", expires_at: "2020-01-01T00:00:00Z",
    },
    agreement_signers: [],
    library_documents: {
      id: libraryId, workspace_id: auth.workspaceId, name: "agreement.pdf", version_id: documentId, extension: "pdf",
    },
    templates: {
      id: templateId, workspace_id: auth.workspaceId, format: "pdf", name: settings.name, definition: settings.definition, revision: 1,
      file_name: document.file_name, original_name: document.original_file_name,
    },
  };
  read.mockImplementation((table: keyof typeof records) => ({ data: records[table], error: null }));
  insert.mockResolvedValue({ error: null });
  storage.copy.mockResolvedValue({ error: null });
  storage.upload.mockResolvedValue({ error: null });
  storage.remove.mockResolvedValue({ error: null });
  storage.createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://storage.example.test/file" }, error: null });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes)));
});

afterEach(() => vi.unstubAllGlobals());

const copyPaths = [
  ["starting a draft from a library document", () => startLibraryDraft(auth, profile, libraryId, headers)],
  ["copying a closed agreement", () => copyMemberAgreement(auth, agreementId, headers)],
  ["saving a new template", () => createTemplate(auth, profile.member.name, fromAgreementDocument(document), settings)],
  ["starting a draft from a template", () => startTemplateDraft(auth, profile, templateId, useTemplate, headers)],
  ["sending from a template via MCP", () => startTemplateDraft(auth, profile, templateId, useTemplate, headers,
    { id: randomUUID(), intentHash: "fixture", message: "Please sign" })],
  ["preparing a new PDF with sender values", () => stagePdfWithSenderValues(document, bytes,
    [{ ...settings.definition.values[0], value: "100" }])],
] as const;

const refusals = [
  ["daily_upload_limit", "Your organization reached its daily upload limit. It resets at 00:00 UTC."],
  ["document_storage_limit", "Your organization reached its document storage limit. Contact contact@inwitness.app."],
] as const;

it.each(copyPaths.flatMap(([path, copy]) => refusals.map(([code, message]) => ({ path, copy, code, message }))))(
  "refuses $path at the $code limit before writing",
  async ({ copy, code, message }) => {
    rpc.mockImplementation(async (name: string) => name === "admit_document_upload"
      ? { data: null, error: { code: "PT429", message: code } }
      : { data: { id: agreementId }, error: null });

    const outcome = await copy().then(() => null, (error: unknown) => error);

    expect.soft(storage.copy).not.toHaveBeenCalled();
    expect.soft(storage.upload).not.toHaveBeenCalled();
    expect.soft(storage.remove).not.toHaveBeenCalled();
    expect.soft(insert).not.toHaveBeenCalled();
    expect.soft(rpc).toHaveBeenCalledExactlyOnceWith("admit_document_upload", {
      p_workspace_id: auth.workspaceId, p_upload_id: expect.any(String), p_conversion_slot: 0,
    });
    expect(outcome).toBeInstanceOf(UploadBudgetError);
    expect(outcome).toHaveProperty("message", message);
  },
);
