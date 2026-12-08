import { expect, it } from "vitest";
import { closureReason, copyableAgreementStatuses, fieldsThatFitReplacement, signingClosure, signingClosureCopy } from "@/lib/domain/agreement-closure";
import type { DraftFieldInput } from "@/lib/data/types";
import { renderAgreementClosureEmail } from "@/lib/email/templates";

it("requires a short non-blank closure reason and normalizes line endings", () => {
  for (const invalid of [null, 7, "", " \n\t ", "\u00a0", "x".repeat(501), "reason\0"]) {
    expect(closureReason(invalid)).toBeNull();
  }
  expect(closureReason(" \r\nWrong price.\r\nPlease revise. ")).toBe("Wrong price.\nPlease revise.");
  expect(closureReason("x".repeat(500))).toHaveLength(500);
});

it("selects a distinct closed notice for each terminal status and keeps the reason private", () => {
  expect(signingClosure("draft")).toBeNull();
  expect(signingClosure("waiting")).toBeNull();
  expect(signingClosure("declined", "Contract", "Sofia")).toEqual({
    status: "declined", title: "Contract", closedByName: "Sofia",
  });
  expect(signingClosureCopy(signingClosure("declined", "Contract", "Sofia")!).title).toBe("Sofia declined this agreement");
  expect(signingClosureCopy(signingClosure("voided")!).title).toBe("Agreement voided");
  expect(signingClosureCopy(signingClosure("expired")!).title).toBe("Agreement expired");
  expect(signingClosureCopy(signingClosure("completed")!).title).toBe("This agreement is complete.");
  expect(copyableAgreementStatuses).toEqual(["declined", "voided", "completed", "expired"]);
});

it("retains fields on fitting pages and drops missing pages and fields outside smaller pages", () => {
  const field = (id: string, page: number, x: number): DraftFieldInput => ({
    id, signerId: "sofia", label: "Initial here", type: "initials", required: true,
    rect: { page, x, y: 10, width: 30, height: 20 },
  });
  const retained = field("fits", 2, 70);
  expect(fieldsThatFitReplacement([field("missing", 3, 0), retained, field("too-wide", 2, 71)],
    [{ width: 150, height: 150 }, { width: 100, height: 100 }])).toEqual([retained]);
});

it("escapes a closure reason and omits the signing CTA from a void notice", () => {
  const base = {
    appBaseUrl: "https://example.test", agreementTitle: "Services", orgName: "Brightline",
    orgLogoKind: "monogram" as const, senderName: "Alex", senderEmail: "alex@example.test",
    actorName: "Sofia", reason: "<script>reason</script>", at: "2026-12-04T12:00:00Z",
    recipientEmail: "alex@example.test",
  };
  const declined = renderAgreementClosureEmail({ ...base, kind: "agreement-declined", agreementUrl: "/agreements/fixture" });
  expect(declined.html).toContain("&lt;script&gt;reason&lt;/script&gt;");
  expect(declined.text).toContain(base.reason);
  expect(declined.primaryCta?.href).toBe("https://example.test/agreements/fixture");
  const voided = renderAgreementClosureEmail({ ...base, kind: "agreement-voided" });
  expect(voided.primaryCta).toBeUndefined();
  expect(voided.attachments).toEqual([]);
});
