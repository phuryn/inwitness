// @vitest-environment node
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { applyValues, parse, toPrintHtml } from "@/lib/agreement-markdown";
import { withPdfJsDocument } from "@/lib/agreement-markdown/pdfjs";
import { renderPreviews } from "@/lib/agreement-markdown/previews";
import { renderAgreement } from "@/lib/agreement-markdown/render";
import { checkRenderedPdf } from "@/lib/agreement-markdown/rendered-pdf";
import { renderChromium } from "@/lib/data/real/chromium";
import { freezePdfDocument } from "@/lib/pdf/freeze";

vi.mock("@/lib/env", () => ({
  getServerEnv: () => ({ GOTENBERG_URL: process.env.AGREEMENT_RENDER_GOTENBERG_URL }),
}));

const nda = readFileSync(new URL("./fixtures/agreement-markdown/nda.md", import.meta.url), "utf8");
const guide = readFileSync(new URL("../docs/agreement-markdown.md", import.meta.url), "utf8");
const header = "---\ntitle: Render test\nroles:\n  - { id: signer, label: Signer }\n---\n\n";
const field = "[[signature role=signer id=sign]]";

function resolveAgreement(source: string, values?: Record<string, unknown>) {
  const parsed = parse(source);
  if (!parsed.model) throw new Error(JSON.stringify(parsed.issues));
  const resolved = applyValues(parsed.model, values);
  if (!resolved.model) throw new Error(JSON.stringify(resolved.issues));
  return resolved.model;
}

describe.runIf(Boolean(process.env.AGREEMENT_RENDER_GOTENBERG_URL))("private Gotenberg agreement conversion", () => {
  it("renders the agreement from the Markdown guide", async () => {
    const example = /```markdown\r?\n([\s\S]+?)\r?\n```/.exec(guide)?.[1];
    if (!example) throw new Error("Expected a Markdown agreement in the guide");
    const result = await renderAgreement(resolveAgreement(example, {
      effective_date: "2 Dec 2026", special_terms: "Email notices are allowed.",
    }));
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.issues).toEqual([]);
    expect(result.pages).toHaveLength(2);
    expect(result.fields).toHaveLength(6);
  });

  it.each([
    { paper: "a4", width: 594.95996, height: 841.91998, pngHeight: 1155 },
    { paper: "letter", width: 612, height: 792, pngHeight: 1056 },
  ])("renders the NDA on $paper with exact field dimensions and Polish text", async ({ paper, width, height, pngHeight }) => {
    const polish = "Zażółć gęślą jaźń. Pchnąć w tę łódź jeża.";
    const model = resolveAgreement(nda.replace("paper: letter", `paper: ${paper}`), {
      effective_date: "13 Dec 2026", special_terms: polish,
    });
    const start = performance.now();
    const result = await renderAgreement(model);
    const renderMs = performance.now() - start;
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.issues).toEqual([]);
    expect(result.pages).toHaveLength(2);
    for (const page of result.pages) {
      expect(page.width).toBeCloseTo(width, 3);
      expect(page.height).toBeCloseTo(height, 3);
    }
    expect(result.fields).toHaveLength(6);
    for (const { rect, cssWidth, cssHeight } of result.fields) {
      expect(rect.page).toBe(2);
      expect(Math.abs(rect.width - cssWidth * 0.75)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(rect.height - cssHeight * 0.75)).toBeLessThanOrEqual(0.5);
    }
    const pdf = await PDFDocument.load(result.pdf);
    expect(pdf.getPages().every(({ node }) => !node.has(PDFName.of("Annots")))).toBe(true);
    const text = await withPdfJsDocument(result.pdf, async (doc) => {
      const { items } = await (await doc.getPage(1)).getTextContent();
      return items.map((item) => "str" in item ? item.str : "").join("").replace(/\s/g, "");
    });
    expect(text).toContain(polish.replace(/\s/g, ""));
    expect((await freezePdfDocument(result.pdf)).pageCount).toBe(2);

    const previewStart = performance.now();
    const images = await renderPreviews(result.pdf);
    console.info(`${paper} NDA render ${renderMs.toFixed(1)} ms, two previews ${(performance.now() - previewStart).toFixed(1)} ms`);
    expect(images.map(({ width, height }) => [width, height])).toEqual([[816, pngHeight], [816, pngHeight]]);
  });

  it("reports a field squeezed by a narrow table column", async () => {
    const columns = (cells: string[]) => `| ${cells.join(" | ")} |`;
    const body = [
      columns(["Signer", "B", "C", "D", "E"]),
      columns(Array<string>(5).fill("---")),
      columns([field, "B", "C", "D", "E"]),
    ].join("\n");
    const result = await renderAgreement(resolveAgreement(header + body));
    expect(result).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "FIELD_CLIPPED" })]) });
  });

  it("distinguishes an orphaned signature from a signature preceded by agreement text", async () => {
    const firstPage = header + "Agreement terms.\n\n[[page-break]]\n\n";
    const orphaned = await renderAgreement(resolveAgreement(firstPage + field));
    expect(orphaned).toMatchObject({
      ok: true, issues: [{ code: "SIGNATURE_ALONE_ON_LAST_PAGE", severity: "warning" }],
    });
    const withText = await renderAgreement(resolveAgreement(firstPage + "Acceptance of the agreement.\n\n" + field));
    expect(withText).toMatchObject({ ok: true, issues: [] });
  });

  it("rejects a real Chromium field link fragmented across a paginated table row", async () => {
    const print = toPrintHtml(resolveAgreement(header + `| Signer |\n| --- |\n| ${field} |`));
    // Let this control fragment so it exercises duplicate annotations across pages.
    const html = print.html.replace("</a>", "<span></span><span></span><span></span></a>");
    const css = print.css + `
      tr, .field-unit { break-inside: auto; }
      .field-unit, .field { display: block; }
      .field { height: auto; }
      .field span { display: block; height: 420px; }
    `;
    const raw = await renderChromium({ ...print, html, css });
    const pdf = await PDFDocument.load(raw);
    expect(pdf.getPages().filter(({ node }) => Boolean(node.Annots()?.size())).length).toBeGreaterThan(1);
    const result = await checkRenderedPdf(raw, print.expectedFields);
    expect(result).toMatchObject({ ok: false, issues: [{ code: "FIELD_SPLIT_ACROSS_PAGE" }] });
  });

  it("renders and checks a 30-page agreement in under five seconds", async () => {
    const sections = Array.from({ length: 30 }, (_, i) =>
      `## Section ${i + 1}\n\n${"The parties agree to preserve the details of the project and document any changes. ".repeat(20)}`,
    );
    const model = resolveAgreement(header + sections.join("\n\n[[page-break]]\n\n") + `\n\n${field}`);
    const start = performance.now();
    const result = await renderAgreement(model);
    const ms = performance.now() - start;
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.pages).toHaveLength(30);
    expect(result.fields[0].rect.page).toBe(30);
    expect(ms).toBeLessThan(5_000);
    const previewStart = performance.now();
    expect(await renderPreviews(result.pdf)).toHaveLength(3);
    console.info(`30-page render ${ms.toFixed(1)} ms, first three previews ${(performance.now() - previewStart).toFixed(1)} ms`);
  });
});
