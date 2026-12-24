import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { providers } from "@/lib/legal/providers";
import { en, t } from "@/i18n";

const read = (file: string) => readFileSync(file, "utf8");

describe("public processing disclosures", () => {
  it("names the providers reached by the app, its CSP and production ingress", () => {
    const source = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/u.test(file)).map((file) => read("src/" + file)).join("\n");
    // The vocabulary identifier, user-initiated links and verified client ID comparison do not make outbound requests.
    const requestSource = source.replaceAll('"@context": "https://schema.org"', "")
      .replace(/\bhref: "(?:https:\/\/status\.staygreen\.io\/inwitness|https:\/\/github\.com\/phuryn\/inwitness|https:\/\/help\.openai\.com\/en\/articles\/12584461-connecting-custom-mcp-servers-in-chatgpt|https:\/\/support\.claude\.com\/en\/articles\/11175166-get-started-with-custom-connectors-using-remote-mcp)"/gu, "")
      .replace(/<a\s+href="https:\/\/github\.com\/phuryn\/inwitness\/(?:issues|blob\/main\/SECURITY\.md)"\s+target="_blank"\s+rel="noopener noreferrer"/gu, "<a")
      // Chromium records this generated anchor as a field rectangle in the printed PDF.
      .replace('export const FIELD_ANCHOR_PREFIX = "https://field.invalid/";', "")
      .replace('if (clientId === "https://chatgpt.com/oauth/client.json") return "ChatGPT";', "")
      .replace('export const claudeDirectoryListingUrl = "https://claude.ai/directory/connectors/inwitness";', "")
      .replace('const g2ListingUrl = "https://www.g2.com/products/inwitness/reviews";', "");
    const externalHosts = [...new Set([...requestSource.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/giu)].map((match) => match[1]))]
      .filter((host) => host !== "inwitness.app").sort();
    const hostProviders = {
      "api.postmarkapp.com": "postmark",
      "freetsa.org": "freetsa",
      "img.clerk.com": "clerk",
      "timestamp.digicert.com": "digicert",
    } as const;
    expect(externalHosts).toEqual(Object.keys(hostProviders).sort());
    expect(read("src/proxy.ts")).toContain("getSupabaseOrigin()");
    expect(read("src/lib/supabase/server.ts")).toContain('from "@supabase/supabase-js"');
    expect(read("src/lib/data/real/documents.ts")).toContain("GOTENBERG_URL");
    expect(read("src/lib/data/real/chromium.ts")).toContain("GOTENBERG_URL");
    expect(read("src/lib/data/real/gotenberg.ts")).toContain("fetch(");
    expect(read(".railway/railway.ts")).toContain("cloudflared");
    expect(read("docs/integrations.md")).toContain("Email with password, Google");
    expect(providers.map(({ id }) => id).sort()).toEqual(
      [...new Set([...Object.values(hostProviders), "supabase", "railway", "cloudflare", "google", "google-workspace"])].sort()
    );
    for (const provider of providers) expect(t(provider.detail).length).toBeGreaterThan(35);
  });

  it("pins the production backup period and the provider source", () => {
    expect(t("privacy.backups")).toMatch(/Supabase Pro daily backups for up to 7 days/u);
    expect(read("docs/integrations.md")).toContain("https://supabase.com/docs/guides/platform/backups");
  });

  it("requires authorization, advance notice, equivalent obligations and responsibility for sub-processors", () => {
    expect(t("dpa.subprocessors")).toMatch(/general written authorization.*email workspace admins at least 30 days before a new or replacement sub-processor we appoint starts processing.*providers adds or replaces its own sub-processor, we pass on its notice as soon as we receive it.*object on data protection grounds during the notice period.*export your completed agreements and close your organization/u);
    expect(t("dpa.subprocessorObligations")).toMatch(/same applicable data protection obligations.*fully liable/u);
    expect(t("legal.contact")).toBe("contact@inwitness.app");
    expect(t("dpa.contact")).toContain(t("legal.contact"));
  });

  it("publishes the default recipient and completed-copy allowances", () => {
    for (const text of [t("terms.recipientAllowance"), t("landing.faq.free.withLimits", { daily: 50, monthly: 500 })]) {
      expect(text).toMatch(/250 distinct external .*per UTC day.*20 copies of completed agreements per UTC day/u);
    }
  });

  it("discloses the confirmed account eligibility and policy change notice", () => {
    for (const key of ["terms.accounts", "privacy.children"] as const) {
      expect(t(key)).toMatch(/18 or over.*organization.*Outside signers and copy recipients do not need an account/u);
    }
    for (const key of ["terms.changes", "privacy.changes"] as const) {
      expect(t(key)).toMatch(/email workspace admins at least 30 days before a material change.*takes effect/u);
      expect(t(key)).toContain("Small edits that do not reduce anyone’s rights take effect when published.");
    }
  });

  it("discloses the confirmed production region, DNS scope and Railway safeguards", () => {
    for (const key of ["privacy.locations", "processors.supabase", "processors.supabaseTransfer"] as const) {
      expect(t(key)).toContain("AWS eu-west-1 (Ireland)");
    }
    expect(t("privacy.cloudflareCookies")).toContain("does not proxy page requests or set cookies for inwitness.app");
    expect(t("processors.cloudflare")).toContain("does not receive inwitness.app page requests");
    expect(t("processors.railwayTransfer")).toMatch(/signed Railway’s data processing addendum.*Standard Contractual Clauses apply/u);
  });

  it("discloses the bases for account, security, evidence and legally required processing", () => {
    expect(t("privacy.contractBasis")).toMatch(/perform our contract with you \(GDPR Article 6\(1\)\(b\)\)/u);
    expect(t("privacy.securityBasis")).toMatch(/Article 6\(1\)\(f\).*investigate abuse/u);
    expect(t("privacy.evidenceBasis")).toMatch(/on its instructions under the data processing agreement.*legitimate interest/u);
    expect(t("privacy.legalBasis")).toMatch(/Article 6\(1\)\(c\).*GDPR rights request/u);
  });

  it("discloses Turnstile as part of Clerk sign-up", () => {
    expect(t("privacy.clerkCookies")).toMatch(/When you sign up, Clerk may run a Cloudflare Turnstile check.*IP address and browser signals.*people from bots/u);
    expect(t("privacy.clerkCookies")).toMatch(/fraud-protection script.*device and browser signals/u);
    expect(t("privacy.clerkCookies")).toMatch(/two-step verification.*backup codes/u);
    expect(t("privacy.clerkCookies")).toMatch(/__clerk_handshake.*__clerk_redirect_count.*two seconds/u);
    expect(t("privacy.cloudflareCookies")).toContain("Cloudflare provides DNS only for inwitness.app");
  });

  it("discloses optional Google sign-in and Google Workspace inbox processing", () => {
    expect(t("processors.google")).toMatch(/independent controller.*If Google sign-in is available and you choose it.*to Clerk/u);
    const inboxes = providers.find(({ id }) => id === "google-workspace");
    expect(inboxes).toMatchObject({ name: "Google Workspace", role: "processor" });
    const detail = t("processors.googleWorkspace");
    expect(inboxes?.detail).toBe("processors.googleWorkspace");
    for (const phrase of [
      "contact@inwitness.app", "security@inwitness.app", "receives and stores", "your email address",
      "what you write", "our processor", "Cloud Data Processing Addendum", "EU–US Data Privacy Framework",
      "Standard Contractual Clauses (SCCs)", "kept as long as needed to handle the request, then deleted",
    ]) {
      expect(detail).toContain(phrase);
    }
  });

  it("keeps broken characters out of legal page strings", () => {
    const broken = Object.entries(en)
      .filter(([key, value]) => /^(?:(?:legal|privacy|terms|dpa|processors|public\.footer)\.|app\.name$)/u.test(key) &&
        /\p{L}[?\uFFFD]\p{L}/u.test(value))
      .map(([key]) => key);
    expect(broken).toEqual([]);
  });

  it("discloses required account names and blocked sign-up addresses", () => {
    expect(t("privacy.requiredAccount")).toContain("first and last name to create an account");
    expect(t("privacy.clerkCookies")).toMatch(/disposable email domains.*subaddress \(name\+tag@\).*already registered address/u);
  });

  it("describes both timestamp authorities consistently in the provider and transfer disclosures", () => {
    const transfers = t("privacy.timestampTransfers");
    const timestampAuthorities = providers.filter(({ role }) => role === "timestamp");
    expect(timestampAuthorities.map(({ name }) => name)).toEqual(["DigiCert", "FreeTSA"]);
    for (const provider of timestampAuthorities) {
      expect(transfers).toContain(provider.name);
      expect(provider).not.toHaveProperty("transfer");
      for (const phrase of ["SHA-256 digest of the seal signature", "a random nonce", "our server's network address", "no user personal data"]) {
        expect(t(provider.detail)).toContain(phrase);
        expect(transfers).toContain(phrase);
      }
    }
  });

});

it("tells Google's reviewers how Google sign-in data is used", () => {
  const text = t("privacy.google");
  for (const phrase of ["name, email address and profile picture", "anyone a completed copy is sent to", "shared templates",
    "advertising", "Clerk", "Limited Use"]) {
    expect(text).toContain(phrase);
  }
});
