// Browser smoke for sign-up and workspaces: front door, the signed-out bounce, a fresh sign-up through
// Clerk's <SignUp />, landing on /agreements in the member's own organization, the workspace row,
// sign-out. Usage (from the repo, .env loaded): node scripts/flow-b1.mjs <outDir> <baseUrl>
// Prints no secrets. Cleans up the user, organization and workspace rows it creates.
import { chromium } from "@playwright/test";
import { clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";

const [out, base] = process.argv.slice(2);
const sk = process.env.CLERK_SECRET_KEY;
if (!sk?.startsWith("sk_test_")) throw new Error("development Clerk key required");
const clerk = (path, init = {}) =>
  fetch(`https://api.clerk.com/v1${path}`, { ...init, headers: { Authorization: `Bearer ${sk}`, ...(init.headers ?? {}) } });
const sb = (path, init = {}) =>
  fetch(`${process.env.SUPABASE_URL}/rest/v1${path}`, {
    ...init,
    headers: { apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`, ...(init.headers ?? {}) },
  });

const email = `inwitness-b1-${Date.now()}+clerk_test@example.com`;
await clerkSetup({ publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, secretKey: sk });
const browser = await chromium.launch();
const errors = [];
let userId;
try {
  for (const [w, h, theme] of [[390, 844, "light"], [1280, 900, "dark"]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(`${w} ${m.text().slice(0, 160)}`));
    await setupClerkTestingToken({ page });
    const r = await page.goto(`${base}/`);
    const csp = r.headers()["content-security-policy"] ?? "";
    console.log(`${w} /: ${r.status()} csp nonce ${/'nonce-/.test(csp)} frame-ancestors ${/frame-ancestors 'none'/.test(csp)}`);
    console.log(`${w} / header button: ${(await page.locator("header a[href='/agreements']").first().innerText().catch(() => "none")).trim()}`);
    await page.screenshot({ path: `${out}/b1-${w}-${theme}-landing.png`, fullPage: true });
    await page.goto(`${base}/agreements`);
    await page.waitForURL(/\/sign-in/, { timeout: 20000 });
    console.log(`${w} signed-out /agreements -> ${new URL(page.url()).pathname}${new URL(page.url()).search.includes("redirect_url") ? " (with redirect_url)" : " (NO redirect_url)"}`);
    await page.waitForFunction(() => window.Clerk?.loaded === true, null, { timeout: 30000 });
    await page.waitForSelector(".cl-formButtonPrimary", { timeout: 30000 });
    await page.screenshot({ path: `${out}/b1-${w}-${theme}-sign-in.png`, fullPage: true });
    await page.goto(`${base}/sign-up`);
    await page.waitForFunction(() => window.Clerk?.loaded === true, null, { timeout: 30000 });
    await page.waitForSelector(".cl-formButtonPrimary", { timeout: 30000 });
    await page.screenshot({ path: `${out}/b1-${w}-${theme}-sign-up.png`, fullPage: true });
    if (w === 390) {
      for (const [name, v] of [["firstName", "Bea"], ["lastName", "Tester"], ["emailAddress", email], ["password", `Pw-${Date.now()}-x!Q`]]) {
        const el = page.locator(`input[name=${name}]`);
        if (await el.count()) await el.fill(v);
      }
      await page.locator(".cl-formButtonPrimary").first().click();
      const otp = page.locator("input[autocomplete=one-time-code]").first();
      await otp.waitFor({ timeout: 30000 });
      await otp.focus();
      await page.keyboard.type("424242", { delay: 80 });
      await page.waitForURL(/\/agreements/, { timeout: 40000 });
      await page.locator("h1").first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(4000);
      console.log(`${w} after sign-up: ${new URL(page.url()).pathname}; h1: ${(await page.locator("h1").first().innerText().catch(() => "none")).trim()}`);
      await page.screenshot({ path: `${out}/b1-${w}-${theme}-home.png`, fullPage: true });
      const users = await (await clerk(`/users?email_address=${encodeURIComponent(email)}`)).json();
      userId = users[0]?.id;
      const m = await (await clerk(`/users/${userId}/organization_memberships`)).json();
      const org = m.data?.[0]?.organization;
      console.log(`${w} organization: ${org?.name} (${m.data?.[0]?.role})`);
      const ws = await (await sb(`/workspaces?clerk_org_id=eq.${org?.id}&select=id`)).json();
      const mem = ws[0] ? await (await sb(`/workspace_members?workspace_id=eq.${ws[0].id}&select=clerk_user_id`)).json() : [];
      console.log(`${w} workspace rows: ${ws.length}, member rows: ${mem.length}, member is this user: ${mem[0]?.clerk_user_id === userId}`);
      await page.goto(`${base}/`);
      await page.waitForFunction(() => window.Clerk?.loaded === true, null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1500);
      console.log(`${w} signed-in / stays: ${new URL(page.url()).pathname}; header button: ${(await page.locator("header a[href='/agreements']").first().innerText().catch(() => "none")).trim()}`);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto(`${base}/agreements`);
      await page.locator("h1").first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(3000);
      await page.screenshot({ path: `${out}/b1-1280-dark-home.png`, fullPage: true });
      await page.evaluate(() => window.Clerk.signOut());
      await page.waitForURL((u) => new URL(u).pathname === "/", { timeout: 30000 }).catch(() => {});
      console.log(`sign-out lands on: ${new URL(page.url()).pathname}`);
      await page.goto(`${base}/agreements`);
      await page.waitForURL(/\/sign-in/, { timeout: 20000 }).catch(() => {});
      console.log(`after sign-out /agreements -> ${new URL(page.url()).pathname}`);
    }
    await ctx.close();
  }
} finally {
  if (!userId) userId = (await (await clerk(`/users?email_address=${encodeURIComponent(email)}`)).json())[0]?.id;
  if (userId) {
    const m = await (await clerk(`/users/${userId}/organization_memberships`)).json();
    for (const x of m.data ?? []) {
      const ws = await (await sb(`/workspaces?clerk_org_id=eq.${x.organization.id}&select=id`)).json();
      for (const w of ws) await sb(`/workspaces?id=eq.${w.id}`, { method: "DELETE" });
      await clerk(`/organizations/${x.organization.id}`, { method: "DELETE" });
    }
    console.log(`cleanup user: ${(await clerk(`/users/${userId}`, { method: "DELETE" })).status}`);
  }
  console.log(`console errors: ${errors.length ? errors.join(" | ") : "none"}`);
  await browser.close();
}
