import { describe, expect, it } from "vitest";
import { reportAgreementId, reportEmailLink, withReportEmailLink } from "@/lib/email/abuse-links";
import { renderSigningRequestEmail, renderUsageNoticeEmail, withPrivacyEmailLink } from "@/lib/email/templates";
import { checkDb } from "@/lib/data/real/request";

const id = "13d89c22-1a35-43ea-89b3-f3490c47acc9";
const secret = "local-test-report-secret";

describe("signing email report links", () => {
  it("validates a separate report credential and rejects tampering or a signing token", () => {
    const url = new URL(reportEmailLink("https://example.test", id, secret));
    const token = url.pathname.split("/").at(-1)!;
    expect(url.pathname.startsWith("/report/")).toBe(true);
    expect(reportAgreementId(token, secret)).toBe(id);
    expect(reportAgreementId(token, "other-secret")).toBeNull();
    expect(reportAgreementId(token.replace("13d89c22", "23d89c22"), secret)).toBeNull();
    expect(reportAgreementId("a".repeat(32), secret)).toBeNull();
  });

  it("adds the bearer URL to both formats once and preserves the signing link", () => {
    const url = reportEmailLink("https://example.test", id, secret);
    const original = {
      html: '<body><a href="/sign/opaque">Sign</a><a href="mailto:sender@example.test">Sender</a><a href="mailto:security@inwitness.app">Report this email</a></body>',
      text: "Sign: https://example.test/sign/opaque",
    };
    const withPrivacy = withPrivacyEmailLink(original, "https://example.test");
    const mail = withReportEmailLink(withPrivacy, url);
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.html).toContain('href="/sign/opaque"');
    expect(mail.html).not.toContain("mailto:security@inwitness.app");
    expect(mail.html).toContain("mailto:sender@example.test");
    expect(mail.html).toContain('href="https://example.test/privacy"');
    expect(mail.text).toContain(`Report this email: ${url}`);
    expect(mail.text).toContain("Privacy: https://example.test/privacy");
    expect(withReportEmailLink(mail, url)).toBe(mail);
    expect(withPrivacyEmailLink(mail, "https://example.test")).toBe(mail);
  });

  it("replaces a self-hosted or custom mailto footer link with the report URL", () => {
    const url = reportEmailLink("https://sign.acme.org", id, secret);
    const rendered = renderSigningRequestEmail({
      appBaseUrl: "https://sign.acme.org",
      agreementTitle: "NDA",
      pageCount: 1,
      orgName: "Acme",
      orgLogoKind: "monogram",
      senderName: "Alex",
      senderFirstName: "Alex",
      senderEmail: "alex@acme.org",
      signerName: "Sam",
      signerEmail: "sam@example.test",
      signingUrl: "/sign/opaque",
      sentAtIso: "2026-12-03T10:00:00Z",
    });
    expect(rendered.abuseReportEmail).toBe("abuse@sign.acme.org");
    expect(rendered.html).toContain('href="mailto:abuse@sign.acme.org"');

    const withOverride = renderUsageNoticeEmail({
      appBaseUrl: "https://sign.acme.org",
      abuseReportEmail: "security@acme.org",
      organization: "Acme",
      recipient: "admin@acme.org",
      at: "2026-12-03T10:00:00Z",
      count: 400,
      limit: 500,
      resetAt: "2027-01-01T00:00:00Z",
      timezone: "UTC",
    });
    expect(withOverride.abuseReportEmail).toBe("security@acme.org");
    expect(withOverride.html).toContain('href="mailto:security@acme.org"');

    const linked = withReportEmailLink(rendered, url);
    expect(linked.html).toContain(`href="${url}"`);
    expect(linked.html).not.toContain("mailto:abuse@sign.acme.org");
  });

  it("shows a pause with the contact address and no misleading reset date", () => {
    expect(() => checkDb({ code: "PT429", message: "workspace_sending_paused" }))
      .toThrow("Sending is paused for your organization. Contact contact@inwitness.app.");
  });
});
