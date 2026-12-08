import { describe, expect, it } from "vitest";
import { defaultSigningOrder, matchVerifiedMemberEmails, signingTurn, summarizeAgreementState } from "@/lib/domain/rules";
import { signingDeliveries } from "@/lib/email/signing-message";
import type { Agreement, AgreementSigner, Member } from "@/lib/data/types";

const member: Member = {
  id: "sender", name: "Marta", firstName: "Marta", email: "marta@example.com", initials: "M",
  emailVerified: true, orgId: "workspace", addSelfAsSignerByDefault: true,
  savedSignatureStyle: null, savedSignaturePickedAt: null,
};
const self: AgreementSigner = {
  id: "marta", name: member.name, email: member.email, initials: "M", colorSlot: 1,
  isOrgMember: true, status: "waiting", memberId: member.id,
};
const outside: AgreementSigner = {
  id: "sofia", name: "Sofia", email: "sofia@example.net", initials: "S", colorSlot: 2,
  isOrgMember: false, status: "waiting",
};
const colleague: AgreementSigner = {
  ...outside, id: "tomasz", name: "Tomasz", email: "tomasz@example.com", isOrgMember: true, memberId: "colleague",
};
const organization = { id: "workspace", name: "Brightline", initials: "B", logoKind: "monogram" as const, timezone: "UTC" };
const agreement: Agreement = {
  id: "agreement", code: "ABC", orgId: "workspace", title: "Services", subject: "Please sign", message: "",
  status: "waiting", senderId: member.id, senderName: member.name, senderFirstName: member.firstName,
  senderEmail: member.email, createdAt: "2026-12-04T10:00:00Z",
  document: { id: "document", fileName: "services.pdf", pageCount: 1, fileSizeLabel: "3 KB" },
  signers: [outside, self], fields: [], events: [],
  copyRecipients: [{ id: "copy", email: "copy@example.net", initials: "C" }],
};

describe("signing order", () => {
  it("defaults the sender to last and reports only unsigned predecessors with order on", () => {
    expect(defaultSigningOrder([self, outside, colleague], member.email)).toEqual([outside, colleague, self]);
    expect(signingTurn(false, [outside, self], self.id)).toEqual([]);
    expect(signingTurn(true, [outside, colleague, self], self.id)).toEqual([outside, colleague]);
    expect(signingTurn(true, [{ ...outside, status: "signed" }, colleague, self], self.id)).toEqual([colleague]);
    expect(signingTurn(true, [outside, self], outside.id)).toEqual([]);
  });

  it("shows whose turn it is and moves the sender into Needs my signature only when ready", () => {
    const ordered = { ...agreement, signInOrder: true };
    expect(summarizeAgreementState(ordered, member.email, member.id)).toMatchObject({
      bucket: "waiting", currentTurn: outside,
    });
    expect(summarizeAgreementState({ ...ordered, signers: [{ ...outside, status: "signed" }, self] },
      member.email, member.id)).toMatchObject({ bucket: "needs-signature", currentTurn: self });
    expect(summarizeAgreementState(agreement, member.email, member.id)).toMatchObject({
      bucket: "needs-signature", currentTurn: null,
    });
  });

  it("pairs verified addresses with current members and ignores unverified and unrelated addresses", () => {
    expect(matchVerifiedMemberEmails(
      [" TOMASZ@example.com ", "unverified@example.com", "outside@example.com"],
      [{ id: "user", emailAddresses: [
        { emailAddress: "tomasz@example.com", verification: { status: "verified" } },
        { emailAddress: "unverified@example.com", verification: { status: "unverified" } },
        { emailAddress: "other@example.com", verification: { status: "verified" } },
      ] }],
    )).toEqual(new Map([["tomasz@example.com", "user"]]));
  });

  it("uses a signed-in email link for a colleague and leaves copy recipients out of invitations", () => {
    const invitation = (item: Agreement) => signingDeliveries(item, { member, organization },
      "https://example.com", agreement.createdAt);
    const unordered = invitation({ ...agreement, signers: [outside, colleague, self] });
    expect(unordered.map((receipt) => receipt.signer_id)).toEqual([outside.id, colleague.id, self.id]);
    expect(unordered[0].message?.signing_url).toMatch(/\/sign\//);
    expect(unordered[1].message?.signing_url).toBe("https://example.com/agreements/agreement/sign");
    expect(unordered[1].message?.text).toContain("Needs my signature");
    expect(unordered[2].message).toBeNull();
    const ordered = invitation({ ...agreement, signInOrder: true, signers: [outside, colleague, self] });
    expect(ordered[1].message?.subject).toBe("Your turn to sign: Services");
    expect(ordered[1].message?.text).toContain("Sofia signed");
    expect(ordered[2].message?.text).toContain("Tomasz signed");
  });
});
