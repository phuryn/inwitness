import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  en,
  formatDate,
  formatDateTime,
  formatShortDate,
  t,
  type TranslationKey,
} from "@/i18n";

const SRC_DIR = path.resolve(__dirname, "..", "src");

function walkSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSourceFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      files.push(full);
    }
  }
  return files;
}

describe("English translation file and date formatting", () => {
  it("contains every translation key referenced in src/", () => {
    const keySet = new Set<string>(Object.keys(en));
    const callPattern = /\bt\(\s*["']([^"']+)["']/g;
    const files = walkSourceFiles(SRC_DIR);
    let checkedCalls = 0;

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      let match: RegExpExecArray | null = callPattern.exec(content);
      while (match !== null) {
        checkedCalls += 1;
        const key = match[1];
        expect(
          keySet.has(key),
          `Missing translation key "${key}" used in ${path.relative(SRC_DIR, file)}`
        ).toBe(true);
        expect(en[key as TranslationKey].trim().length).toBeGreaterThan(0);
        match = callPattern.exec(content);
      }
    }

    expect(checkedCalls).toBeGreaterThan(20);
  });

  it("interpolates translation parameters cleanly", () => {
    expect(t("homeFirst.heading", { firstName: "Julia" })).toBe(
      "Welcome, Julia"
    );
    expect(t("agreements.row.signedCount", { signed: 1, total: 2 })).toBe(
      "1 of 2 signed"
    );
  });

  it("formats dates as '2 Dec 2026'", () => {
    expect(formatDate("2026-12-02T14:12:00Z")).toBe("2 Dec 2026");
    expect(formatShortDate("2026-12-02T14:12:00Z")).toBe("2 Dec");
    expect(formatDateTime("2026-12-02T14:12:00Z")).toBe("2 Dec 2026, 14:12 UTC");
  });

  it("keeps internal phase names and vendor names out of customer-facing copy", () => {
    const internalPhases = /\bPhase\s*1[ab]?\b/i;
    const vendors = /\b(Clerk|Gotenberg|Supabase)\b/i;
    const landingVendors = /\b(Postmark|Railway|DigiCert|Cloudflare)\b/i;
    for (const [key, value] of Object.entries(en)) {
      if (key.startsWith("emails.")) continue;
      expect(value, `Internal phase leaked in en["${key}"]`).not.toMatch(internalPhases);
      if (!/^(?:privacy|processors|dpa)\./u.test(key)) {
        expect(value, `Vendor name leaked in en["${key}"]`).not.toMatch(vendors);
      }
      if (key.startsWith("landing.")) {
        expect(value, `Vendor name leaked in en["${key}"]`).not.toMatch(landingVendors);
      }
    }
  });
});
