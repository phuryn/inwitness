import { readFileSync } from "node:fs";
import { render, screen, within } from "@testing-library/react";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import GuidePage from "@/app/guides/[slug]/page";
import GuidesPage from "@/app/guides/page";
import { t } from "@/i18n";
import { guidePath, guides, guidesIndex } from "@/lib/guides";

const mockedUploadLimits = vi.hoisted(() => ({ maxUploadMb: 23, maxPdfPages: 347 }));
const mockedReminderLimit = vi.hoisted(() => ({ manualReminderHours: 19 }));
const mockedMcpLimits = vi.hoisted(() => ({
  recentMin: 3,
  recentMax: 57,
  recentDefault: 17,
  templatePageSize: 13,
  templateMaxOffset: 1234567,
  templateIdLength: 131,
  nameLength: 251,
  emailLength: 247,
  valueLength: 257,
  messageLength: 5033,
  deadlineMin: 2,
  deadlineMax: 367,
  deadlineDefault: 31,
}));
vi.mock("@/lib/data/real/upload-body", () => ({ MAX_UPLOAD_BYTES: mockedUploadLimits.maxUploadMb * 1_000_000 }));
vi.mock("@/lib/domain/agreement-schedule", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/domain/agreement-schedule")>(),
  DAY_MS: mockedReminderLimit.manualReminderHours * 60 * 60 * 1000,
}));
vi.mock("@/lib/pdf/freeze", () => ({ MAX_PDF_PAGES: mockedUploadLimits.maxPdfPages }));
vi.mock("@/lib/mcp/tools", () => ({ mcpToolLimits: mockedMcpLimits }));
const mockedNumbers = { ...mockedUploadLimits, ...mockedReminderLimit, ...mockedMcpLimits };

function labelKeysIn(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const keys = new Set<string>();

  function collect(value: ts.Expression) {
    if (ts.isStringLiteral(value)) keys.add(value.text);
    if (ts.isConditionalExpression(value)) {
      collect(value.whenTrue);
      collect(value.whenFalse);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" && node.arguments[0]) {
      collect(node.arguments[0]);
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "labelKey") {
      collect(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return keys;
}

const numberLiteral = /\p{Decimal_Number}+|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/iu;
const renderedNumber = /\p{Decimal_Number}+(?:,\p{Decimal_Number}{3})*(?:\.\p{Decimal_Number}+)?/gu;

it("lists every registered guide with its unique URL, title and summary", () => {
  render(<GuidesPage />);
  const main = within(screen.getByRole("main"));
  const entries = main.getAllByRole("listitem");
  expect(entries).toHaveLength(guides.length);
  expect(entries.map((entry) => within(entry).getByRole("link").textContent)).toEqual([
    "How to send an agreement for signature",
    "How to add signers and set the signing order",
    "How to create and use a template",
    "How to track an agreement",
    "How to download and check the signed PDF",
    "How to connect ChatGPT or Claude",
  ]);
  expect(new Set(guides.map(({ slug }) => slug)).size).toBe(guides.length);
  for (const [index, guide] of guides.entries()) {
    expect(guide.slug).toMatch(/^[a-z]+(?:-[a-z]+)*$/u);
    const entry = within(entries[index]);
    expect(entry.getByRole("link", { name: t(guide.title) })).toHaveAttribute("href", guidePath(guide.slug));
    expect(entry.getByText(t(guide.summary))).toBeVisible();
  }
});

it.each(guides)("renders checked control labels and live numbers in $slug", async (guide) => {
  const bodyKeys = guide.steps.flatMap((step) => [step.title, ...step.paragraphs]);
  const copyKeys = [guidesIndex.title, guidesIndex.summary, guide.title, guide.summary, ...bodyKeys];
  for (const key of copyKeys) {
    expect(t(key), key).not.toMatch(numberLiteral);
    expect(t(key), key).not.toMatch(/\*\*|__|<\/?(?:b|strong)\b/iu);
  }

  const tokens = bodyKeys.flatMap((key) => [...t(key).matchAll(/\{(\w+)\}/gu)].map((match) => match[1]));
  expect(new Set(tokens)).toEqual(new Set([
    ...Object.keys(guide.controls), ...Object.keys(guide.numbers),
    ...Object.keys(guide.links ?? {}), ...Object.keys(guide.text ?? {}),
  ]));

  const checkedLabels: string[] = [];
  const expectedNumbers: string[] = [];
  for (const token of tokens) {
    const control = guide.controls[token];
    if (control) {
      expect(labelKeysIn(control.file), control.file).toContain(control.label);
      checkedLabels.push(t(control.label));
    } else if (Object.hasOwn(guide.numbers, token)) {
      expect(mockedNumbers, `Mock the enforcing module for ${token}`).toHaveProperty(token);
      expectedNumbers.push(mockedNumbers[token as keyof typeof mockedNumbers].toLocaleString("en-US"));
    }
  }

  render(await GuidePage({ params: Promise.resolve({ slug: guide.slug }), searchParams: Promise.resolve({}) }));
  const article = screen.getByRole("article", { name: t(guide.title) });
  for (const { href, label } of Object.values(guide.links ?? {})) {
    expect(within(article).getByRole("link", { name: t(label) })).toHaveAttribute("href", href);
  }
  for (const value of Object.values(guide.text ?? {})) expect(article).toHaveTextContent(value);
  expect([...article.querySelectorAll("strong")].map((element) => element.textContent)).toEqual(checkedLabels);
  const text = article.textContent ?? "";
  expect(text).not.toMatch(/[{}]/u);
  expect(text.match(renderedNumber) ?? []).toEqual(expectedNumbers);
});
