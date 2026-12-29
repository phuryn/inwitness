// @vitest-environment node
import { expect, it, vi } from "vitest";
import { memberAgreementResponse } from "@/lib/data/real/agreement-reads";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({
  findWorkspaceMembersByEmail: lookup, getMemberProfile: async () => ({ member: { id: "sender" } }),
}));
vi.mock("@/lib/data/real/request", () => ({
  requireCurrentWorkspace: async () => ({ memberId: "sender", clerkOrgId: "org" }),
}));
vi.mock("@/lib/data/real/agreements", () => ({
  readAgreement: async (id: string) => ({
    status: id, senderId: "sender", signers: [
      { memberId: "sender", email: "sender@example.test", isOrgMember: true },
      { email: "Director@example.test", isOrgMember: false },
      { email: "outside@example.test", isOrgMember: false },
    ],
  }),
}));

it("checks typed addresses only for Review and returns membership without Clerk IDs", async () => {
  lookup.mockResolvedValue(new Map([["director@example.test", "clerk-director"]]));
  const review = new Request("https://example.test/agreements/draft?view=review");
  await memberAgreementResponse(new Request("https://example.test/agreements/draft"), "draft");
  await memberAgreementResponse(review, "waiting");
  expect(lookup).not.toHaveBeenCalled();
  const response = await memberAgreementResponse(review, "draft");
  const body = await response.json();
  expect(JSON.stringify(body)).not.toContain("clerk-director");
  expect(body).toMatchObject({ signers: [
    { isOrgMember: true }, { isOrgMember: true }, { isOrgMember: false },
  ] });
  expect(lookup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clerkOrgId: "org" }),
    ["director@example.test", "outside@example.test"]);
});

it("keeps the existing draft flags if the Review membership lookup fails", async () => {
  lookup.mockRejectedValueOnce(new Error("Unavailable"));
  const response = await memberAgreementResponse(new Request("https://example.test/agreements/draft?view=review"), "draft");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "draft", signers: [
    { isOrgMember: true }, { isOrgMember: false }, { isOrgMember: false },
  ] });
});
