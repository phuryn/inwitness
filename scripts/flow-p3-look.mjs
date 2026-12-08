// Visual check of signing order, deadlines, reminders, decline and void on a hosted site: a sender (Warsaw, 1280) sends two agreements, one with
// signing order, a deadline and reminders, one plain. On the first: Remind now, the Correct dialog,
// then the first signer declines from a phone (light, New York) and the sender uses Copy and edit.
// The second is voided. Every sender screen is captured in dark and light.
// Usage (from the repo, .env loaded): node --env-file=.env scripts/flow-p3-look.mjs <outDir> <baseUrl>
// Prints no secrets. Deletes the user, organization, workspace rows and stored files it creates.
import fs from "node:fs";
import { chromium } from "@playwright/test";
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
  const list = async (prefix) => (await fetch(`${storage}/list/agreement-documents`, { method: "POST", headers, body: JSON.stringify({ prefix, limit: 100 }) })).json();
  const prefixes = [];
  for (const folder of await list(id)) for (const file of await list(`${id}/${folder.name}`)) prefixes.push(`${id}/${folder.name}/${file.name}`);
  if (prefixes.length) await fetch(`${storage}/agreement-documents`, { method: "DELETE", headers, body: JSON.stringify({ prefixes }) });
  await db(`/workspaces?id=eq.${id}`, "DELETE");
  return prefixes.length;
}

async function both(page, name) {
  for (const scheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/${name}-${page.viewportSize().width}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "dark" });
}

async function send(page, title, signers, { order = false, deadline, reminders } = {}) {
  await page.goto(`${base}/agreements/new`);
  await page.locator("input[type=file]").setInputFiles("public/samples/website-redesign-fernhill.pdf");
  await page.getByText("website-redesign-fernhill.pdf", { exact: true }).waitFor({ timeout: 60000 });
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByRole("button", { name: "I don't need to sign" }).click();
  for (const [name, address] of signers) {
    await page.getByLabel("Signer name").fill(name);
    await page.getByLabel("Signer email").fill(address);
    await page.getByRole("button", { name: "Add signer" }).click();
  }
  if (order) await page.getByRole("switch", { name: "Sign in order" }).check();
  if (order) await both(page, "wizard-order");
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await page.waitForURL(/\/agreements\/new\/fields\?draft=/, { timeout: 30000 });
  const next = page.getByRole("button", { name: "Next: review" });
  const placingFor = page.getByRole("combobox", { name: "Active signer for placing fields" });
  for (const [name] of signers) {
    if (await placingFor.count()) {
      const label = await placingFor.locator("option").filter({ hasText: name }).first().innerText();
      await placingFor.selectOption({ label });
    }
    await page.getByRole("button", { name: "Place it" }).click();
    await page.waitForTimeout(800);
  }
  await next.waitFor();
  await page.waitForFunction((el) => !el.disabled, await next.elementHandle(), { timeout: 15000 });
  await next.click();
  await page.waitForURL(/\/agreements\/new\/review\?draft=/);
  if (deadline !== undefined) await page.getByLabel("Signing deadline (days after sending)").fill(String(deadline));
  if (reminders !== undefined) await page.getByLabel("Days between automatic reminders").fill(String(reminders));
  if (order) await both(page, "review-schedule");
  await page.getByRole("button", { name: /^Send to / }).click();
  await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/, { timeout: 30000 });
  await page.getByRole("heading", { name: title, level: 1 }).waitFor({ timeout: 30000 });
  return page.url().split("?")[0];
}

const email = `inwitness-p3look-${Date.now()}+clerk_test@example.com`;
await clerkSetup({ dotenv: false, publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, secretKey: sk });
const browser = await chromium.launch();
const errors = [];
const step = (s) => console.log("step:", s);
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

  step("send with order, deadline 7, reminders 2");
  const stamp = Date.now();
  const sofia = `sofia-${stamp}@example.test`;
  const tomasz = `tomasz-${stamp}@example.test`;
  const orderedUrl = await send(page, "Services agreement", [["Sofia Reader", sofia], ["Tomasz Reader", tomasz]], { order: true, deadline: 7, reminders: 2 });
  await page.waitForTimeout(1500);
  await both(page, "sent-order");

  step("remind now");
  const sofiaRow = page.getByRole("listitem").filter({ hasText: sofia });
  await sofiaRow.getByRole("button", { name: "Remind now" }).click();
  await sofiaRow.getByText(/Remind again on /).waitFor({ timeout: 20000 });
  await both(page, "reminded");

  step("correct dialog");
  const tomaszRow = page.getByRole("listitem").filter({ hasText: tomasz });
  await tomaszRow.getByRole("button", { name: /^Correct/ }).click();
  const correct = page.getByRole("dialog", { name: /^Correct / });
  await correct.waitFor();
  await both(page, "correct-dialog");
  await correct.getByRole("button", { name: "Cancel" }).click();

  step("edit reminders and deadline");
  const edit = page.getByRole("button", { name: "Edit reminders and deadline" });
  if (await edit.count()) {
    await edit.click();
    await page.waitForTimeout(800);
    await both(page, "edit-schedule");
    await page.keyboard.press("Escape");
  }

  step("list");
  await page.goto(`${base}/agreements`);
  await page.waitForTimeout(1500);
  await both(page, "list");

  step("signer declines on a phone");
  await page.goto(`${base}/dev/mailbox`);
  const link = await page.getByRole("link", { name: "Open signing link" }).first().getAttribute("href");
  await both(page, "mailbox-reminder");
  const signerCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light", timezoneId: "America/New_York" });
  const phone = await signerCtx.newPage();
  phone.on("console", (m) => m.type() === "error" && errors.push("signer: " + redactBearerUrls(m.text()).slice(0, 160)));
  await setupClerkTestingToken({ page: phone });
  await phone.goto(link);
  await phone.getByRole("heading", { name: "Agree to sign electronically" }).waitFor({ timeout: 30000 });
  await phone.waitForTimeout(1500);
  await both(phone, "signer-consent");
  await phone.getByRole("button", { name: "Menu: download PDF, decline, help" }).click();
  await phone.getByRole("menuitem", { name: "Decline to sign" }).click();
  const decline = phone.getByRole("dialog", { name: "Decline to sign?" });
  await decline.getByLabel("Your reason (required)").fill("The payment terms changed since we spoke.");
  await both(phone, "decline-dialog");
  await decline.getByRole("button", { name: "Decline", exact: true }).click();
  await phone.getByRole("heading", { name: "Sofia Reader declined this agreement" }).waitFor({ timeout: 30000 });
  await both(phone, "signer-declined");

  step("sender sees the decline");
  await page.goto(orderedUrl);
  await page.getByRole("button", { name: "Copy and edit" }).waitFor({ timeout: 30000 });
  await both(page, "declined");
  await page.setViewportSize({ width: 390, height: 844 });
  await both(page, "declined");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Copy and edit" }).click();
  await page.waitForURL(/\/agreements\/new/, { timeout: 30000 });
  await page.waitForTimeout(1500);
  await both(page, "copy-draft");

  step("send plain and void");
  const plainUrl = await send(page, "Plain agreement", [["Marek Reader", `marek-${stamp}@example.test`]]);
  await page.goto(plainUrl);
  await page.getByRole("button", { name: "Void", exact: true }).click();
  const voidDialog = page.getByRole("dialog", { name: "Void this agreement?" });
  await voidDialog.getByLabel("Your reason (required)").fill("Sent to the wrong person.");
  await both(page, "void-dialog");
  await voidDialog.getByRole("checkbox", { name: "Start a new draft with Copy and edit" }).uncheck();
  await voidDialog.getByRole("button", { name: "Void agreement" }).click();
  await page.getByText("Voided", { exact: true }).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);
  await both(page, "voided");

  step("mailbox after");
  await page.goto(`${base}/dev/mailbox`);
  await page.waitForTimeout(1000);
  await both(page, "mailbox-after");
  await page.goto(`${base}/agreements`);
  await page.waitForTimeout(1500);
  await both(page, "list-after");
  await page.setViewportSize({ width: 390, height: 844 });
  await both(page, "list-after");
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
