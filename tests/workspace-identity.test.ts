import { expect, it } from "vitest";
import { checkDb } from "@/lib/data/real/request";
import { signingDeliveries } from "@/lib/email/signing-message";
import type { MemberProfile } from "@/lib/auth/session";
import type { Agreement } from "@/lib/data/types";

const profile: MemberProfile = {
  member: {
    id: "member", name: "Anna Kowalska", firstName: "Anna", email: "anna@example.test",
    emailVerified: true, initials: "AK", orgId: "workspace",
    savedSignatureStyle: null, savedSignaturePickedAt: null, addSelfAsSignerByDefault: true,
  },
  organization: {
    id: "workspace", name: "North House", initials: "NH", logoKind: "monogram", timezone: "Europe/Warsaw",
    logoUrl: "https://img.clerk.com/sample-logo?width=128&height=128",
    companyAddress: "1 Paper & Ink Street",
    companyNumber: "<123>",
  },
};

const agreement = {
  id: "draft", title: "Sample agreement", isSample: true, subject: "", message: "",
  signers: [{
    id: "signer", name: profile.member.name, email: profile.member.email, initials: "AK",
    colorSlot: 1, isOrgMember: true, memberId: profile.member.id, status: "waiting",
  }],
  document: { pageCount: 1 },
} satisfies Pick<Agreement, "id" | "title" | "isSample" | "signers" | "subject" | "message"> & { document: { pageCount: number } };

it("emails the verified self signer of a practice agreement through the normal invitation", () => {
  const [delivery] = signingDeliveries(agreement, profile, "https://example.test", "2026-12-05T13:00:00Z");
  expect(delivery.message).toMatchObject({
    recipient_email: profile.member.email,
    signing_url: "https://example.test/agreements/draft/sign",
  });
  const [ordinary] = signingDeliveries({ ...agreement, isSample: false }, profile, "https://example.test", "2026-12-05T13:00:00Z");
  expect(ordinary.message).toBeNull();
});

it("renders the Clerk logo and escaped company details in the signing email header", () => {
  const [delivery] = signingDeliveries(agreement, profile, "https://example.test", "2026-12-05T13:00:00Z", undefined, {
    onlySignerId: "signer",
  });
  expect(delivery.message?.html).toContain('src="https://img.clerk.com/sample-logo?width=128&amp;height=128"');
  expect(delivery.message?.html).toContain("1 Paper &amp; Ink Street");
  expect(delivery.message?.html).toContain("&lt;123&gt;");
  expect(delivery.message?.text).toContain("1 Paper & Ink Street");
});

it.each([
  ["daily", "2026-12-05T23:00:00Z", "6 Dec 2026"],
  ["monthly", "2026-12-31T23:00:00Z", "1 Jan 2027"],
])("shows the %s refusal and the local reset time while keeping the draft", (limit, reset_at, date) => {
  expect(() => checkDb({
    code: "PT429", message: limit + "_agreement_limit",
    details: JSON.stringify({ timezone: "Europe/Warsaw", reset_at }),
  })).toThrow("Your organization reached its " + limit + " sending limit. It resets " + date + ", 00:00 CET. This agreement stays in Drafts.");
});
