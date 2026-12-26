import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { folderId, pdfTemplateId, withLocalPreviewApp } from "./local-preview-app";

const title = "Design Services Agreement";
const projectName = "North Shore identity";
const projectScope = "Brand concept\nDelivery of design assets";
const source = `---
title: ${title}
roles:
  - { id: studio, label: Fernhill Studio }
  - { id: constructor, label: Client }
  - { id: records, kind: copy, label: Records }
variables:
  project: { label: Project name }
  constructor:
    label: Project scope
    multiline: true
    required: false
    default: |-
      Brand concept
      Delivery of design assets
---
# Design Services Agreement

Fernhill Studio and the Client agree to the following terms for {{project}}.

## Scope of work

{{constructor}}

## Review and delivery

The Client will provide one consolidated round of feedback. Fernhill Studio
will provide the final design files after the Client approves the work.

## Signatures

| Fernhill Studio | Client |
|---|---|
| [[signature role=studio id=studio-signature]] | [[signature role=constructor id=client-signature]] |
`;

async function pdfText(bytes: Buffer) {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  try {
    const pdf = await task.promise;
    const first = await pdf.getPage(1);
    return (await first.getTextContent()).items.map((item) => "str" in item ? item.str : "").join(" ");
  } finally {
    await task.destroy();
  }
}

test("views, downloads and uses an agent-saved Markdown template in the web app", async ({ browser }, info) => {
  await withLocalPreviewApp(browser, info, async ({ origin, session, pdfObjects, renders, drafts, serviceRequests }) => {
    const seedContext = await browser.newContext();
    await session(seedContext);
    const seed = await seedContext.request.post(origin + "/local-preview-fixture", {
      data: { request_id: randomUUID(), source },
    });
    expect(seed.ok(), [await seed.text(), ...serviceRequests].join("\n")).toBe(true);
    const { template_id: id } = await seed.json();
    await seedContext.close();
    const href = `/templates/${id}`;
    const screenshots = { animations: "disabled", fullPage: true, style: "nextjs-portal { display: none; }" } as const;
    for (const { width, height, colorScheme } of [
      { width: 390, height: 844, colorScheme: "light" },
      { width: 1280, height: 900, colorScheme: "dark" },
      { width: 390, height: 844, colorScheme: "dark" },
      { width: 1280, height: 900, colorScheme: "light" },
    ] as const) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme, acceptDownloads: true });
      await session(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => serviceRequests.push(`Browser error: ${error.stack ?? error.message}`));
      page.on("console", (message) => { if (message.type() === "error") serviceRequests.push(`Browser error: ${message.text()}`); });
      const screenshotPrefix = join(info.project.outputDir, `templates-${width}-${colorScheme}`);
      const fits = async () => {
        await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
        expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(width);
      };
      await page.goto(origin + "/templates");
      const card = page.getByRole("article").filter({ hasText: title });
      await expect(card.getByText("Markdown", { exact: true })).toBeVisible();
      await expect(card.getByText("Saved by an agent")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Statement of work" })).toBeVisible();
      await fits();
      await page.screenshot({ ...screenshots, path: `${screenshotPrefix}-list.png` });
      await card.getByRole("link", { name: title }).click();
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await expect(page.getByRole("img", { name: "PDF page 1" })).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
      await expect(page.locator(".hb-placed-field-readonly").filter({ hasText: "Fernhill Studio" })).toHaveAttribute("data-signer", "1");
      await expect(page.locator(".hb-placed-field-readonly").filter({ hasText: "Client" })).toHaveAttribute("data-signer", "2");
      await expect(page.getByText("Version 1")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Asked when sending" })).toBeVisible();
      await expect(page.getByText(/Default value · Brand concept/)).toBeVisible();
      await fits();
      await page.screenshot({ ...screenshots, path: `${screenshotPrefix}-detail.png` });
      expect(renders.filter((row) => row.title === title)).toHaveLength(1);
      if (width === 390 && colorScheme === "light") {
        const bytes = [...pdfObjects].find(([path]) => path.endsWith(`/${renders[0].id}/incoming.pdf`))![1];
        expect(await pdfText(bytes)).toContain("[Project name]");
        expect(await pdfText(bytes)).toMatch(/Brand concept.*Delivery of design assets/);
        expect(serviceRequests.filter((call) => call === "POST /rest/v1/rpc/admit_document_upload")).toHaveLength(0);
        expect(serviceRequests.filter((call) => call === "POST /rest/v1/rpc/assert_document_storage_allowed")).toHaveLength(1);
        const downloadPromise = page.waitForEvent("download");
        await page.getByRole("link", { name: "Download .md" }).click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe(`${title}.md`);
        expect(await readFile(await download.path(), "utf8")).toBe(source);
      }

      await page.getByRole("link", { name: "Use", exact: true }).click();
      const scope = page.getByRole("textbox", { name: "Project scope" });
      const project = page.getByRole("textbox", { name: "Project name" });
      await expect(scope).toHaveJSProperty("tagName", "TEXTAREA");
      await expect(scope).toHaveJSProperty("required", false);
      await expect(scope).toHaveValue(projectScope);
      await expect(project).toHaveJSProperty("required", true);
      async function fillExample() {
        for (const [role, name, email] of [
          ["Fernhill Studio", "Alex Morgan", "alex@example.test"],
          ["Client", "Jamie Lee", "jamie@example.test"],
          ["Records", "Accounts Team", "accounts@example.test"],
        ]) {
          const group = page.getByRole("group", { name: role, exact: true });
          await group.getByRole("textbox", { name: "Name", exact: true }).fill(name);
          await group.getByRole("textbox", { name: "Email", exact: true }).fill(email);
        }
        await project.fill(projectName);
      }
      await fillExample();
      await fits();
      await page.screenshot({ ...screenshots, path: `${screenshotPrefix}-use.png` });
      await page.getByRole("link", { name: "Back", exact: true }).click();
      await expect(page).toHaveURL(origin + href);
      await expect(page.getByRole("img", { name: "PDF page 1" })).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
      if (width === 1280 && colorScheme === "dark") {
        await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();
        await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
        await page.getByRole("button", { name: "Switch to dark theme", exact: true }).click();
        await fits();
        await page.getByRole("button", { name: "Delete template", exact: true }).click();
        const confirmDelete = page.getByRole("dialog", { name: "Delete template" });
        await expect(confirmDelete).toContainText("Agreements already made from it will stay in their folders.");
        await confirmDelete.getByRole("button", { name: "Cancel" }).click();
      }

      await page.goto(`${origin}/templates/${pdfTemplateId}`);
      await expect(page.getByRole("heading", { name: "Settings: Statement of work" })).toBeVisible();
      await expect(page.getByRole("img", { name: "Page 1 of 1" })).toHaveAttribute("data-pdf-status", "ready");
      await fits();
      await page.screenshot({ ...screenshots, path: `${screenshotPrefix}-pdf-settings.png` });
      await page.goto(`${origin}/templates/${pdfTemplateId}/use`);
      await expect(page.getByRole("heading", { name: "Use “Statement of work”" })).toBeVisible();
      await fits();
      await page.screenshot({ ...screenshots, path: `${screenshotPrefix}-pdf-use.png` });
      if (width === 1280 && colorScheme === "light") {
        await page.goto(`${origin}${href}/use`);
        await fillExample();
        await project.fill("x".repeat(256));
        const continueToReview = page.getByRole("button", { name: "Continue to review" });
        await continueToReview.click();
        await expect(project).toHaveAttribute("aria-invalid", "true");
        expect(drafts).toHaveLength(0);
        await project.fill(projectName);
        await page.getByRole("button", { name: /save the agreement in/i }).click();
        const folderPicker = page.getByRole("dialog", { name: "Save the agreement in" });
        await folderPicker.getByRole("combobox").selectOption(folderId);
        await folderPicker.getByRole("button", { name: "Change", exact: true }).click();
        await continueToReview.click();
        await expect(page).toHaveURL(/\/agreements\/new\/review\?draft=[^&]+&steps=template$/);
        const steps = page.getByRole("navigation", { name: "Steps" });
        await expect(steps.locator(".hb-step")).toHaveText([/People and values/, /Review and send/]);
        await expect(steps.locator('[aria-current="step"] .hb-step-n')).toHaveText("2");
        await expect(page.getByText(`${title}.pdf`, { exact: false }).first()).toBeVisible();
        expect(drafts).toMatchObject([{ source_template_id: id, folder_id: folderId }]);
        const bytes = [...pdfObjects].find(([path]) => path.endsWith(`/${drafts[0].document_id}/frozen.pdf`))![1];
        expect(await pdfText(bytes)).toMatch(/North Shore identity.*Brand concept.*Delivery of design assets/);
        expect(serviceRequests.filter((call) => call === "POST /rest/v1/rpc/spend_mcp_render_budget")).toHaveLength(3);
      }
      await context.close();
    }
  }, { rendererUrl: "http://127.0.0.1:3300", webTemplates: true });
});
