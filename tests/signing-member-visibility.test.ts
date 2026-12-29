// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { createMemberDraft, listMemberAgreements, visibleAgreementRow } from "@/lib/data/real/agreements";
import { requireMemberDocument } from "@/lib/data/real/documents";
import type { MemberProfile, VerifiedMemberAuth } from "@/lib/auth/session";
import type { AgreementRow } from "@/lib/supabase/types";

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const documentId = "00000000-0000-4000-8000-000000000003";
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: () => db }));
vi.mock("@/lib/auth/guards", async (original) => ({
  ...await original<typeof import("@/lib/auth/guards")>(),
  requireAgreementAccess: async () => ({ agreement: { id: "agreement" } }),
  requireDocumentAccess: async () => ({ document: { id: documentId } }),
}));

const auth = { kind: "active", workspaceId: "workspace", memberId: "colleague", orgRole: "org:member" } as VerifiedMemberAuth;
const profile = {
  member: { id: auth.memberId, name: "Ada Example", email: "ada@example.test", emailVerified: false },
  organization: { timezone: "UTC" },
} as MemberProfile;
vi.mock("@/lib/auth/session", () => ({
  getMemberProfile: async () => profile,
}));

function fixture({ expired = false, firstSigned = false, alreadySigned = false, mine = false } = {}) {
  const agreement = {
    id: "agreement", workspace_id: auth.workspaceId, sender_id: mine ? auth.memberId : "sender", document_id: documentId,
    status: "waiting", sign_in_order: true, sent_at: "2026-12-01T10:00:00Z", created_at: "2026-12-01T10:00:00Z",
    expires_at: expired ? "2000-01-01T00:00:00Z" : "2100-01-01T00:00:00Z",
  } as AgreementRow;
  const signer = { agreement_id: "agreement", id: "second", position: 2, member_id: auth.memberId, name: profile.member.name,
    email: profile.member.email, display_email: profile.member.email, signed_at: alreadySigned ? agreement.sent_at : null };
  const first = { id: "first", position: 1, signed_at: firstSigned ? agreement.sent_at : null };
  const doc = { id: documentId, workspace_id: auth.workspaceId, uploaded_by: mine ? auth.memberId : "sender",
    file_name: "test.pdf", page_count: 1, byte_size: 10 };
  db.from.mockImplementation((table: string) => {
    let selection = "";
    let own = false;
    const data = () => {
      if (table === "agreements") return own && !mine ? [] : [agreement];
      if (table === "documents") return [doc];
      if (table === "agreement_signers") return selection.includes("!inner")
        ? [{ ...signer, agreements: { ...agreement, agreement_signers: [first, signer] } }]
        : [signer];
      if (table === "workspace_members") return [{ clerk_user_id: "sender-user" }];
      return [];
    };
    const single = async () => ({ data: data()[0] ?? null, error: null });
    const query = {
      select: (columns = "*") => { selection = columns; return query; },
      eq: (column: string) => { if (column === "sender_id") own = true; return query; },
      not: () => query, order: () => query, range: () => query, in: () => query, is: () => query, or: () => query,
      maybeSingle: single, single,
      then: (resolve: (value: { data: unknown[]; error: null }) => unknown) => {
        return Promise.resolve({ data: data(), error: null }).then(resolve);
      },
    };
    return query;
  });
  db.rpc.mockResolvedValue({ data: { ...agreement, status: "draft" }, error: null });
}

beforeEach(() => { db.from.mockReset(); db.rpc.mockReset(); });

it.each([{ expired: false }, { expired: true, firstSigned: true }])(
  "refuses the list, detail and PDF for a held or overdue colleague ($expired)", async (options) => {
    fixture(options);
    await expect.soft(visibleAgreementRow("agreement", auth)).rejects.toMatchObject({ status: 404 });
    await expect.soft(requireMemberDocument(documentId, auth)).rejects.toMatchObject({ status: 404 });
    await expect.soft(listMemberAgreements(auth, profile)).resolves.toEqual([]);
  },
);

it.each([{ firstSigned: true }, { alreadySigned: true }, { mine: true }])(
  "keeps detail and PDF available for the eligible, signed or sending member %j", async (options) => {
    fixture(options);
    await expect(visibleAgreementRow("agreement", auth)).resolves.toMatchObject({ id: "agreement" });
    await expect(requireMemberDocument(documentId, auth)).resolves.toMatchObject({ id: documentId });
  },
);

it("saves an unverified matching address as an outside signer", async () => {
  fixture({ mine: true });
  await createMemberDraft(auth, profile, {
    title: "Test", documentId, signInOrder: false,
    signers: [{ id: "self", name: profile.member.name, email: profile.member.email, colorSlot: 1 }],
  }, new Headers());
  expect(db.rpc).toHaveBeenCalledWith("save_agreement_draft", expect.objectContaining({
    p_draft: expect.objectContaining({ signers: [expect.objectContaining({ self: false })] }),
  }));
});

it("skips opening history for Library while the personal list still reads it", async () => {
  fixture({ mine: true });
  expect(await listMemberAgreements(auth, profile, "library")).toHaveLength(1);
  expect(db.from).not.toHaveBeenCalledWith("agreement_events");
  expect(await listMemberAgreements(auth, profile)).toHaveLength(1);
  expect(db.from).toHaveBeenCalledWith("agreement_events");
});
