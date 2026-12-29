import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import sharp from "sharp";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import GuidePage from "@/app/guides/[slug]/page";
import GuidesPage from "@/app/guides/page";
import HowSigningWorksPage, { metadata as signingMetadata } from "@/app/how-signing-works/page";
import { t } from "@/i18n";
import { guidePath, guides, guidesIndex } from "@/lib/guides";
import { guidePictureFile } from "@/lib/guide-paths";

const mockedUploadLimits = vi.hoisted(() => ({ maxUploadMb: 23, maxPdfPages: 347 }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({}) }));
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
  previewMinutes: 23,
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

it("names the public signing page and links the registered PDF guide from the fingerprint instructions", () => {
  const { container } = render(<HowSigningWorksPage />);
  const heading = screen.getByRole("heading", { level: 1, name: "How signing works" });
  expect(heading.nextElementSibling).toHaveTextContent("What Inwitness records when someone signs, and how anyone can check a signed PDF later.");
  expect(signingMetadata.title).toBe("How signing works · Inwitness");
  const schema = JSON.parse(container.querySelector('script[type="application/ld+json"]')!.textContent!);
  expect(schema["@graph"]).toContainEqual(expect.objectContaining({ "@type": "WebPage", name: "How signing works" }));
  const guide = guides.find(({ title }) => title === "guides.download.title");
  expect(guide).toBeDefined();
  const href = guidePath(guide!.slug);
  expect(href).toBe("/guides/download-and-check-the-signed-pdf");
  const link = screen.getByRole("link", { name: "Download and check a signed PDF, step by step" });
  expect(link).toHaveAttribute("href", href);
  const check = screen.getByRole("heading", { name: "Check a file’s fingerprint" });
  expect(check.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("lists every registered guide with its unique URL, title and summary", () => {
  render(<GuidesPage />);
  const main = within(screen.getByRole("main"));
  const entries = main.getAllByRole("listitem");
  expect(entries).toHaveLength(guides.length);
  expect(entries.map((entry) => within(within(entry).getByRole("heading")).getByRole("link").textContent)).toEqual([
    "How to send an agreement for signature",
    "How to add signers and set the signing order",
    "How to create and use a template",
    "How to track an agreement",
    "How to download and check the signed PDF",
    "How to connect ChatGPT or Claude",
  ]);
  expect(new Set(guides.map(({ slug }) => slug)).size).toBe(guides.length);
  const customThumbnails: Partial<Record<string, string>> = {
    "create-and-use-a-template": "template-roles-thumbnail",
    "connect-chatgpt-or-claude": "connect-progress-thumbnail",
  };
  for (const [index, guide] of guides.entries()) {
    expect(guide.slug).toMatch(/^[a-z]+(?:-[a-z]+)*$/u);
    const entry = within(entries[index]);
    expect(entry.getAllByRole("link")).toHaveLength(1);
    expect(entry.getByRole("link", { name: t(guide.title) })).toHaveAttribute("href", guidePath(guide.slug));
    expect(entry.getByText(t(guide.summary))).toBeVisible();
    const picture = entries[index].querySelector("picture")!;
    const expectedThumbnail = customThumbnails[guide.slug] ?? guide.pictures[0].id;
    expect(picture.querySelector("img")).toHaveAttribute("src", guidePictureFile(expectedThumbnail, "light", 1));
    expect(picture.querySelector("img")).toHaveAttribute("alt", "");
  }
});

it("registers distinct desktop and phone crops on real steps with four correctly sized WebPs per crop", async () => {
  const pictures = guides.flatMap((guide) => {
    expect(guide.pictures.length).toBeGreaterThanOrEqual(2);
    expect(guide.pictures.length).toBeLessThanOrEqual(4);
    for (const picture of guide.pictures) {
      expect(guide.steps.some(({ title }) => title === picture.step), picture.id).toBe(true);
      expect(t(picture.alt).trim(), picture.id).not.toBe("");
      expect(t(picture.alt), picture.id).not.toBe(picture.alt);
      expect(picture.mobile, picture.id).toMatchObject({ id: `${picture.id}-mobile`, width: 320 });
    }
    return [
      ...guide.pictures.flatMap((picture) => [picture, picture.mobile]),
      ...(guide.thumbnail ? [guide.thumbnail] : []),
    ];
  });
  expect(new Set(pictures.map(({ id }) => id)).size).toBe(pictures.length);
  for (const picture of pictures) {
    for (const theme of ["light", "dark"] as const) {
      for (const scale of [1, 2] as const) {
        const path = `public${guidePictureFile(picture.id, theme, scale)}`;
        expect(await sharp(readFileSync(path)).metadata(), path).toMatchObject({
          format: "webp", width: picture.width * scale, height: picture.height * scale,
        });
      }
    }
  }
});

it.each(guides)("renders each illustration once at its step in $slug", async (guide) => {
  render(await GuidePage({ params: Promise.resolve({ slug: guide.slug }), searchParams: Promise.resolve({}) }));
  const article = within(screen.getByRole("article", { name: t(guide.title) }));
  expect(article.getAllByRole("img")).toHaveLength(guide.pictures.length);
  const steps = article.getAllByRole("heading", { level: 2 }).slice(1);
  expect(steps.map((heading) => heading.querySelector(".hb-guide-step-number")?.textContent))
    .toEqual(guide.steps.map((_, index) => String(index + 1)));
  for (const [index, { alt, id, step, width, height, mobile }] of guide.pictures.entries()) {
    const image = article.getByRole("img", { name: t(alt) });
    const heading = article.getByRole("heading", { name: t(step) });
    expect(heading.closest("section")).toContainElement(image);
    expect(image).toHaveAttribute("width", String(width));
    expect(image).toHaveAttribute("height", String(height));
    expect(image).toHaveAttribute("loading", index === 0 ? "eager" : "lazy");
    expect(image.closest("a")).toHaveAttribute("href", guidePictureFile(id, "light", 2));
    expect(image.closest("a")).toHaveAttribute("target", "_blank");
    const sources = [...image.closest("picture")!.querySelectorAll("source")];
    expect(sources.map((source) => source.getAttribute("srcset"))).toEqual(
      [mobile.id, id].flatMap((stem) => (["dark", "light"] as const).map((theme) =>
        `${guidePictureFile(stem, theme, 1)} 1x, ${guidePictureFile(stem, theme, 2)} 2x`)),
    );
    expect(sources[0]).toHaveAttribute("media", `${mobile.media} and (prefers-color-scheme: dark)`);
    expect(sources[1]).toHaveAttribute("media", mobile.media);
    expect(sources[2]).toHaveAttribute("media", "(prefers-color-scheme: dark)");
    for (const source of sources.slice(0, 2)) {
      expect(source).toHaveAttribute("width", String(mobile.width));
      expect(source).toHaveAttribute("height", String(mobile.height));
    }
  }
});

it("keeps the full-size picture link in sync with the current crop and theme", async () => {
  const picture = guides[0].pictures[0];
  const preference = new EventTarget();
  let narrow = true;
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query === picture.mobile.media && narrow; },
    addEventListener: preference.addEventListener.bind(preference),
    removeEventListener: preference.removeEventListener.bind(preference),
  }));
  const root = document.documentElement;
  root.setAttribute("data-theme", "light");
  try {
    render(await GuidePage({ params: Promise.resolve({ slug: guides[0].slug }), searchParams: Promise.resolve({}) }));
    const source = screen.getByRole("main").querySelector("picture source");
    const link = source?.closest("a");
    expect(source).toHaveAttribute("media", "not all");
    expect(link).toHaveAttribute("href", guidePictureFile(picture.mobile.id, "light", 2));
    fireEvent.click(screen.getByRole("banner").querySelector("button.hb-site-theme")!);
    await waitFor(() => expect(source).toHaveAttribute("media", picture.mobile.media));
    expect(link).toHaveAttribute("href", guidePictureFile(picture.mobile.id, "dark", 2));
    act(() => {
      narrow = false;
      preference.dispatchEvent(new Event("change"));
    });
    expect(link).toHaveAttribute("href", guidePictureFile(picture.id, "dark", 2));
  } finally {
    root.removeAttribute("data-theme");
    document.cookie = "inwitness-theme=; path=/; max-age=0";
    vi.unstubAllGlobals();
  }
});

it("explains how to upload a PDF again after a large image refusal", async () => {
  render(await GuidePage({ params: Promise.resolve({ slug: "send-an-agreement-for-signature" }), searchParams: Promise.resolve({}) }));
  expect(screen.getByText("If an image in the PDF is too large, scan or save it at a lower resolution, then upload the new file.")).toBeVisible();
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
  const copy = article.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".hb-guide-step-number").forEach((number) => number.remove());
  const text = copy.textContent ?? "";
  expect(text).not.toMatch(/[{}]/u);
  expect(text.match(renderedNumber) ?? []).toEqual(expectedNumbers);
});
