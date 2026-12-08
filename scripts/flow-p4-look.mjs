// Visual check of the library, folders and templates on a hosted site: a sender (Warsaw, 1280) builds a nested folder in the Library,
// uploads a document, sends it from there (Save in), moves the agreement, opens Drafts from Copy and edit,
// saves a sent agreement as a template with sender values, uses it (values, Save in, a file swap), and the
// signer opens it on a phone. Every screen is captured in dark and light; the main ones at 390 px too.
// Usage (from the repo, .env loaded): node --env-file=.env scripts/flow-p4-look.mjs <outDir> <baseUrl>
// Prints no secrets. Deletes the user, organization, workspace rows and stored files it creates.
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { redactBearerUrls, reportLookFailure } from "./signing-smoke-checks.mjs";
import { clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";

const [out, base] = process.argv.slice(2);
const sk = process.env.CLERK_SECRET_KEY;
if (!sk?.startsWith("sk_test_")) throw new Error("development Clerk key required");
const secret = process.env.SUPABASE_SECRET_KEY;
const clerk = (p, method = "GET") => fetch(`https://api.clerk.com/v1${p}`, { method, headers: { Authorization: `Bearer ${sk}` } });
const db = (p, method = "GET") => fetch(`${process.env.SUPABASE_URL}/rest/v1${p}`, { method, headers: { apikey: secret } });
fs.mkdirSync(out, { recursive: true });

async function cleanWorkspace(id) {
  const storage = `${process.env.SUPABASE_URL}/storage/v1/object`;
  const headers = { apikey: secret, "Content-Type": "application/json" };
  const list = async (prefix) => (await fetch(`${storage}/list/agreement-documents`, { method: "POST", headers, body: JSON.stringify({ prefix, limit: 1000 }) })).json();
  const files = [];
  const walk = async (prefix, depth) => {
    for (const item of await list(prefix)) {
      const path = `${prefix}/${item.name}`;
      if (item.id) files.push(path);
      else if (depth < 4) await walk(path, depth + 1);
    }
  };
  await walk(id, 0);
  if (files.length) await fetch(`${storage}/agreement-documents`, { method: "DELETE", headers, body: JSON.stringify({ prefixes: files }) });
  await db(`/workspaces?id=eq.${id}`, "DELETE");
  return files.length;
}

async function both(page, name) {
  for (const scheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/${name}-${page.viewportSize().width}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "dark" });
}

async function wide(page, name) {
  await both(page, name);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  await both(page, name);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(500);
}

async function painted(page) {
  await page.locator(".hb-pdf-canvas-wrap[data-pdf-status=ready]").first().waitFor({ timeout: 30000 });
}

async function templatePdf(pages) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = document.addPage([440, 520]);
    page.drawText(index === 0 ? "Contractor services agreement" : "Schedule of services", { x: 56, y: 464, size: 20, font });
    page.drawText(index === 0 ? "Monthly rate" : "End date", { x: 56, y: 340, size: 14, font });
    if (index === 0) page.drawText("Start date", { x: 56, y: 280, size: 14, font });
    page.drawText("Signature", { x: 56, y: 136, size: 14, font });
    page.drawLine({ start: { x: 56, y: 80 }, end: { x: 260, y: 80 }, thickness: 1 });
  }
  return Buffer.from(await document.save());
}

const email = `inwitness-p4look-${Date.now()}+clerk_test@example.com`;
await clerkSetup({ dotenv: false, publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, secretKey: sk });
const browser = await chromium.launch();
const errors = [];
const step = (s) => console.log("step:", s);
const file = "website-redesign-fernhill.pdf";
try {
  const senderCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "Europe/Warsaw" });
  const page = await senderCtx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push("sender: " + redactBearerUrls(m.text()).slice(0, 160)));
  await setupClerkTestingToken({ page });
  await page.goto(`${base}/sign-up`);
  await page.waitForFunction(() => window.Clerk?.loaded === true, null, { timeout: 30000 });
  await page.locator(".cl-formFieldInput__firstName").fill("Ola");
  await page.locator(".cl-formFieldInput__lastName").fill("Nowak");
  await page.locator("input[name=emailAddress]").fill(email);
  await page.locator("input[name=password]").fill(`Pw-${Date.now()}-x!Q`);
  await page.locator(".cl-formButtonPrimary").first().click();
  const otp = page.locator("input[autocomplete=one-time-code]").first();
  await otp.waitFor({ timeout: 30000 });
  await otp.focus();
  await page.keyboard.type(process.env.TEST_VERIFICATION_CODE, { delay: 80 });
  await page.waitForURL(/\/agreements$/, { timeout: 40000 });
  await page.waitForTimeout(3000);
  const rail = (label) => page.locator(".hb-rail").getByRole("link", { name: label, exact: true }).click();
  const newFolder = async (name) => {
    await page.getByRole("button", { name: "New folder", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: /^New folder in/ });
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await page.getByRole("main").getByRole("link", { name, exact: true }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
  };

  step("library, nested folder, upload");
  await rail("Library");
  await page.getByRole("heading", { name: "Library", exact: true }).waitFor();
  await both(page, "library-empty");
  await newFolder("Clients");
  await newFolder("Fernhill Studio");
  const nested = page.url();
  await page.getByLabel("PDF or Word file").setInputFiles(`public/samples/${file}`);
  const docRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: file, exact: true }) });
  await docRow.getByText("Not sent yet").waitFor({ timeout: 60000 });
  await wide(page, "nested-folder");

  step("send from the library");
  await docRow.getByRole("button", { name: "Send for signature" }).click();
  await page.waitForURL(/\/agreements\/new\?draft=/, { timeout: 30000 });
  await page.getByLabel("Title", { exact: true }).fill("Fernhill website redesign");
  await page.getByRole("button", { name: "I don't need to sign" }).click();
  await page.getByLabel("Signer name").fill("Sofia Reader");
  await page.getByLabel("Signer email").fill(`sofia-${Date.now()}@example.test`);
  await page.getByRole("button", { name: "Add signer" }).click();
  await wide(page, "send-save-in");
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await page.waitForURL(/\/agreements\/new\/fields\?draft=/, { timeout: 30000 });
  await painted(page);
  await page.getByRole("button", { name: "Place it" }).click();
  await page.getByRole("button", { name: "Next: review" }).click();
  await page.getByRole("button", { name: /^Send to / }).click();
  await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/, { timeout: 30000 });
  const sentUrl = page.url().split("?")[0];
  await page.waitForTimeout(1500);
  await wide(page, "sent-in-folder");

  step("move");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  const move = page.getByRole("dialog", { name: "Move to" });
  await move.getByLabel("Move to").selectOption({ label: "Clients" });
  await both(page, "move-dialog");
  await move.getByRole("button", { name: "Move", exact: true }).click();
  await page.waitForTimeout(1500);
  await page.goto(nested);
  await docRow.getByRole("button", { name: "Sent once", exact: true }).waitFor({ timeout: 30000 });
  await both(page, "nested-after-send");
  await docRow.getByRole("button", { name: "Sent once", exact: true }).click();
  await page.waitForTimeout(800);
  await both(page, "sent-history");
  await page.keyboard.press("Escape");

  step("void, copy and edit, drafts");
  await page.goto(sentUrl);
  await page.getByRole("button", { name: "Void", exact: true }).click();
  const voidDialog = page.getByRole("dialog", { name: "Void this agreement?" });
  await voidDialog.getByLabel("Your reason (required)").fill("Updated terms");
  await voidDialog.getByRole("checkbox", { name: "Start a new draft with Copy and edit" }).uncheck();
  await voidDialog.getByRole("button", { name: "Void agreement" }).click();
  await page.getByRole("button", { name: "Copy and edit" }).click();
  await page.waitForURL(/\/agreements\/new\?draft=/, { timeout: 30000 });
  await page.getByRole("button", { name: "Close and return to agreements" }).click();
  await page.getByRole("heading", { name: "Drafts", exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);
  await wide(page, "drafts");
  await rail("Library");
  await page.waitForTimeout(1000);
  await wide(page, "library");

  step("a sent agreement saved as a template");
  await newFolder("Ready for signature");
  await page.goto(`${base}/agreements/new`);
  await page.locator("input[type=file]").setInputFiles({ name: "Contractor services.pdf", mimeType: "application/pdf", buffer: await templatePdf(2) });
  await page.getByText("Contractor services.pdf", { exact: true }).waitFor({ timeout: 60000 });
  await page.getByLabel("Title", { exact: true }).fill("Original services agreement");
  await page.getByRole("button", { name: "I don't need to sign" }).click();
  await page.getByLabel("Signer name").fill("Sofia Reader");
  await page.getByLabel("Signer email").fill(`sofia2-${Date.now()}@example.test`);
  await page.getByRole("button", { name: "Add signer" }).click();
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await painted(page);
  await page.getByRole("button", { name: "Place it" }).click();
  await page.getByRole("button", { name: "Next: review" }).click();
  await page.getByRole("button", { name: /^Send to / }).click();
  await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/, { timeout: 30000 });
  await page.getByRole("link", { name: "Save as template" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Contractor services");
  await page.getByLabel("Document language").fill("Polish and English");
  await page.getByLabel("Role name").fill("Contractor");
  await page.getByRole("button", { name: "Add copy role" }).click();
  const accountant = page.locator(".hb-role-row").last();
  await accountant.getByLabel("Role name").fill("Accountant");
  await accountant.getByRole("checkbox", { name: "Default person" }).check();
  await accountant.getByLabel("Name", { exact: true }).fill("Piotr Nowicki");
  await accountant.getByLabel("Email", { exact: true }).fill("accountant@example.test");
  await page.getByLabel("Save agreements in").selectOption({ label: "Ready for signature" });
  await painted(page);
  for (const [label, bottom] of [["Rate", "307"], ["Start date", "247"]]) {
    await page.getByLabel("Field type").selectOption("sender");
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Value label").fill(label);
    await page.getByLabel("Bottom", { exact: true }).fill(bottom);
    await page.getByLabel("Bottom", { exact: true }).blur();
  }
  await both(page, "template-new");
  await page.getByRole("button", { name: "Save template", exact: true }).first().click();
  await page.waitForURL(/\/templates$/, { timeout: 30000 });
  await page.waitForTimeout(1000);
  await wide(page, "templates");

  step("use the template, swap, send");
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Contractor services" }) });
  await card.getByRole("button", { name: "Edit Contractor services" }).click();
  await painted(page);
  await wide(page, "template-settings");
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await card.getByRole("link", { name: "Use", exact: true }).click();
  const role = page.getByRole("group", { name: "Contractor" });
  const natalia = `natalia-${Date.now()}@example.test`;
  await role.getByLabel("Name", { exact: true }).fill("Natalia Reader");
  await role.getByLabel("Email", { exact: true }).fill(natalia);
  await page.getByLabel("Rate", { exact: true }).fill("4 200 zł netto miesięcznie");
  await page.getByLabel("Start date", { exact: true }).fill("1 lutego 2027");
  await page.getByLabel("Start date", { exact: true }).blur();
  await wide(page, "use-template");
  await page.getByLabel("Swap the file for this agreement only").setInputFiles({ name: "One-page alternative.pdf", mimeType: "application/pdf", buffer: await templatePdf(1) });
  await page.waitForTimeout(2000);
  await both(page, "use-swap");
  await page.getByRole("button", { name: "Restore template file" }).click();
  await page.getByRole("button", { name: "Continue to review" }).click();
  await page.waitForTimeout(1500);
  await both(page, "use-review");
  await page.getByRole("button", { name: /^Send to / }).click();
  await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/, { timeout: 30000 });
  await page.waitForTimeout(1500);
  await both(page, "template-sent");

  step("signer on a phone");
  let link;
  for (let i = 0; i < 10 && !link; i += 1) {
    await page.goto(`${base}/dev/mailbox`);
    const receipt = page.getByRole("region").filter({ hasText: `To ${natalia}` }).first();
    if (await receipt.count()) link = await receipt.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    else await page.waitForTimeout(3000);
  }
  if (!link) throw new Error("no invitation for the template agreement in the development mailbox");
  const signerCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light", timezoneId: "Europe/Warsaw" });
  const phone = await signerCtx.newPage();
  phone.on("console", (m) => m.type() === "error" && errors.push("signer: " + redactBearerUrls(m.text()).slice(0, 160)));
  await setupClerkTestingToken({ page: phone });
  await phone.goto(new URL(link, base).href);
  await phone.getByRole("heading", { name: "Agree to sign electronically" }).waitFor({ timeout: 30000 });
  await phone.getByRole("checkbox", { name: "I agree" }).check();
  await phone.getByRole("button", { name: "Continue" }).click();
  await phone.getByRole("button", { name: "Finish", exact: true }).waitFor({ timeout: 30000 });
  await painted(phone);
  await phone.waitForTimeout(1500);
  await both(phone, "signer-values");

  step("templates after use");
  await page.goto(`${base}/templates`);
  await page.waitForTimeout(1500);
  await both(page, "templates-after");
  step("done");
  await senderCtx.close();
  await signerCtx.close();
} catch (error) {
  for (const [index, context] of browser.contexts().entries()) {
    await context.pages()[0]?.screenshot({ path: `${out}/failure-${index}.png`, timeout: 5000 }).catch(() => undefined);
  }
  reportLookFailure(error);
} finally {
  const user = (await (await clerk(`/users?email_address=${encodeURIComponent(email)}`)).json())[0];
  if (user) {
    const m = await (await clerk(`/users/${user.id}/organization_memberships`)).json();
    for (const x of m.data ?? []) {
      for (const w of await (await db(`/workspaces?clerk_org_id=eq.${x.organization.id}&select=id`)).json()) {
        console.log("files removed:", await cleanWorkspace(w.id));
      }
      await clerk(`/organizations/${x.organization.id}`, "DELETE");
    }
    console.log("cleanup user:", (await clerk(`/users/${user.id}`, "DELETE")).status);
  }
  console.log(`console errors: ${errors.length ? errors.join(" | ") : "none"}`);
  await browser.close();
}
