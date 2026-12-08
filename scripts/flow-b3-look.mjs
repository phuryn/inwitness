// End-to-end smoke check: a sender on desktop dark (Warsaw) sends to a signer with a Polish
// name, who signs signed out on a phone in light mode from another time zone (New York). Checks the
// consent line, the Script (Allura) stamp, the zone named on both sides, and one PDF for both downloads.
// Usage (from the repo, .env loaded, `next start` on the base URL, or the hosted development site):
//   node --env-file=.env scripts/flow-b3-look.mjs <outDir> <baseUrl> [pdfPath] [traceLabel]
// pdfPath may be a .docx (tests/fixtures/railway-umowa.docx) where the site has Word conversion.
// For localhost traces, preload scripts/trace-performance.mjs in next start.
// pdfPath defaults to the Fernhill sample; a large padded copy exercises direct upload, streaming and the redirect.
// Prints no secrets. Deletes the user, organization, workspace rows and stored files it creates.
import fs from "node:fs";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { chromium } from "@playwright/test";
import { clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";
import { checkSignerIps, logSignerResponse, redactBearerUrls, reportLookFailure } from "./signing-smoke-checks.mjs";
import { assertDevLookTarget } from "./target-pins.mjs";

import path from "node:path";
const [out, base, pdfPath = "public/samples/website-redesign-fernhill.pdf", traceLabel] = process.argv.slice(2);
const pdfName = path.basename(pdfPath);
// A Word upload is converted on the server and shown under its PDF name.
const shownName = pdfName.replace(/\.docx?$/i, ".pdf");
const pdfSize = fs.statSync(pdfPath).size;
const traceCheckbox = Boolean(traceLabel && pdfSize > 1_000_000);
const sk = process.env.CLERK_SECRET_KEY;
const supabaseOrigin = assertDevLookTarget(process.env, base, traceLabel);
const secret = process.env.SUPABASE_SECRET_KEY;
const clerk = (p, method = "GET") => fetch(`https://api.clerk.com/v1${p}`, { method, headers: { Authorization: `Bearer ${sk}` } });
const db = (p, method = "GET") => fetch(`${supabaseOrigin}/rest/v1${p}`, { method, headers: { apikey: secret } });
const signerName = "Zofia Łęcka-Źróbek";
fs.mkdirSync(out, { recursive: true });

let phase = "setup";
async function trace(page) {
  if (!traceLabel) return;
  await page.route(base + "/**", async (route) => {
    const request = route.request();
    const kind = request.isNavigationRequest() ? "html" : request.method() === "POST" ? "action"
      : new URL(request.url()).pathname.endsWith("/pdf") ? "pdf" : "";
    await route.continue(kind && phase !== "setup" ? { headers: {
      ...request.headers(), "x-inwitness-perf": [traceLabel, phase, kind].join("-"),
    } } : {});
  });
}

async function assets(page) {
  return page.evaluate(() => {
    const resources = [...new Map(performance.getEntriesByType("resource")
      .filter((r) => new URL(r.name).origin === location.origin && r.decodedBodySize)
      .map((r) => [r.name, r])).values()];
    const bytes = (matches) => resources.filter(matches).reduce((sum, r) => sum + r.decodedBodySize, 0);
    return {
      fonts: bytes((r) => /\.(?:ttf|woff2)(?:\?|$)/.test(r.name)),
      previewFonts: bytes((r) => /\/fonts\/.*\.(?:ttf|woff2)(?:\?|$)/.test(r.name)),
      js: bytes((r) => r.initiatorType === "script" && r.name.includes("/_next/static/")),
    };
  });
}

async function cleanWorkspace(id) {
  const storage = `${supabaseOrigin}/storage/v1/object`;
  const headers = { apikey: secret, "Content-Type": "application/json" };
  const list = async (prefix) => (await fetch(`${storage}/list/agreement-documents`, { method: "POST", headers, body: JSON.stringify({ prefix, limit: 100 }) })).json();
  const prefixes = [];
  for (const folder of await list(id)) for (const file of await list(`${id}/${folder.name}`)) prefixes.push(`${id}/${folder.name}/${file.name}`);
  if (prefixes.length) await fetch(`${storage}/agreement-documents`, { method: "DELETE", headers, body: JSON.stringify({ prefixes }) });
  await db(`/workspaces?id=eq.${id}`, "DELETE");
  return prefixes.length;
}

async function download(page, control) {
  const [file] = await Promise.all([page.waitForEvent("download"), control.click()]);
  return fs.readFileSync(await file.path());
}

const email = `inwitness-look3-${Date.now()}+clerk_test@example.com`;
await clerkSetup({ dotenv: false, publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, secretKey: sk });
const browser = await chromium.launch();
const errors = [];
try {
  const senderCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "Europe/Warsaw" });
  const page = await senderCtx.newPage();
  await trace(page);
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
  await page.locator("h1").first().waitFor();
  if (traceLabel) console.log("development sender ready");
  await page.waitForTimeout(4000);

  await page.goto(`${base}/agreements/new`);
  if (traceLabel) {
    await page.waitForFunction(() => window.Clerk?.loaded === true && Boolean(window.Clerk.session));
    phase = "upload";
  }
  const uploadAt = Date.now();
  if (traceLabel) console.log("upload started");
  await page.locator("input[type=file]").setInputFiles(pdfPath);
  await page.getByText(shownName, { exact: true }).waitFor({ timeout: 180000 });
  phase = "setup";
  console.log("upload of", pdfSize, "bytes, ms:", Date.now() - uploadAt);
  await page.getByLabel("Title", { exact: true }).fill("Website redesign");
  await page.getByRole("button", { name: "I don't need to sign" }).click();
  await page.getByLabel("Signer name").fill(signerName);
  await page.getByLabel("Signer email").fill(`zofia-${Date.now()}@example.test`);
  await page.getByRole("button", { name: "Add signer" }).click();
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await page.waitForURL(/\/agreements\/new\/fields\?draft=/, { timeout: 30000 });
  const placed = traceLabel ? page.waitForResponse((response) => response.request().headers()["next-action"] &&
    response.request().method() === "POST" && response.url().includes("/fields"), { timeout: 30000 }) : null;
  await page.getByRole("button", { name: "Place it" }).click();
  await page.locator("[data-field-id]").first().waitFor();
  if (traceLabel) {
    await placed;
    if (traceCheckbox) await page.locator(".hb-palette-desktop").getByRole("button", { name: "Checkbox", exact: true }).click();
    phase = "editor";
    await page.locator("[data-field-id]").first().focus();
    const started = Date.now();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.waitForURL(/\/agreements\/new\/review\?draft=/);
    console.log("editor five moves to review, ms:", Date.now() - started);
    phase = "setup";
  } else {
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.waitForURL(/\/agreements\/new\/review\?draft=/);
  }
  await page.getByRole("button", { name: /^Send to / }).click();
  await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/, { timeout: 30000 });
  const agreementUrl = page.url().split("?")[0];
  const sentAt = Date.now();
  await page.getByRole("heading", { name: "Website redesign", level: 1 }).waitFor({ timeout: 30000 });
  console.log("agreement heading after Send, ms:", Date.now() - sentAt);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${out}/look-sent-1280-dark.png` });
  phase = "agreement";
  const reloadAt = Date.now();
  await page.reload();
  await page.getByRole("heading", { name: "Website redesign", level: 1 }).waitFor({ timeout: 30000 });
  console.log("agreement heading after reload, ms:", Date.now() - reloadAt);
  console.log("navigation timing, ms:", JSON.stringify(await page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0];
    return { firstByte: Math.round(n.responseStart), html: Math.round(n.responseEnd), domReady: Math.round(n.domContentLoadedEventEnd) };
  })));
  if (traceLabel) console.log("agreement assets, decoded bytes:", JSON.stringify(await assets(page)));
  phase = "setup";
  console.log("slow requests after the page arrived:", (await page.evaluate(() => performance.getEntriesByType("resource")
    .filter((r) => r.duration > 300).map((r) => ({ kind: r.initiatorType, path: new URL(r.name).pathname,
      start: Math.round(r.startTime), duration: Math.round(r.duration) }))))
    .map((r) => `${r.kind} ${redactBearerUrls(r.path).slice(0, 40)} start ${r.start} took ${r.duration}`).join(" | "));
  const serverHtml = await (await page.request.get(agreementUrl)).text();
  console.log("server HTML already holds the title:", serverHtml.includes(">Website redesign<"));
  console.log("sender activity times:", (await page.locator("text=/\\d{1,2} \\w{3} 2026, \\d{2}:\\d{2} \\S+/").allInnerTexts()).slice(0, 3).join(" | "));

  await page.goto(`${base}/dev/mailbox`);
  const link = await page.getByRole("link", { name: "Open signing link" }).first().getAttribute("href");

  // The signer forges both client-IP headers; the recorded IP must be neither (documentation range, RFC 5737).
  const forged = ["203.0.113.9", "203.0.113.10"];
  const signerCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light", timezoneId: "America/New_York", acceptDownloads: true });
  // Only on the app's own POSTs (consent and signing): a navigation's headers follow its redirect to
  // Clerk's handshake, and Clerk's Cloudflare refuses a client-sent CF-Connecting-IP with a 403.
  await signerCtx.route(base + "/**", (route) => route.continue(route.request().method() !== "POST" ? {} : {
    headers: { ...route.request().headers(), "cf-connecting-ip": forged[0], "x-real-ip": forged[1] } }));
  const phone = await signerCtx.newPage();
  await trace(phone);
  phone.on("console", (m) => m.type() === "error" && errors.push("signer: " + redactBearerUrls(m.text()).slice(0, 160)));
  phone.on("response", logSignerResponse);
  const linkAt = Date.now();
  phase = "sign";
  await phone.goto(link);
  await phone.getByRole("heading", { name: "Agree to sign electronically" }).waitFor({ timeout: 30000 });
  console.log("signing link to consent heading, ms:", Date.now() - linkAt);
  await phone.getByRole("checkbox", { name: "I agree" }).waitFor({ state: "visible", timeout: 120000 });
  console.log("signing link to a usable consent box, ms:", Date.now() - linkAt);
  if (traceLabel) console.log("consent assets, decoded bytes:", JSON.stringify(await assets(phone)));
  await phone.getByText("What this means", { exact: true }).click();
  console.log("consent line shown:", await phone.getByText("Inwitness records when you open, agree and sign, with your IP address and device.").isVisible());
  await phone.waitForTimeout(2500);
  await phone.screenshot({ path: `${out}/look-consent-390-light.png` });
  phase = "consent";
  await phone.getByRole("checkbox", { name: "I agree" }).check();
  const consentAt = Date.now();
  await phone.getByRole("button", { name: "Continue" }).click();
  await phone.getByRole("button", { name: "Finish", exact: true }).waitFor();
  console.log("Continue to signing, ms:", Date.now() - consentAt);
  await phone.getByRole("button", { name: /^Next field|^Start|^Sign/ }).first().click().catch(() => undefined);
  const adopt = phone.getByRole("dialog", { name: "Adopt your signature" });
  await adopt.waitFor({ timeout: 15000 });
  await phone.waitForTimeout(1500);
  await phone.screenshot({ path: `${out}/look-adopt-390-light.png` });
  phase = "style";
  await adopt.getByRole("button", { name: "Adopt and sign" }).click();
  await adopt.waitFor({ state: "hidden" });
  if (traceLabel) {
    await phone.locator(".hb-signature-stamp").first().waitFor({ state: "attached", timeout: 15000 });
    console.log("signing assets after adopting, decoded bytes:", JSON.stringify(await assets(phone)));
  }
  if (traceCheckbox) {
    phase = "field";
    const toggle = phone.locator("button.hb-fbox[aria-pressed=false]").first();
    const editAt = Date.now();
    const saved = phone.waitForResponse((response) => response.request().headers()["next-action"] &&
      response.request().method() === "POST");
    await toggle.click();
    await phone.locator("button.hb-fbox[aria-pressed=true]").first().waitFor();
    console.log("checkbox edit to checked, ms:", Date.now() - editAt);
    await saved;
    console.log("checkbox edit to save response, ms:", Date.now() - editAt);
  }
  phase = "finish";
  const finishAt = Date.now();
  await phone.getByRole("button", { name: "Finish", exact: true }).click();
  await phone.getByRole("heading", { name: "Done. Everyone has signed." }).waitFor({ timeout: 90000 });
  console.log("Finish to the Done screen, ms:", Date.now() - finishAt);
  phase = "setup";
  await phone.waitForTimeout(1500);
  await phone.screenshot({ path: `${out}/look-done-390-light.png` });
  console.log("signer done screen times:", (await phone.locator("text=/\\d{2}:\\d{2} \\S+/").allInnerTexts()).slice(0, 2).join(" | "));
  const redirects = [];
  phone.on("response", (r) => { if (r.status() === 302 && /\/download\/|\/api\//.test(new URL(r.url()).pathname)) redirects.push(new URL(r.headers().location ?? "", base).host); });
  const fromDone = await download(phone, phone.getByRole("link", { name: "Signed PDF", exact: true })
    .or(phone.getByRole("button", { name: "Download the signed PDF", exact: true })));
  console.log("download redirected to:", redirects.join(", ") || "none (streamed)");

  await page.goto(agreementUrl);
  await page.locator(".hb-pdf-canvas-wrap canvas").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${out}/look-completed-1280-dark.png` });
  await page.locator(".hb-pdf-canvas-wrap canvas").first().evaluate((c) => window.scrollBy(0, c.getBoundingClientRect().bottom - innerHeight + 20));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/look-completed-stamp-1280-dark.png` });
  console.log("completed line:", (await page.getByText(/^Completed /).first().innerText().catch(() => "not found")).trim());
  const more = page.getByText("More", { exact: true });
  if (await more.isVisible()) await more.click();
  const fromAgreement = await download(page, page.getByRole("link", { name: "Signed PDF", exact: true })
    .or(page.getByRole("button", { name: "Download signed PDF", exact: true })));
  const hash = (b) => createHash("sha256").update(b).digest("hex").slice(0, 16);
  console.log("signed PDF sha256 done/agreement:", hash(fromDone), hash(fromAgreement), "same:", hash(fromDone) === hash(fromAgreement));
  const text = fromDone.toString("latin1");
  // Font names usually sit inside compressed object streams.
  const inflated = [...text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((m) => {
    try { return zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { return ""; }
  }).join("");
  console.log("PDF names Allura font:", /Allura/.test(text + inflated), "bytes:", fromDone.length);
  fs.writeFileSync(`${out}/look-signed.pdf`, fromDone);
  // P2 proof files: the certificate from both sides, and the one-PDF twice (made once, same bytes).
  await page.keyboard.press("Escape");
  const fileLink = (p, name) => p.getByRole("link", { name, exact: true }).first();
  const certificate = await download(page, fileLink(page, "Certificate only"));
  const combined = await download(page, fileLink(page, "Agreement and certificate (one PDF)"));
  const combinedAgain = await download(page, fileLink(page, "Agreement and certificate (one PDF)"));
  const certificateFromDone = await download(phone, fileLink(phone, "Certificate only"));
  console.log("certificate sha256 done/agreement same:", hash(certificate) === hash(certificateFromDone), "bytes:", certificate.length);
  console.log("one PDF same bytes twice:", hash(combined) === hash(combinedAgain), "bytes:", combined.length);
  fs.writeFileSync(`${out}/look-certificate.pdf`, certificate);
  fs.writeFileSync(`${out}/look-combined.pdf`, combined);
  console.log("signed PDF full sha256:", createHash("sha256").update(fromDone).digest("hex"));
  const events = await (await db(`/agreement_events?select=kind,ip&agreement_id=eq.${agreementUrl.split("/").at(-1)}`)).json();
  checkSignerIps(events, forged);
  await senderCtx.close();
  await signerCtx.close();
} catch (error) {
  if (traceLabel) {
    for (const [index, context] of browser.contexts().entries()) {
      await context.pages()[0]?.screenshot({ path: `${out}/failure-${index}.png`, timeout: 5000 }).catch(() => undefined);
    }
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
