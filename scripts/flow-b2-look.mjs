// Visual check of the field editor with a real multi-paragraph PDF, at 390 px light and
// 1280 px dark, plus Clerk's organization switcher (does it offer "Create organization" when each user
// may create only one?). Usage (from the repo, .env loaded, `next start` on the base URL):
//   node scripts/flow-b2-look.mjs <outDir> <baseUrl>
// Prints no secrets. Deletes the user, organization, workspace rows and stored files it creates.
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";

const [out, base] = process.argv.slice(2);
const sk = process.env.CLERK_SECRET_KEY;
if (!sk?.startsWith("sk_test_")) throw new Error("development Clerk key required");
const secret = process.env.SUPABASE_SECRET_KEY;
const clerk = (p, method = "GET") => fetch(`https://api.clerk.com/v1${p}`, { method, headers: { Authorization: `Bearer ${sk}` } });
const db = (p, method = "GET") => fetch(`${process.env.SUPABASE_URL}/rest/v1${p}`, { method, headers: { apikey: secret } });

async function cleanWorkspace(id) {
  const base = `${process.env.SUPABASE_URL}/storage/v1/object`;
  const headers = { apikey: secret, "Content-Type": "application/json" };
  const list = async (prefix) => (await fetch(`${base}/list/agreement-documents`, { method: "POST", headers, body: JSON.stringify({ prefix, limit: 100 }) })).json();
  const prefixes = [];
  for (const folder of await list(id)) for (const file of await list(`${id}/${folder.name}`)) prefixes.push(`${id}/${folder.name}/${file.name}`);
  if (prefixes.length) await fetch(`${base}/agreement-documents`, { method: "DELETE", headers, body: JSON.stringify({ prefixes }) });
  await db(`/workspaces?id=eq.${id}`, "DELETE");
  return prefixes.length;
}

const email = `inwitness-look-${Date.now()}+clerk_test@example.com`;
await clerkSetup({ publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, secretKey: sk });
const browser = await chromium.launch();
const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light" });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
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
  await page.locator("h1").first().waitFor();
  await page.waitForTimeout(3000);
  console.log("home h1:", (await page.locator("h1").first().innerText()).trim());

  await page.goto(`${base}/agreements/new`);
  await page.locator("input[type=file]").setInputFiles({
    name: "website-redesign-fernhill.pdf", mimeType: "application/pdf",
    buffer: fs.readFileSync("public/samples/website-redesign-fernhill.pdf"),
  });
  await page.getByText("website-redesign-fernhill.pdf", { exact: true }).waitFor({ timeout: 30000 });
  await page.getByLabel("Title", { exact: true }).fill("Website redesign");
  await page.getByRole("button", { name: "I don't need to sign" }).click();
  await page.getByLabel("Signer name").fill("Zofia Łęcka");
  await page.getByLabel("Signer email").fill("zofia@example.test");
  await page.getByRole("button", { name: "Add signer" }).click();
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await page.waitForURL(/\/agreements\/new\/fields\?draft=/, { timeout: 30000 });
  await page.locator(".hb-editor-canvas [data-pdf-status=ready]").first().waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Place it" }).click();
  await page.locator("[data-field-id]").first().waitFor();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/look-fields-390-light.png`, fullPage: true });
  const box = await page.locator("[data-field-id]").first().boundingBox();
  console.log("390 field box:", box && `${Math.round(box.width)}x${Math.round(box.height)} px`);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await page.locator(".hb-editor-canvas [data-pdf-status=ready]").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${out}/look-fields-1280-dark.png`, fullPage: true });
  const box2 = await page.locator("[data-field-id]").first().boundingBox();
  console.log("1280 field box:", box2 && `${Math.round(box2.width)}x${Math.round(box2.height)} px`, "fields after reload:", await page.locator("[data-field-id]").count());

  await page.goto(`${base}/agreements`);
  await page.locator("h1").first().waitFor();
  await page.waitForTimeout(2000);
  const trigger = page.locator(".cl-organizationSwitcherTrigger").first();
  if (await trigger.count()) {
    await trigger.click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/look-org-switcher-1280-dark.png` });
    const create = page.locator(".cl-organizationSwitcherPopoverActionButton__createOrganization");
    console.log("switcher offers Create organization:", (await create.count()) > 0 && (await create.first().isVisible()));
  } else console.log("no organization switcher trigger found");
  await ctx.close();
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
