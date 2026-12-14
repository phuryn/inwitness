import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { withLocalPreviewApp } from "./local-preview-app";

const title = "Mutual Confidentiality Agreement";
const source = `---
title: ${title}
roles:
  - { id: studio, label: Fernhill Studio }
  - { id: partner, label: North Shore Design }
  - { id: records, kind: copy, label: Records }
---
# Mutual Confidentiality Agreement

Effective on [Effective Date], Fernhill Studio and North Shore Design agree to
protect information exchanged while evaluating a potential design project.

## Confidential information

Confidential information includes design files, budgets, proposals, and
other material identified as confidential when shared.

## Use and disclosure

Each party may use the information to evaluate the project. Each may share
it with its staff and advisors who need it for that purpose and are subject
to a duty of confidentiality.

[[page-break]]

## Signatures

By signing below, each party agrees to the terms on the preceding page.

| Fernhill Studio | North Shore Design |
|---|---|
| [[signature role=partner id=partner-signature]] | [[signature role=studio id=studio-signature]] |
`;

test("shows who signs each column of the rendered PDF at phone and desktop widths", async ({ browser, request }, info) => {
  await withLocalPreviewApp(browser, info, async ({ origin, session, authorization, serviceRequests, pdfObjects, renders }) => {
    const reply = await request.post(origin + "/mcp", {
      headers: {
        accept: "application/json, text/event-stream",
        authorization,
      },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "render_document", arguments: { source } } },
    });
    expect(reply.ok(), [await reply.text(), ...serviceRequests].join("\n")).toBe(true);
    const result = await reply.json();
    const report = result.result?.structuredContent;
    expect(report, [result.result?.content?.[0]?.text ?? JSON.stringify(result.error ?? ""), ...serviceRequests].join("\n")).toBeDefined();
    expect(report).toMatchObject({
      page_count: 2, preview_url: expect.stringMatching(/^http:\/\/localhost:3086\/agreements\/previews\//),
    });
    expect(report.sender).toEqual({ name: "Alex Morgan", email: "alex@example.test" });
    const storedPdf = await PDFDocument.load([...pdfObjects].find(([path]) => path.endsWith(`/${renders[0].id}/incoming.pdf`))![1]);
    const { width: pageWidth, height: pageHeight } = storedPdf.getPage(1).getSize();
    const screenshotStyle = { animations: "disabled", style: "nextjs-portal { display: none; }" } as const;

    for (const { width, height, colorScheme, capture } of [
      { width: 390, height: 844, colorScheme: "light", capture: true },
      { width: 1280, height: 900, colorScheme: "dark", capture: true },
      { width: 390, height: 844, colorScheme: "dark", capture: false },
      { width: 1280, height: 900, colorScheme: "light", capture: false },
    ] as const) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme });
      await session(context);
      const page = await context.newPage();
      const pdfStatuses: number[] = [];
      page.on("response", (response) => {
        if (response.url().endsWith("/pdf")) pdfStatuses.push(response.status());
      });
      await page.goto(report.preview_url, { timeout: 35_000 });
      await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await expect(page.getByText("Preview expires", { exact: false })).toBeVisible();
      await expect(page.getByText("Possible unfilled placeholder", { exact: false })).toBeVisible();
      async function expectRenderedPage(number: number) {
        const pdfPage = page.getByRole("img", { name: `PDF page ${number}` });
        await expect(pdfPage).toHaveAttribute("data-pdf-status", "ready");
        const canvas = pdfPage.locator("canvas");
        await expect(canvas).toBeVisible();
        await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
          const pixels = element.getContext("2d")?.getImageData(0, 0, element.width, element.height).data;
          return pixels?.some((pixel, index) => index % 4 === 3 && pixel === 255);
        })).toBe(true);
        await expect(page.getByText("Loading PDF page…")).toHaveCount(0);
      }
      await expectRenderedPage(1);
      expect(pdfStatuses).toContain(200);
      expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(width);
      await expect(page.locator(".hb-placed-field-readonly")).toHaveCount(0);
      const screenshotPrefix = join(info.project.outputDir, `${width}-${colorScheme}`);
      if (capture) await page.screenshot({ path: `${screenshotPrefix}.png`, ...screenshotStyle });
      await page.getByRole("button", { name: "Next page" }).click();
      await expectRenderedPage(2);
      const signaturePage = page.getByRole("img", { name: "PDF page 2" });
      const stage = page.locator(".hb-pdf-stage").filter({ has: signaturePage });
      const boxes = stage.locator(".hb-placed-field-readonly");
      await expect(boxes).toHaveCount(2);
      const left = boxes.filter({ hasText: "North Shore Design" });
      const right = boxes.filter({ hasText: "Fernhill Studio" });
      await expect(left).toHaveAttribute("data-signer", "2");
      await expect(right).toHaveAttribute("data-signer", "1");
      const rightEdge = await right.evaluate((box) => getComputedStyle(box).borderTopColor);
      await expect(left).not.toHaveCSS("border-top-color", rightEdge);
      expect((await left.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
      const canvas = (await signaturePage.locator("canvas").boundingBox())!;
      const scale = canvas.width / pageWidth;
      for (const [box, signerId] of [[left, "partner"], [right, "studio"]] as const) {
        await expect(box).toHaveCSS("pointer-events", "none");
        await expect(box).toHaveJSProperty("tabIndex", -1);
        const { rect } = renders[0].fields.find((field) => field.signerId === signerId)!;
        const position = (await box.boundingBox())!;
        expect(Math.abs(position.x - canvas.x - rect.x * scale)).toBeLessThan(1);
        expect(Math.abs(position.y - canvas.y - (pageHeight - rect.y - rect.height) * scale)).toBeLessThan(1);
        expect(Math.abs(position.width - rect.width * scale)).toBeLessThan(1);
        expect(Math.abs(position.height - rect.height * scale)).toBeLessThan(1);
      }
      await expect(page.getByText("Signature · Page 2 · Required", { exact: true })).toHaveCount(2);
      expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(width);
      if (capture) await page.screenshot({ path: `${screenshotPrefix}-page-2.png`, fullPage: width === 390, ...screenshotStyle });
      await context.close();
    }
  }, { rendererUrl: process.env.AGREEMENT_RENDER_GOTENBERG_URL });
});
