// @vitest-environment node
import { expect, it, vi } from "vitest";
import { postmark } from "@/lib/email/postmark";
import { signingFromDisplay } from "@/lib/email/sender";
import { renderSigningReminderEmail, renderSigningRequestEmail } from "@/lib/email/templates";

it.each([
  ["empty", ""],
  ["whitespace", "   "],
  ["too long", "李".repeat(49)],
  ["address", "studio@fernhill.example"],
  ["fullwidth at", "Studio＠Fernhill"],
  ["URL", "HTTPS://example"],
  ["domain", "owner.example"],
  ["Unicode domain", "例子。测试"],
  ["control before trimming", "\tOla Nowak"],
  ["control after trimming", "Ola Nowak\n"],
  ["header injection", "Ola\r\nBcc: extra@example.test"],
  ["line separator", "Ola\u2028Nowak"],
  ["bidi formatting", "Ola\u202eNowak"],
  ["straight quote", 'Ola "Oli" Nowak'],
  ["curly quote", "Ola “Oli” Nowak"],
  ["reserved brand", "Studio (INWITNESS)"],
])("falls back to Inwitness for %s", (_rule, name) => {
  expect(signingFromDisplay(name)).toBe("Inwitness");
});

it.each([
  ["  Łucja Núñez  ", "Łucja Núñez"],
  ["Jose\u0301 Müller", "José Müller"],
  ["Ola O’Neill", "Ola O’Neill"],
  ["Sean O'Brien", "Sean O'Brien"],
  ["𠮷".repeat(48), "𠮷".repeat(48)],
])("keeps Unicode letters in %s", (source, name) => {
  expect(signingFromDisplay(source)).toBe(`${name} via Inwitness`);
});

const base = {
  appBaseUrl: "https://app.example.test", agreementTitle: "Website redesign", orgName: "Fernhill Studio",
  orgLogoKind: "monogram" as const, senderName: "Łucja Núñez", senderFirstName: "Łucja",
  senderEmail: "sender@example.test", signerName: "Ana Costa", signerEmail: "ana@example.test",
  pageCount: 2, signingUrl: "https://app.example.test/sign/fixture", sentAtIso: "2026-12-25T08:53:00Z",
};

it.each([
  [renderSigningRequestEmail({ ...base, subject: "Please review this agreement" }), "Please review this agreement"],
  [renderSigningRequestEmail({ ...base, order: { position: 2, total: 3, predecessor: "Jonas" } }), "Your turn to sign: Website redesign"],
  [renderSigningReminderEmail({ ...base, at: base.sentAtIso, recipientEmail: base.signerEmail,
    expiresAt: "2027-01-24T08:53:00Z", pages: 2, memberSigner: false, lastInOrder: false, signers: [] }),
  "Reminder to sign: Website redesign"],
])("uses the same From display in preview and Postmark, with subject %s preserved", async (mail, subject) => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ MessageID: "test-id" }));
  const transport = postmark({ token: "fixture", from: "Configured <verified@example.test>", appBaseUrl: base.appBaseUrl }, request);
  expect(mail.fromDisplay).toBe("Łucja Núñez via Inwitness");
  expect(mail.subject).toBe(subject);
  await transport.send("receipt", base.signerEmail, {
    subject: mail.subject, text: mail.text, html: mail.html, reply_to: mail.replyTo, signing_from_name: base.senderName,
  });
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
    From: '"Łucja Núñez via Inwitness" <verified@example.test>', Subject: subject, ReplyTo: base.senderEmail,
    TrackLinks: "None", TrackOpens: false,
  });
});

it("quotes one display name and escapes backslashes before the verified address", async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ MessageID: "test-id" }));
  const transport = postmark({ token: "fixture", from: "verified@example.test", appBaseUrl: base.appBaseUrl }, request);
  const mail = { subject: "Fixture", text: "Fixture", html: "<p>Fixture</p>" };
  await transport.send("comma", base.signerEmail, { ...mail, signing_from_name: "Nowak, Ola\\Lee" });
  await transport.send("attack", base.signerEmail, { ...mail, signing_from_name: 'Ola" <extra@example.test>' });
  expect(request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).From)).toEqual([
    '"Nowak, Ola\\\\Lee via Inwitness" <verified@example.test>', '"Inwitness" <verified@example.test>',
  ]);
});
