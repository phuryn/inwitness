import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST as libraryUpload } from "@/app/api/library/route";
import { GET as libraryFile } from "@/app/library/documents/[id]/file/route";
import { setSessionVerifierForTesting, type MemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { listMemberAgreements, startLibraryDraft } from "@/lib/data/real/agreements";
import { DOCUMENT_BUCKET, sha256 } from "@/lib/data/real/documents";
import { editFolder, editLibraryDocument, listLibraryDocuments, requireLibraryDocument } from "@/lib/data/real/library";
import { libraryFilePaths } from "@/lib/domain/library-files";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

let db: Client;
let owner: VerifiedMemberAuth;
let foreign: VerifiedMemberAuth;
let colleague: VerifiedMemberAuth;
let active: VerifiedMemberAuth;
const workspaces: string[] = [];
const storage = () => createAdminSupabaseForTest().storage.from(DOCUMENT_BUCKET);
const paths = new Set<string>();

function profile(auth: VerifiedMemberAuth): MemberProfile {
  return {
    member: {
      id: auth.memberId, orgId: auth.workspaceId, name: "Alex Sender", firstName: "Alex",
      initials: "AS", email: "sender@example.test", emailVerified: true, savedSignatureStyle: null,
      savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
    },
    organization: { id: auth.workspaceId, name: "Library fixture", initials: "LF", logoKind: "monogram", timezone: "UTC" },
  };
}

async function member(workspace?: VerifiedMemberAuth) {
  const clerkOrgId = workspace?.clerkOrgId ?? `org_${randomUUID().replaceAll("-", "")}`;
  const clerkUserId = `user_${randomUUID().replaceAll("-", "")}`;
  const workspaceId = workspace?.workspaceId ?? (await db.query("select id from public.ensure_workspace($1)", [clerkOrgId])).rows[0].id;
  if (!workspace) workspaces.push(workspaceId);
  const { rows: [{ id: memberId }] } = await db.query("select id from public.ensure_workspace_member($1,$2)", [workspaceId, clerkUserId]);
  return { kind: "active", clerkOrgId, clerkUserId, memberId, workspaceId, orgRole: "org:member", workspaceTimezone: "UTC" } satisfies VerifiedMemberAuth;
}

beforeAll(async () => {
  db = await connectDevDb();
  owner = await member();
  foreign = await member();
  colleague = await member(owner);
  active = owner;
  setSessionVerifierForTesting({ verifySession: async () => active, getMemberProfile: async (auth) => profile(auth) });
});

afterAll(async () => {
  setSessionVerifierForTesting(null);
  if (!db) return;
  try {
    if (paths.size) expect((await storage().remove([...paths])).error).toBeNull();
    await db.query("delete from public.workspaces where id = any($1::uuid[])", [workspaces]);
  } finally { await db.end(); }
});

const headers = new Headers({ "content-type": "application/json", "sec-fetch-site": "same-origin", "x-inwitness-posts-pdf": "1" });

async function uploadRequest(auth: VerifiedMemberAuth, body: object) {
  active = auth;
  const incoming = new Headers(headers);
  incoming.set("x-inwitness-workspace", auth.workspaceId);
  return libraryUpload(new Request("http://localhost:3000/api/library", {
    method: "POST", headers: incoming, body: JSON.stringify(body),
  }));
}

async function upload(folderId: string) {
  const document = await PDFDocument.create();
  document.addPage();
  const bytes = await document.save();
  const issued = await uploadRequest(owner, { fileName: "Client NDA.pdf", size: bytes.length,
    target: { operation: "upload", folderId } });
  expect(issued.status).toBe(201);
  const { ticket, contentType } = await issued.json();
  const denied = await uploadRequest(foreign, { ticket });
  expect(denied.status).toBe(404);
  active = owner;
  const finalized = await libraryUpload(new Request("http://localhost:3000/api/library", {
    method: "POST", body: new Uint8Array(bytes),
    headers: { "content-type": contentType, "sec-fetch-site": "same-origin", "x-inwitness-workspace": owner.workspaceId,
      "x-inwitness-ticket": ticket },
  }));
  expect(finalized.status).toBe(201);
  const { id } = await finalized.json();
  const source = await requireLibraryDocument(owner, id);
  Object.values(libraryFilePaths(owner.workspaceId, source.version_id, source.extension)).forEach((path) => paths.add(path));
  expect(await (await uploadRequest(owner, { ticket })).json()).toEqual({ id });
  return source;
}

function folder(auth: VerifiedMemberAuth, name: string, parent: string | null = null) {
  return editFolder(auth, "create", null, parent, name);
}

it("keeps the tree acyclic and rejects foreign folder, document, upload and file IDs at their entry points", async () => {
  const root = await folder(owner, "Clients");
  const nested = await folder(owner, "Fernhill", root);
  const other = await folder(foreign, "A foreign folder");
  const document = await upload(nested);
  await expect(editFolder(owner, "move", root, nested, null)).rejects.toThrow("Choose a destination outside this folder");
  await expect(editFolder(owner, "delete", root, null, null)).rejects.toThrow("This folder still has items");
  await expect(editFolder(owner, "delete", nested, null, null)).rejects.toThrow("This folder still has items");
  await expect(listLibraryDocuments(foreign, nested)).rejects.toMatchObject({ status: 404 });
  await expect(editFolder(foreign, "move", nested, other, null)).rejects.toMatchObject({ status: 404 });
  await expect(editFolder(owner, "move", nested, other, null)).rejects.toMatchObject({ status: 404 });
  await expect(requireLibraryDocument(foreign, document.id)).rejects.toMatchObject({ status: 404 });
  await expect(editLibraryDocument(foreign, document.id, { operation: "move", folderId: other })).rejects.toMatchObject({ status: 404 });
  await expect(editLibraryDocument(owner, document.id, { operation: "move", folderId: other })).rejects.toMatchObject({ status: 404 });
  await expect(startLibraryDraft(foreign, profile(foreign), document.id, headers)).rejects.toMatchObject({ status: 404 });
  const forged = await uploadRequest(foreign, { fileName: "Guess.pdf", size: 15, target: { operation: "replace", documentId: document.id } });
  expect(forged.status).toBe(404);
  const route = () => libraryFile(new Request(`http://localhost:3000/library/documents/${document.id}/file`),
    { params: Promise.resolve({ id: document.id }) });
  expect((await route()).status).toBe(404);
  active = colleague;
  const shared = await route();
  expect(shared.status).toBe(200);
  expect(sha256(new Uint8Array(await shared.arrayBuffer()))).toBe(document.sha256);
  const guessed = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/public/${DOCUMENT_BUCKET}/${libraryFilePaths(
    owner.workspaceId, document.version_id, document.extension,
  ).frozen}`);
  expect([400, 401, 403, 404]).toContain(guessed.status);
  await editLibraryDocument(owner, document.id, { operation: "rename", name: "Signed-service source" });
  await editLibraryDocument(owner, document.id, { operation: "move", folderId: root });
  expect(await requireLibraryDocument(colleague, document.id)).toMatchObject({
    name: "Signed-service source", folder_id: root, version_id: document.version_id, sha256: document.sha256,
  });
  await editFolder(owner, "delete", nested, null, null);
  await expect(listLibraryDocuments(owner, nested)).rejects.toMatchObject({ status: 404 });
});

it("preserves the source through Send, a signature and void, and preserves both sent copies through move and delete", async () => {
  const root = await folder(owner, "Contractors");
  const target = await folder(owner, "2027", root);
  const other = await folder(foreign, "Foreign");
  const source = await upload(root);
  const data = await storage().download(libraryFilePaths(owner.workspaceId, source.version_id, source.extension).frozen);
  expect(data.error).toBeNull();
  const frozen = sha256(new Uint8Array(await data.data!.arrayBuffer()));
  expect(frozen).toBe(source.sha256);
  const raw = await storage().download(libraryFilePaths(owner.workspaceId, source.version_id, source.extension).original);
  expect(raw.error).toBeNull();
  const original = sha256(new Uint8Array(await raw.data!.arrayBuffer()));
  const ids = await Promise.all([
    startLibraryDraft(owner, profile(owner), source.id, headers),
    startLibraryDraft(owner, profile(owner), source.id, headers),
  ]);
  const { rows: copies } = await db.query(
    "select a.id,a.folder_id,d.id as document_id,d.sha256 from public.agreements a join public.documents d on d.workspace_id=a.workspace_id and d.id=a.document_id where a.workspace_id=$1 and a.id=any($2::uuid[])",
    [owner.workspaceId, ids],
  );
  expect(new Set(copies.map((copy) => copy.document_id)).size).toBe(2);
  await expect(listMemberAgreements(colleague, profile(colleague))).resolves.toEqual([]);
  await db.query("begin");
  try {
    for (const copy of copies) {
      expect(copy).toMatchObject({ folder_id: root, sha256: frozen });
      paths.add(`${owner.workspaceId}/${copy.document_id}/frozen.pdf`);
      paths.add(`${owner.workspaceId}/${copy.document_id}/original.pdf`);
      const { rows: signers } = await db.query("select id from public.agreement_signers where workspace_id=$1 and agreement_id=$2",
        [owner.workspaceId, copy.id]);
      const self = signers[0].id;
      const second = "outside";
      const fields = [self, second].map((signer_id, index) => ({
        id: `signature-${index}`, signer_id, type: "signature", required: true, page: 1, x: 10, y: 30 + index * 40, width: 120, height: 24,
      }));
      const draft = { document_id: copy.document_id, title: "Library agreement", subject: "Library agreement", message: "",
        signers: [{ id: self, self: true, color_slot: 1 }, { id: second, self: false, color_slot: 2, name: "Outside signer", email: "outside@example.test" }],
        copy_recipients: [], fields };
      await db.query("select public.save_agreement_draft($1,$2,$3,0,$4,null,null)", [owner.workspaceId, owner.memberId, copy.id, draft]);
      const deliveries = [{ signer_id: self, token_hash: sha256(Buffer.from(randomUUID())), message: null },
        { signer_id: second, token_hash: sha256(Buffer.from(randomUUID())),
          message: { subject: "Sign", text: "Fixture", html: "<p>Fixture</p>", signing_url: "http://localhost:3000/sign/fixture" } }];
      await db.query("select public.send_agreement($1,$2,$3,1,$4,null,null)",
        [owner.workspaceId, owner.memberId, copy.id, JSON.stringify(deliveries)]);
      for (const kind of ["opened", "consented"]) {
        await db.query("select public.record_signer_activity($1,$2,$3,$4,null,null,$5)",
          [owner.workspaceId, copy.id, self, kind, owner.memberId]);
      }
      const signature = { "signature-0": "Alex Sender" };
      await db.query("select public.save_signing_draft($1,$2,$3,0,$4,'script',null,null,$5)",
        [owner.workspaceId, copy.id, self, {}, owner.memberId]);
      await db.query("select public.finish_signing($1,$2,$3,1,$4,$5,null,null,$6)",
        [owner.workspaceId, copy.id, self, signature, sha256(Buffer.from(randomUUID())), owner.memberId]);
      await db.query("select public.close_agreement($1,$2,'voided',null,$3,'Alex Sender','Test closure',null,null)",
        [owner.workspaceId, copy.id, owner.memberId]);
    }
    // The local fixture's receipts are never offered to the deployed worker.
    await db.query("delete from public.email_outbox where workspace_id=$1", [owner.workspaceId]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  expect(await requireLibraryDocument(owner, source.id)).toEqual(source);
  const unchanged = await storage().download(libraryFilePaths(owner.workspaceId, source.version_id, source.extension).frozen);
  expect(sha256(new Uint8Array(await unchanged.data!.arrayBuffer()))).toBe(frozen);
  const readCopies = async () => (await db.query("select * from public.agreements where workspace_id=$1 and id=any($2::uuid[]) order by id",
    [owner.workspaceId, ids])).rows;
  const before = await readCopies();
  expect(before.map(({ status }) => status)).toEqual(["voided", "voided"]);
  const { rows: signed } = await db.query("select agreement_id from public.agreement_signers where workspace_id=$1 and agreement_id=any($2::uuid[]) and signed_at is not null",
    [owner.workspaceId, ids]);
  expect(signed.map(({ agreement_id }) => agreement_id).sort()).toEqual([...ids].sort());
  const move = (actor: VerifiedMemberAuth, agreement: string, destination: string) => db.query(
    "select public.move_filed_agreement($1,$2,$3,$4)", [actor.workspaceId, actor.memberId, agreement, destination],
  );
  await expect(move(foreign, ids[0], other)).rejects.toMatchObject({ code: "PT404" });
  await expect(move(colleague, ids[0], target)).rejects.toMatchObject({ code: "PT404" });
  await expect(move(owner, ids[0], other)).rejects.toMatchObject({ code: "PT404" });
  await move(owner, ids[0], target);
  const moved = before.map((row) => row.id === ids[0] ? { ...row, folder_id: target } : row);
  expect(await readCopies()).toEqual(moved);
  await editLibraryDocument(owner, source.id, { operation: "delete" });
  await expect(requireLibraryDocument(owner, source.id)).rejects.toMatchObject({ status: 404 });
  expect(await readCopies()).toEqual(moved);
  for (const copy of copies) {
    const stored = await storage().download(`${owner.workspaceId}/${copy.document_id}/frozen.pdf`);
    expect(stored.error).toBeNull();
    expect(sha256(new Uint8Array(await stored.data!.arrayBuffer()))).toBe(frozen);
    const storedOriginal = await storage().download(`${owner.workspaceId}/${copy.document_id}/original.pdf`);
    expect(storedOriginal.error).toBeNull();
    expect(sha256(new Uint8Array(await storedOriginal.data!.arrayBuffer()))).toBe(original);
  }
});
