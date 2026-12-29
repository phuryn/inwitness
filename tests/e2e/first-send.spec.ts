import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect as playwrightExpect, test, type Locator, type Page } from "@playwright/test";
import { setupClerkTestingToken } from "@clerk/testing/playwright";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readStoredSeal } from "@/lib/pdf/seal";
import { e2eDrainBearer, e2eScheduleBearer, e2eWebhookSecret } from "./schedule-fixtures";
import { formatDate, formatDateTime, t } from "@/i18n";
import { isPlausibleSignerToken, SIGNER_TOKEN_BYTES } from "@/lib/auth/signer-token";
import { assertPinnedSupabaseHost } from "../../scripts/target-pins.mjs";
import { captureBrandMenu, productLogo } from "./brand-menu";
import { expectPhoneField, simulateSigningKeyboard } from "./signing-sheet";
import { pageFixture } from "../fixtures/pdf-pages";

// Wait for development reads and actions to settle. The title paint checks keep their own ceilings.
const expect = playwrightExpect.configure({ timeout: 15_000 });
const title = "Website redesign agreement";
const copyRecipient = "bookkeeper@example.test";
const zone = /\bCES?T\b/;

async function clickRowAt(page: Page, point: Locator, options?: { button?: "middle"; newTab?: boolean }) {
  await point.scrollIntoViewIfNeeded();
  const box = await point.boundingBox();
  expect(box).not.toBeNull();
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  if (options?.newTab) await page.keyboard.down(modifier);
  try {
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, { button: options?.button });
  } finally {
    if (options?.newTab) await page.keyboard.up(modifier);
  }
}

async function openMore(page: Page, item: string) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  return page.getByRole("menu", { name: "More", exact: true }).getByRole("menuitem", { name: item, exact: true });
}

function clerk(path: string, method = "GET", data?: object) {
  return fetch(`https://api.clerk.com/v1${path}`, {
    method, headers: {
      Authorization: `Bearer ${process.env.CLERK_SECRET_KEY}`,
      ...(data ? { "Content-Type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
}

function devSupabaseOrigin() {
  return assertPinnedSupabaseHost(process.env, "DEV_SUPABASE_HOST", "browser tests");
}

function database(path: string, method = "GET", data?: object) {
  return fetch(`${devSupabaseOrigin()}/rest/v1${path}`, {
    method,
    headers: {
      apikey: process.env.SUPABASE_SECRET_KEY!,
      ...(data ? { "content-type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
}

async function clerkUser(email: string): Promise<{ id: string } | undefined> {
  const response = await clerk(`/users?email_address=${encodeURIComponent(email)}`);
  expect(response.status, "Lookup of the disposable Clerk user").toBe(200);
  return (await response.json())[0];
}

async function memberships(user: { id: string }): Promise<{ organization: { id: string }; role: string }[]> {
  const response = await clerk(`/users/${user.id}/organization_memberships`);
  expect(response.status, "Lookup of the disposable organization").toBe(200);
  return (await response.json()).data;
}

async function workspaces(organizationId: string): Promise<{ id: string }[]> {
  const response = await database(`/workspaces?clerk_org_id=eq.${organizationId}&select=id`);
  expect(response.status, "Lookup of the disposable workspace").toBe(200);
  return response.json();
}

async function cleanWorkspaceFiles(id: string) {
  const storage = "agreement-documents";
  const base = `${devSupabaseOrigin()}/storage/v1/object`;
  const headers = { apikey: process.env.SUPABASE_SECRET_KEY!, "Content-Type": "application/json" };
  async function list(prefix: string): Promise<{ name: string; id: string | null }[]> {
    const response = await fetch(`${base}/list/${storage}`, {
      method: "POST", headers, body: JSON.stringify({ prefix, limit: 100 }),
    });
    expect(response.status, "Listing test-owned PDF files").toBe(200);
    return response.json();
  }
  const directories = [id];
  const prefixes: string[] = [];
  while (directories.length) {
    const directory = directories.pop()!;
    const entries = await list(directory);
    for (const entry of entries) {
      const path = `${directory}/${entry.name}`;
      if (entry.id) prefixes.push(path);
      else directories.push(path);
    }
  }
  if (prefixes.length) {
    const removed = await fetch(`${base}/${storage}`, {
      method: "DELETE", headers, body: JSON.stringify({ prefixes }),
    });
    expect(removed.status, "Deleting test-owned PDF files").toBe(200);
  }
}

async function cleanWorkspaceRows(id: string) {
  const removed = await database(`/workspaces?id=eq.${id}`, "DELETE");
  expect(removed.status, "Deleting the disposable workspace").toBe(204);
}

async function cleanTeamWorkspaceRows(id: string, organizationId: string, userId: string, email: string) {
  await promisify(execFile)(process.execPath, ["tests/e2e/clean-team-fixture.mjs", id, organizationId, userId, email], {
    windowsHide: true,
  });
}

async function cleanup(email: string, cleanRows: (id: string, orgId: string, userId: string, email: string) => Promise<void> = cleanWorkspaceRows) {
  const user = await clerkUser(email);
  if (!user) return;
  for (const { organization, role } of await memberships(user)) {
    if (role !== "org:admin") continue;
    for (const workspace of await workspaces(organization.id)) {
      await cleanWorkspaceFiles(workspace.id);
      await cleanRows(workspace.id, organization.id, user.id, email);
    }
    const deleted = await clerk(`/organizations/${organization.id}`, "DELETE");
    expect(deleted.ok, "Deleting the disposable organization").toBe(true);
  }
  const deleted = await clerk(`/users/${user.id}`, "DELETE");
  expect(deleted.ok, "Deleting the disposable Clerk user").toBe(true);
}

const pdfDiagnostics = new WeakMap<Page, { requests: string[]; errors: string[] }>();

function pdfRequestKind(url: string) {
  const { pathname } = new URL(url);
  if (pathname.startsWith("/pdf-worker/")) return "PDF worker";
  if (pathname.startsWith("/sign/") && pathname.endsWith("/pdf")) return "personal signing PDF";
  if (pathname.endsWith("/signing-pdf")) return "member signing PDF";
}

function monitorBrowser(page: Page) {
  const started = performance.now();
  let cspErrors = 0;
  let hydrationErrors = 0;
  const signedOutActions: { path: string; action: string; elapsedMs: number }[] = [];
  const requests: string[] = [];
  const errors: string[] = [];
  pdfDiagnostics.set(page, { requests, errors });
  page.on("console", (message) => {
    const text = message.text();
    if (/content security policy|violates the following.*directive|csp violation/i.test(text)) cspErrors += 1;
    if (/hydration failed|hydration mismatch|server rendered HTML|Minified React error #4(?:18|23|25)/i.test(text)) hydrationErrors += 1;
    if (text.startsWith("[inwitness:pdf] ")) {
      errors.push(text.replace(/(?:https?:\/\/|\/sign\/|\/download\/)\S+/g, "[redacted URL]"));
    }
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    const pdf = pdfRequestKind(response.url());
    if (pdf) {
      const { "content-type": type, "x-clerk-auth-status": session } = response.headers();
      requests.push(`${pdf}: ${response.status()} ${type ?? ""} ${session ?? ""}`.trim());
      void response.finished().then((error) => {
        requests.push(`${pdf}: ${error ? "response body interrupted" : "response body received"}`);
      }).catch(() => undefined);
      if (pdf !== "PDF worker" && response.status() === 200) {
        void response.body().then((body) => {
          requests.push(`${pdf}: ${body.byteLength} bytes`);
        }).catch(() => undefined);
      }
    }
    const action = response.request().headers()["next-action"];
    if (path.startsWith("/agreements") && action && response.headers()["x-clerk-auth-status"] === "signed-out") {
      signedOutActions.push({ path, action, elapsedMs: Math.round(performance.now() - started) });
    }
  });
  page.on("requestfailed", (request) => {
    const pdf = pdfRequestKind(request.url());
    if (pdf) requests.push(`${pdf}: ${request.failure()?.errorText ?? "request failed"}`);
  });
  return () => {
    expect(cspErrors, "Console CSP errors").toBe(0);
    expect(hydrationErrors, "Console hydration errors").toBe(0);
    expect(signedOutActions, "Signed-out Server Actions").toEqual([]);
  };
}

async function ready(page: Page) {
  await page.waitForFunction(() => window.Clerk?.loaded === true, null, { timeout: 30_000 });
}

async function expectSignIn(page: Page, path: string, screen?: string) {
  await page.goto(path);
  await expect(page).toHaveURL((url) => url.pathname === "/sign-in" && url.searchParams.get("redirect_url") === path);
  await expect(page.locator(".cl-formFieldInput__identifier")).toBeVisible();
  if (screen) await capture(page, screen);
}

async function expectNotFound(page: Page, path: string) {
  const result = await page.goto(path);
  expect(result?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "404", exact: true })).toBeVisible();
}

async function headingPaint(heading: Locator, start: number, ceiling: number) {
  await expect(heading).toBeVisible({ timeout: ceiling });
  // Give Chromium a paint opportunity after the heading has visible geometry.
  await heading.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  return Math.round(performance.now() - start);
}

async function enterTestVerificationCode(page: Page) {
  const otp = page.locator("input[autocomplete=one-time-code]").first();
  await otp.waitFor({ timeout: 30_000 });
  await otp.focus();
  await page.keyboard.type(process.env.TEST_VERIFICATION_CODE!, { delay: 80 });
}

async function signup(page: Page, email: string, source?: string) {
  const password = `Pw-${randomUUID()}!-Q`;
  await setupClerkTestingToken({ page });
  const response = await page.goto(source ? `/sign-up?utm_source=${source}` : "/sign-up");
  expect(Boolean(response && /'nonce-/.test(response.headers()["content-security-policy"] ?? ""))).toBe(true);
  await ready(page);
  await page.locator(".cl-formFieldInput__firstName").fill("Bea");
  await page.locator(".cl-formFieldInput__lastName").fill("Tester");
  await page.locator("input[name=emailAddress]").fill(email);
  await page.locator("input[name=password]").fill(password);
  await page.locator(".cl-formButtonPrimary").first().click();
  await enterTestVerificationCode(page);
  await page.waitForURL((url) => url.pathname === "/agreements" && url.searchParams.get("signup_source") === (source ?? null), { timeout: 40_000 });
  await ready(page);
  return password;
}

async function signIn(page: Page, email: string, password: string) {
  await page.evaluate(() => window.Clerk.signOut());
  await page.waitForURL((url) => url.pathname === "/");
  await signInWithPassword(page, email, password);
}

async function signInWithPassword(page: Page, email: string, password: string) {
  await page.goto("/sign-in");
  await ready(page);
  await page.locator(".cl-formFieldInput__identifier").fill(email);
  await page.locator(".cl-formButtonPrimary").first().click();
  await page.locator(".cl-formFieldInput__password").fill(password);
  await page.locator(".cl-formButtonPrimary").first().click();
  await page.waitForURL(/\/(agreements|sign-in\/client-trust)$/, { timeout: 30_000 });
  if (new URL(page.url()).pathname === "/sign-in/client-trust") await enterTestVerificationCode(page);
  await page.waitForURL(/\/agreements$/, { timeout: 30_000 });
  await ready(page);
}

async function capturePaintedEditor(page: Page, path: string) {
  const surface = page.locator(".hb-editor-canvas .hb-pdf-canvas-wrap");
  const canvas = surface.locator("canvas");
  const field = page.locator(".hb-editor-canvas [data-field-id]");
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((element) => {
    const stage = element.closest(".hb-pdf-stage")!;
    const style = getComputedStyle(stage);
    const available = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return Math.abs(element.getBoundingClientRect().width - Math.min(available, 595.28));
  }), { message: "PDF fitted to the current viewport" }).toBeLessThan(3);
  await expect(surface.locator(".hb-pdf-status")).toBeHidden({ timeout: 25_000 });
  const [paper, placement] = await Promise.all([canvas.boundingBox(), field.boundingBox()]);
  expect(paper).not.toBeNull();
  expect(placement).not.toBeNull();
  expect(placement!.x).toBeGreaterThanOrEqual(paper!.x);
  expect(placement!.y).toBeGreaterThanOrEqual(paper!.y);
  expect(placement!.x + placement!.width).toBeLessThanOrEqual(paper!.x + paper!.width + 1);
  expect(placement!.y + placement!.height).toBeLessThanOrEqual(paper!.y + paper!.height + 1);
  expect(placement!.width / paper!.width).toBeCloseTo(196 / 595.28, 2);
  const fieldFill = await field.evaluate((element) => getComputedStyle(element).backgroundColor);
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));

  // The fixture has printed text near the top of page 2. Check the browser's
  // saved full-page capture for that text and for the selected field's fill.
  const screenshot = await page.screenshot({ path, fullPage: true, scale: "css", animations: "disabled" });
  const pixels = await page.evaluate(async ({ png, paper, placement, fieldFill, scroll }) => {
    const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    try {
      const sample = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = sample.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(
        Math.ceil(paper.x + scroll.x + 2),
        Math.ceil(paper.y + scroll.y + 2),
        Math.floor(paper.width - 4),
        Math.floor(paper.height / 4 - 4),
      );
      let ink = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        if (data[offset] < 120 && data[offset + 1] < 120 && data[offset + 2] < 120) ink += 1;
      }

      const field = context.getImageData(
        Math.ceil(placement.x + scroll.x + 4),
        Math.ceil(placement.y + scroll.y + 4),
        Math.floor(placement.width - 8),
        Math.floor(placement.height - 8),
      ).data;
      const [red, green, blue] = fieldFill.match(/\d+/g)!.map(Number);
      let sameFill = 0;
      for (let offset = 0; offset < field.length; offset += 4) {
        if (field[offset] === red && field[offset + 1] === green && field[offset + 2] === blue) sameFill += 1;
      }
      return { ink, fillFraction: sameFill / (field.length / 4) };
    } finally {
      bitmap.close();
    }
  }, { png: screenshot.toString("base64"), paper: paper!, placement: placement!, fieldFill, scroll });
  expect(pixels.ink, "Visible printed text in the PDF header area").toBeGreaterThan(20);
  expect(pixels.fillFraction, "The field is painted at its measured position").toBeGreaterThan(0.5);
}

async function capture(page: Page, screen: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  if (screen === "02-fields") await capturePaintedEditor(page, test.info().outputPath(`${screen}-full.png`));
  await page.screenshot({ path: test.info().outputPath(`${screen}.png`), animations: "disabled", scale: "css" });
}

async function captureProofScreen(page: Page, screen: string) {
  const size = page.viewportSize()!;
  const preferred = test.info().project.name === "390-light" ? "light" : "dark";
  const directory = process.env.P2S3_ARTIFACTS;
  if (directory) await mkdir(directory, { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width + 1);
    const file = `${screen}-${size.width}-${colorScheme}.png`;
    await page.screenshot({
      path: directory ? join(directory, file) : test.info().outputPath(file), animations: "disabled", scale: "css", fullPage: true,
    });
  }
  await page.emulateMedia({ colorScheme: preferred });
}

async function captureSealedPage(page: Page) {
  if (page.viewportSize()?.width !== 1280) return;
  const canvas = page.locator(".hb-pdf-canvas-wrap canvas").first();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await paintedPdf(page);
    await expect.poll(async () => Math.abs((await canvas.boundingBox())!.width - 595.28)).toBeLessThan(2);
    const name = `agreement-signed-page-100-${colorScheme}.png`;
    const output = process.env.P2S3_ARTIFACTS;
    const path = output ? join(output, name) : test.info().outputPath(name);
    await canvas.screenshot({ path, animations: "disabled", scale: "css" });
  }
  await page.emulateMedia({ colorScheme: "dark" });
}

async function paintedPdf(page: Page, preview = page.locator(".hb-pdf-canvas-wrap").first()) {
  try {
    await expect(preview).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
  } catch (error) {
    const diagnostics = pdfDiagnostics.get(page);
    if (!diagnostics) throw error;
    const status = await preview.locator(".hb-pdf-status").textContent({ timeout: 1_000 }).catch(() => null);
    throw new Error(`The PDF preview did not render. Preview status: ${status ?? "unavailable"}. PDF errors: ${diagnostics.errors.join(", ") || "none"}. Signing PDF and worker responses: ${diagnostics.requests.join(", ") || "none"}.`, { cause: error });
  }
  const canvas = preview.locator("canvas");
  await expect(canvas).toBeVisible({ timeout: 25_000 });
  await expect(async () => {
    const metrics = await canvas.evaluate((element: HTMLCanvasElement) => {
      const { left, right } = element.getBoundingClientRect();
      const { data } = element.getContext("2d")!.getImageData(0, 0, element.width, element.height);
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] && data[i] < 120 && data[i + 1] < 120 && data[i + 2] < 120) ink += 1;
      }
      return { left, right, viewport: innerWidth, ink };
    });
    expect(metrics.left, "The PDF canvas fits at the left edge").toBeGreaterThanOrEqual(0);
    expect(metrics.right, "The PDF canvas fits at the right edge").toBeLessThanOrEqual(metrics.viewport + 1);
    expect(metrics.ink, "The fitted PDF canvas contains printed ink").toBeGreaterThan(20);
  }).toPass({ timeout: 25_000 });
}

async function previewLegacyPdf(page: Page) {
  const draftId = new URL(page.url()).searchParams.get("draft")!;
  const draftPath = `/agreements?id=eq.${draftId}`;
  const response = await database(draftPath + "&select=workspace_id,sender_id");
  expect(response.status, "Read the disposable draft's workspace and sender").toBe(200);
  const [draft] = await response.json() as { workspace_id: string; sender_id: string }[];

  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage();
  sheet.drawText("Legacy PDF preview");
  sheet.node.addContentStream(pdf.context.register(pdf.context.stream(new Uint8Array(20_100_000).fill(32))));
  const payload = new Uint8Array(await pdf.save());
  expect(payload.byteLength).toBeGreaterThan(20_000_000);
  expect(payload.byteLength).toBeLessThan(25_000_000);
  const documentId = randomUUID();
  const filename = "Łódź legacy contract.pdf";
  const path = `${draft.workspace_id}/${documentId}/frozen.pdf`;
  const storageOrigin = devSupabaseOrigin();
  const stored = await fetch(`${storageOrigin}/storage/v1/object/agreement-documents/${path}`, {
    method: "POST",
    headers: { apikey: process.env.SUPABASE_SECRET_KEY!, "content-type": "application/pdf" },
    body: payload,
  });
  expect(stored.ok, "Seed the legacy test PDF in private Storage").toBe(true);
  const recorded = await database("/documents", "POST", {
    id: documentId, workspace_id: draft.workspace_id, uploaded_by: draft.sender_id,
    file_name: filename, page_count: 1, byte_size: payload.byteLength,
    sha256: createHash("sha256").update(payload).digest("hex"),
  });
  expect(recorded.status, "Seed the legacy document row").toBe(201);
  const assigned = await database(draftPath, "PATCH", { document_id: documentId });
  expect(assigned.status, "Preview the legacy document in the test draft").toBe(204);
  const [result] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/documents/" + documentId),
    page.reload(),
  ]);
  expect(result.status()).toBe(302);
  const location = new URL((await result.headerValue("location"))!);
  expect(location.origin).toBe(storageOrigin);
  expect(location.searchParams.get("download")).toBe(filename);
  await paintedPdf(page);
}

async function addField(page: Page, label: string) {
  const palette = page.locator("details.hb-palette-mobile");
  if (await palette.isVisible() && (await palette.getAttribute("open")) === null) await palette.locator("summary").click();
  await page.getByRole("button", { name: label, exact: true }).click();
}

async function paintedSignature(page: Page, agreementRoute: string) {
  const agreement = agreementRoute.split("/").at(-1);
  const response = await database("/agreement_fields?agreement_id=eq." + agreement + "&type=eq.signature&select=x,y,width,height,page");
  expect(response.status, "Reading the test agreement's placed signature field").toBe(200);
  const fields: { x: number; y: number; width: number; height: number; page: number }[] = await response.json();
  const signature = fields.find((field) => field.page === 2)!;
  expect(signature).toBeDefined();
  const canvas = page.getByRole("img", { name: "PDF page 2", exact: true }).locator("canvas");
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement, rect) => {
    const xScale = element.width / 595.28;
    const yScale = element.height / 841.89;
    const { data } = element.getContext("2d")!.getImageData(
      Math.ceil(rect.x * xScale), Math.ceil((841.89 - rect.y - rect.height) * yScale),
      Math.floor(rect.width * xScale), Math.floor((rect.height - 11) * yScale),
    );
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] && data[i] < 120 && data[i + 1] < 120 && data[i + 2] < 120) ink += 1;
    }
    return ink / (xScale * yScale);
  }, signature), { message: "The stored PDF visibly paints the signature above its audit mark" }).toBeGreaterThan(20);
}

async function consent(page: Page) {
  await expect(page.getByRole("heading", { name: "Agree to sign electronically" })).toBeVisible();
  await paintedPdf(page);
  await page.getByRole("checkbox", { name: "I agree" }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator(".hb-bottombar").getByRole("button", { name: /^Next ·|^Finish$/u })).toBeVisible();
}

const adoptionDialog = (page: Page) => page.getByRole("dialog", { name: "Adopt your signature" });

async function confirmTyped(page: Page) {
  const dialog = adoptionDialog(page);
  await dialog.getByRole("tab", { name: "Type" }).click();
  await dialog.getByRole("button", { name: "Adopt and sign" }).click();
  await expect(dialog).toBeHidden();
}

async function drawOnPad(page: Page, name: string, touch = false) {
  const pad = adoptionDialog(page).getByRole("img", { name, exact: true });
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  const signature = [[0.10, 0.62], [0.26, 0.27], [0.17, 0.66], [0.43, 0.37],
    [0.32, 0.67], [0.54, 0.63], [0.69, 0.45], [0.72, 0.63], [0.90, 0.51]];
  const initials = [[0.18, 0.69], [0.36, 0.26], [0.48, 0.72], [0.35, 0.54], [0.75, 0.40], [0.83, 0.72]];
  const points = (name.startsWith("Initials") ? initials : signature).map(([x, y]) => ({
    x: Math.round(box.x + x * box.width), y: Math.round(box.y + y * box.height),
  }));
  const [first, ...others] = points;
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      expect(await pad.evaluate((element) => getComputedStyle(element).touchAction)).toBe("none");
      await expect(adoptionDialog(page).locator(".hb-adopt-pad-controls").first()).toContainText("Draw with your finger.");
      const before = await pad.boundingBox();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
      for (const point of others) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      expect(await pad.boundingBox()).toEqual(before);
    } finally {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp.detach();
    }
  } else {
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    for (const point of others) await page.mouse.move(point.x, point.y, { steps: 5 });
    await page.mouse.up();
  }
  await expect(pad.locator("path")).toHaveAttribute("d", /^M.+[QL]/u);
}

async function assertDrawnPdf(pdfPath: string, marks: { strokes: number[][][] }[], screen: string, singlePage?: number) {
  const bytes = await readFile(pdfPath);
  const pdf = await PDFDocument.load(bytes);
  const decode = (stream: PDFRawStream) => Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
  const operators = (page: ReturnType<typeof pdf.getPage>) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray
      ? contents.asArray().map((ref) => pdf.context.lookup(ref)) : [contents];
    const content = streams.filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream).map(decode).join("\n");
    const resources = page.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    return [...content.matchAll(/\/(\S+) Do\b/g)].flatMap(([, name]) => {
      const reference = resources?.get(PDFName.of(name));
      const form = reference && pdf.context.lookup(reference);
      return form instanceof PDFRawStream && form.dict.get(PDFName.of("Subtype")) === PDFName.of("Form") ? [decode(form)] : [];
    }).join("\n");
  };
  const pageIndex = singlePage ?? pdf.getPages().findIndex((page) => pageHasMarks(operators(page)));
  function pageHasMarks(content: string) {
    return marks.every(({ strokes }) => {
      const vectors = strokes.map(([first, ...rest]) => `${first.join(" ")} m\n${(rest.length ? rest : [first])
        .map((point) => `${point.join(" ")} l`).join("\n")}`).join("\n");
      return content.includes(`${vectors}\nS`);
    });
  }
  expect(pageIndex, "Page containing the stored signature and initials vectors").toBeGreaterThanOrEqual(0);
  expect(pageHasMarks(operators(pdf.getPage(pageIndex)))).toBe(true);
  const task = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const loaded = await task.promise;
    const page = await loaded.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: 150 / 72 });
    const surface = (loaded.canvasFactory as { create(w: number, h: number): {
      canvas: { toBuffer(type: "image/png"): Buffer }; context: CanvasRenderingContext2D;
    } }).create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas: null, canvasContext: surface.context, viewport }).promise;
    await writeFile(join(process.env.S1B2_CAPTURE_DIR ?? test.info().outputDir, `${screen}-${test.info().project.name}.png`),
      surface.canvas.toBuffer("image/png"));
    const { items } = await page.getTextContent();
    return items.flatMap((item) => "str" in item ? [item.str] : []).join(" ");
  } finally { await task.destroy(); }
}

async function digestDownload(page: Page, control: Locator, sealed = false, output?: string) {
  const [download] = await Promise.all([page.waitForEvent("download"), control.click()]);
  if (output) await download.saveAs(output);
  const path = await download.path();
  const bytes = await readFile(path);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  if (sealed) expect(await readStoredSeal(bytes)).toMatchObject({ source: "tsa" });
  return createHash("sha256").update(bytes).digest("hex");
}

async function digestMailboxDownload(page: Page, card: Locator, label: string, url: URL, sealed = false) {
  const control = card.getByRole("link", { name: label, exact: true });
  if (url.origin === new URL(page.url()).origin) {
    expect(await control.getAttribute("href") === url.href, "The mailbox button uses the receipt's grant").toBe(true);
    return digestDownload(page, control, sealed);
  }

  // A deployed development drain sharing the test database may deliver the receipt.
  // The mailbox hides its remote links. Exercise the same persisted grant against localhost.
  await expect(control).toHaveCount(0);
  const response = await page.request.get(url.pathname + url.search);
  expect(response.status(), "The completion receipt's unauthenticated file grant").toBe(200);
  const bytes = await response.body();
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  if (sealed) expect(await readStoredSeal(bytes)).toMatchObject({ source: "tsa" });
  return createHash("sha256").update(bytes).digest("hex");
}

function completionGrant(value: string, file?: "signed" | "certificate") {
  const url = new URL(value);
  const allowedOrigins = ["http://localhost:3000"];
  if (process.env.E2E_DEV_ORIGIN?.trim()) {
    allowedOrigins.push(new URL(process.env.E2E_DEV_ORIGIN.trim()).origin);
  }
  expect(allowedOrigins,
    "The receipt was delivered by a development worker").toContain(url.origin);
  expect(/^\/download\/[\w-]+$/.test(url.pathname) && isPlausibleSignerToken(url.pathname.split("/").at(-1)!),
    "The completion receipt contains a valid grant path").toBe(true);
  expect(url.search).toBe(file ? `?file=${file}` : "");
  return url;
}

test("j-first-send and j-phone: sends, signs and serves one canonical PDF across the permission boundary", async ({ page, browser }) => {
  test.setTimeout(330_000);
  const unique = randomUUID().slice(0, 12);
  const email = `inwitness-b2-${unique}+clerk_test@example.com`;
  const stranger = `inwitness-b2-other-${unique}+clerk_test@example.com`;
  const recipient = "ada.reader@example.test";
  const assertBrowser = monitorBrowser(page);
  const documentResponses: number[] = [];
  page.on("response", (response) => {
    if (response.request().method() === "GET" && new URL(response.url()).pathname.startsWith("/api/documents/")) {
      documentResponses.push(response.status());
    }
  });
  const other = await browser.newContext({
    baseURL: "http://localhost:3000", viewport: page.viewportSize()!, timezoneId: "America/New_York",
    colorScheme: test.info().project.name === "390-light" ? "light" : "dark",
  });
  const warn = console.warn;
  console.warn = (message?: unknown, ...args: unknown[]) => {
    if (typeof message === "string" && message.startsWith("[Clerk Testing]")) {
      warn("A Clerk testing request failed.");
    } else {
      warn(message, ...args);
    }
  };
  try {
    await page.goto("/");
    await capture(page, "00-front-door");
    await signup(page, email, "fixture-newsletter");
    await expect(page.getByRole("button", { name: "Send a sample to yourself" })).toBeVisible();
    if (test.info().project.name === "390-light") await page.getByRole("button", { name: "Open navigation menu" }).click();
    const rename = page.getByRole("button", { name: "Rename the organization" }).filter({ visible: true });
    await expect(rename).toBeVisible();
    if (test.info().project.name === "390-light") await page.getByRole("button", { name: "Close navigation menu" }).click();
    await capture(page, "00b-first-run-admin");
    await captureBrandMenu(page, "app");
    let releaseList!: () => void;
    const holdList = new Promise<void>((resolve) => { releaseList = resolve; });
    await page.route("**/api/agreements", async (route) => {
      await holdList;
      await route.continue();
    });
    try {
      await page.reload({ waitUntil: "commit" });
      await expect(page.getByRole("main").getByRole("status")).toHaveText("Loading…");
      await capture(page, "00c-agreements-loading");
    } finally {
      releaseList();
      await page.unroute("**/api/agreements");
    }
    await page.goto("/agreements/new");
    await ready(page);
    await expect(page.getByRole("heading", { name: "New agreement" })).toBeVisible();
    const uploadHelp = page.getByText("PDF or Word, up to 18 MB.", { exact: true });
    await expect(uploadHelp).toBeVisible();
    await uploadHelp.scrollIntoViewIfNeeded();
    await capture(page, "01-upload-limit");
    await page.locator("input[type=file]").setInputFiles({
      name: "unconverted.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("The converter is intentionally unset."),
    });
    await expect(page.getByRole("alert").filter({ hasText: "Word conversion is unavailable. Upload a PDF instead." })).toBeVisible();
    if (test.info().project.name === "390-light") {
      const tooManyPages = await PDFDocument.create();
      for (let index = 0; index < 501; index++) tooManyPages.addPage();
      await page.locator("input[type=file]").setInputFiles({
        name: "too-many-pages.pdf", mimeType: "application/pdf", buffer: Buffer.from(await tooManyPages.save()),
      });
      await expect(page.getByRole("alert").filter({ hasText: "Choose a PDF with 500 pages or fewer." })).toBeVisible();
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage();
      const contents = pdf.context.stream(new Uint8Array(5_400_000).fill(32));
      sheet.node.addContentStream(pdf.context.register(contents));
      const payload = Buffer.from(await pdf.save());
      expect(payload.byteLength).toBeGreaterThan(5_000_000);
      expect(payload.byteLength).toBeLessThan(6_000_000);
      const stored = page.waitForResponse((response) =>
        response.request().method() === "POST" && response.request().headers()["content-type"] === "application/pdf" &&
        new URL(response.url()).pathname === "/api/documents/finalize");
      await page.locator("input[type=file]").setInputFiles({
        name: "scanned-contract.pdf", mimeType: "application/pdf", buffer: payload,
      });
      expect((await stored).ok()).toBe(true);
      await expect(page.getByText("scanned-contract.pdf", { exact: true })).toBeVisible();
    }
    await page.locator("input[type=file]").setInputFiles("public/samples/website-redesign-fernhill.pdf");
    await expect(page.getByText("website-redesign-fernhill.pdf", { exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByRole("button", { name: "I don't need to sign" }).click();
    await expect(page.getByRole("button", { name: "Add me back" })).toBeVisible();
    await page.getByLabel("Signer name").fill("Ada Reader");
    await page.getByLabel("Signer email").fill(recipient);
    await page.getByRole("button", { name: "Add signer" }).click();
    await page.getByLabel("Email (required)", { exact: true }).fill(copyRecipient);
    await page.getByRole("button", { name: "Add copy" }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Please review the agreement. <script>test</script>");
    await capture(page, "01-upload");
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
    await ready(page);
    await expect(page.getByRole("combobox", { name: "Active signer for placing fields" }).locator("option"))
      .toHaveText(["AR · Ada Reader"]);
    const wizardQuery = new URL(page.url()).search;
    try {
      await paintedPdf(page);
    } catch (error) {
      assertBrowser();
      throw new Error(`The field editor did not render the PDF (document responses: ${documentResponses.join(", ") || "none"}).`, { cause: error });
    }

    await page.getByRole("button", { name: "Place it" }).click();
    const placedField = page.locator("[data-field-id]");
    await expect(placedField).toHaveCount(1);
    const fieldId = await placedField.getAttribute("data-field-id");
    const draftId = new URLSearchParams(wizardQuery).get("draft");
    async function storedX(): Promise<number | null> {
      const response = await database(`/agreement_fields?agreement_id=eq.${draftId}&id=eq.${fieldId}&select=x`);
      expect(response.status).toBe(200);
      return (await response.json())[0]?.x ?? null;
    }
    await expect.poll(storedX).not.toBeNull();
    const initialX = (await storedX())!;
    await placedField.evaluate((element) => {
      for (let i = 0; i < 2; i += 1) {
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      }
      history.back();
    });
    await expect(page).toHaveURL((url) => url.pathname === "/agreements/new");
    await expect.poll(storedX, { message: "Browser Back saves the final field position" }).toBeCloseTo(initialX + 8);
    await page.goForward();
    await expect(page).toHaveURL(/\/agreements\/new\/fields\?draft=/);
    await expect(placedField).toHaveAttribute("data-field-id", fieldId!);
    await capture(page, "02-fields");
    await page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name: "1", exact: true }).click();
    await addField(page, "Text");
    await expect(page.getByRole("button", { name: "Text — Ada Reader" })).toBeVisible();
    await addField(page, "Job title");
    await addField(page, "Checkbox");
    const required = page.getByRole("switch", { name: "Required" });
    await required.check();
    await addField(page, "Signature");
    await addField(page, "Initials");
    // The fifth field starts in the first slot. Put it to the right of the checkbox.
    await page.getByRole("button", { name: "Initials — Ada Reader", exact: true }).evaluate((element) => {
      for (const [key, count, shiftKey] of [["ArrowRight", 18, true], ["ArrowDown", 7, true], ["ArrowDown", 1, false]] as const) {
        for (let i = 0; i < count; i++) element.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
      }
    });
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.waitForURL(/\/agreements\/new\/review\?draft=/);
    await ready(page);
    await expect(page.getByText("Please review the agreement. <script>test</script>")).toBeVisible();
    const reviewPeople = page.getByRole("region", { name: "Who gets what" });
    await expect(reviewPeople.getByText(recipient, { exact: true })).toBeVisible();
    await expect(reviewPeople.getByText(copyRecipient, { exact: true })).toBeVisible();
    await capture(page, "03-review");
    await page.getByRole("button", { name: "Send to Ada Reader" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    const headingAfterSendStart = performance.now();
    const heading = page.getByRole("heading", { name: title, level: 1 });
    // Baseline measurements before parallel server reads were 2.9 s after Send and 4.3–4.9 s on reload.
    const sentHeadingMs = await headingPaint(heading, headingAfterSendStart, 2_500);
    console.log(`Agreement heading after Send (${test.info().project.name}): ${sentHeadingMs} ms`);
    expect(sentHeadingMs).toBeLessThan(2_500);
    const headingAfterReloadStart = performance.now();
    await page.reload({ waitUntil: "commit" });
    const reloadHeadingMs = await headingPaint(heading, headingAfterReloadStart, 4_000);
    console.log(`Agreement heading after reload (${test.info().project.name}): ${reloadHeadingMs} ms`);
    expect(reloadHeadingMs).toBeLessThan(4_000);
    await ready(page);
    const agreementRoute = new URL(page.url()).pathname;
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("Sent to Ada Reader", { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("If a signer can't find the email, ask them to check their junk folder.", { exact: true })).toBeVisible();
    await capture(page, "04-sent");
    await page.getByRole("button", { name: "Dismiss" }).click();
    await capture(page, "05-agreement");

    const invitation = await mailboxReceipt(page, t("b2.defaultSubject", { name: "Bea Tester", title }), recipient);
    await ready(page);
    await expect(page.getByRole("heading", { name: "Development mailbox" })).toBeVisible();
    await expect(page.getByText(`To ${recipient}`)).toHaveCount(1);
    await capture(page, "06-mailbox");
    const url = await invitation.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    const signingLink = url ? new URL(url) : null;
    const bearer = signingLink?.pathname.match(/^\/sign\/([\w-]+)$/)?.[1];
    expect(signingLink?.origin).toBe("http://localhost:3000");
    expect(Boolean(bearer && isPlausibleSignerToken(bearer) && Buffer.from(bearer, "base64url").length >= SIGNER_TOKEN_BYTES)).toBe(true);

    const unauthenticated = await other.newPage();
    const assertOther = monitorBrowser(unauthenticated);
    await setupClerkTestingToken({ page: unauthenticated });
    await expectSignIn(unauthenticated, "/agreements", "06b-signed-out");
    const pdfGate = Promise.withResolvers<void>();
    const pdfUrl = url! + "/pdf";
    let pdfResponse: { status: number; contentType?: string } | undefined;
    unauthenticated.on("response", (response) => {
      if (response.url() === pdfUrl) {
        pdfResponse = { status: response.status(), contentType: response.headers()["content-type"] };
      }
    });
    let pdfRequested = false;
    await unauthenticated.route(pdfUrl, async (route) => {
      pdfRequested = true;
      await pdfGate.promise;
      await route.continue();
    }, { times: 1 });
    try {
      const open = await unauthenticated.goto(url!);
      expect(open?.status(), "Anonymous link response").toBe(200);
      expect(await open!.text()).toMatch(/<h1[^>]*>Agree to sign electronically<\/h1>/);
      await expect(unauthenticated.getByRole("checkbox", { name: "I agree" })).toBeDisabled();
      await expect(unauthenticated.getByRole("checkbox", { name: "I agree" }))
        .toHaveAccessibleDescription("This doesn't sign anything yet. Next, you can read the whole document.");
      await expect(unauthenticated.getByRole("button", { name: "Continue" })).toBeDisabled();
      await expect.poll(() => pdfRequested).toBe(true);
    } finally {
      pdfGate.resolve();
    }
    await expect.poll(() => pdfResponse, { message: "The anonymous PDF route serves the document after consent appears" })
      .toMatchObject({ status: 200, contentType: expect.stringContaining("application/pdf") });
    await paintedPdf(unauthenticated);
    await expect(unauthenticated.getByRole("checkbox", { name: "I agree" })).toBeEnabled();
    await expect(unauthenticated.getByRole("button", { name: "Continue" })).toBeEnabled();
    if (process.env.SIGNING_WEIGHT_FILE && unauthenticated.viewportSize()!.width === 390) {
      const weights = await unauthenticated.evaluate(() => {
        const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
        const local = entries.filter((entry) => new URL(entry.name).origin === location.origin &&
          !new URL(entry.name).pathname.startsWith("/sign/"));
        const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return {
          document: navigation.encodedBodySize,
          js: local.filter((entry) => new URL(entry.name).pathname.endsWith(".js"))
            .reduce((sum, entry) => sum + entry.encodedBodySize, 0),
          localResources: local.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
          signatureFonts: local.filter((entry) => new URL(entry.name).pathname.startsWith("/fonts/v1/"))
            .map((entry) => new URL(entry.name).pathname),
        };
      });
      expect(weights.signatureFonts).toEqual([]);
      await writeFile(process.env.SIGNING_WEIGHT_FILE, JSON.stringify(weights, null, 2));
    }
    await unauthenticated.getByText("What this means", { exact: true }).click();
    await expect(unauthenticated.getByText("Inwitness records when you open, agree and sign, with your IP address and device."))
      .toBeVisible();
    await capture(unauthenticated, "07-consent");
    await consent(unauthenticated);
    await capture(unauthenticated, "08-signing");
    const signingBar = unauthenticated.locator(".hb-bottombar");
    await expect(signingBar.getByRole("button")).toHaveCount(1);
    await expect(signingBar.getByRole("button", { name: /^Next ·/ })).toHaveClass(/\bhb-btn-primary\b/);
    await expect(unauthenticated.getByRole("link", { name: "Send a document free" })).toHaveCount(0);
    await captureStageA(unauthenticated, "signer-next", false);
    const phone = unauthenticated.viewportSize()!.width === 390;
    const cCaptures = process.env.S1C_CAPTURE_DIR;
    const field = unauthenticated.getByRole("button", { name: "Edit on page: Text", exact: true });
    const textInput = unauthenticated.getByRole("textbox", { name: "Required · Text", exact: true });
    const jobInput = unauthenticated.getByRole("textbox", { name: "Required · Job title", exact: true });
    const jobField = unauthenticated.getByRole("button", { name: "Edit on page: Job title", exact: true });
    if (phone) {
      expect(unauthenticated.viewportSize()).toEqual({ width: 390, height: 844 });
      const cdp = await other.newCDPSession(unauthenticated);
      let dismissKeyboard: (() => Promise<void>) | undefined;
      const tap = async (control: Locator) => {
        await control.scrollIntoViewIfNeeded();
        const box = (await control.boundingBox())!;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      try {
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
        await tap(field);
        await expect(textInput).toBeFocused();
        const inset = 252;
        dismissKeyboard = await simulateSigningKeyboard(unauthenticated, inset);
        await expectPhoneField(unauthenticated, "Required · Text");
        await unauthenticated.keyboard.type("Approved by QA");
        await tap(signingBar.getByRole("button", { name: /^Next ·/ }));
        await expect(jobInput).toBeFocused();
        await unauthenticated.keyboard.type("Owner");
        const sheet = unauthenticated.getByRole("region", { name: "Required · Job title" });
        await expectPhoneField(unauthenticated, "Required · Job title");
        if (cCaptures) await captureBothThemes(unauthenticated, "phone-sheet-keyboard-simulated", cCaptures, false);
        await tap(signingBar.getByRole("button", { name: /^Next ·/ }));
        await expect(sheet).toBeHidden();
      } finally {
        await dismissKeyboard?.();
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await cdp.detach();
      }
    } else {
      await field.press("Enter");
      await expect(textInput).toBeFocused();
      await textInput.pressSequentially("Approved by QA");
      await textInput.press("Enter");
      await expect(jobInput).toBeFocused();
      await expect(jobInput.locator("..")).toHaveClass("hb-sign-inline-field");
      if (cCaptures) await captureBothThemes(unauthenticated, "inline-empty", cCaptures, false);
      await jobInput.pressSequentially("Owner");
      if (cCaptures) await captureBothThemes(unauthenticated, "inline-typed", cCaptures, false);
      await jobInput.press("Enter");
      await expect(jobInput).toBeHidden();
    }
    const fieldsList = unauthenticated.locator(".hb-sign-fields-list");
    await expect(fieldsList.getByText("Approved by QA", { exact: true })).toBeVisible();
    await expect(fieldsList.getByText("Owner", { exact: true })).toBeVisible();
    if (cCaptures) {
      await jobField.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      await captureBothThemes(unauthenticated, "text-fields-saved", cCaptures, false);
    }
    const checkbox = unauthenticated.getByRole("button", { name: /Tap to check/ });
    await expect(checkbox).toBeFocused();
    await unauthenticated.getByRole("button", { name: /^Next ·/ }).click();
    await expect(checkbox).toBeFocused();
    await expect(checkbox).toHaveText(/Tap to check/);
    await expect(checkbox).toBeInViewport();
    await capture(unauthenticated, "08c-checkbox-focused");
    const fieldWrites: string[] = [];
    const fieldGate = Promise.withResolvers<void>();
    await unauthenticated.route(url!, async (route) => {
      if (route.request().headers()["next-action"]) {
        fieldWrites.push(route.request().method());
        await fieldGate.promise;
      }
      await route.continue();
    });
    const fieldSaved = unauthenticated.waitForResponse((response) =>
      response.url() === url && Boolean(response.request().headers()["next-action"]));
    try {
      await unauthenticated.keyboard.down("Enter");
      await expect(unauthenticated.getByRole("button", { name: /Checked/ })).toBeVisible();
      await expect.poll(() => fieldWrites).toEqual(["POST"]);
    } finally {
      fieldGate.resolve();
    }
    expect((await fieldSaved).ok()).toBe(true);
    await unauthenticated.unroute(url!);
    const checked = unauthenticated.getByRole("button", { name: /Checked/ });
    await expect(checked).toBeFocused();
    await unauthenticated.keyboard.down("Enter");
    await unauthenticated.keyboard.up("Enter");
    await expect(checked).toBeVisible();
    await capture(unauthenticated, "08d-checkbox-checked");
    const adopt = unauthenticated.getByRole("dialog", { name: "Adopt your signature" });
    const restored = await unauthenticated.reload().catch(() => null);
    expect(restored?.status(), "Reopening an unfinished signing session").toBe(200);
    await expect(unauthenticated.getByText("We kept what you filled in")).toBeVisible();
    await expect(checked).toBeVisible();
    await paintedPdf(unauthenticated);
    await unauthenticated.getByRole("button", { name: /^Next ·/ }).click();
    await expect(adopt).toBeVisible();
    await expect(adopt.getByRole("tab", { name: "Draw" })).toHaveAttribute("aria-selected", "true");
    if (phone) {
      expect(unauthenticated.viewportSize()).toEqual({ width: 390, height: 844 });
      expect((await adopt.boundingBox())!.height).toBeCloseTo(844);
      const signaturePad = (await adopt.getByRole("img", { name: "Signature drawing pad" }).boundingBox())!;
      const initialsPad = (await adopt.getByRole("img", { name: "Initials drawing pad" }).boundingBox())!;
      expect(signaturePad.width).toBeGreaterThan(320);
      expect(initialsPad.height).toBeLessThan(signaturePad.height);
    }
    const b2Captures = process.env.S1B2_CAPTURE_DIR;
    if (b2Captures) await captureBothThemes(unauthenticated, "draw-empty", b2Captures, false);
    await capture(unauthenticated, "09-adopt");
    if (phone) {
      await drawOnPad(unauthenticated, "Signature drawing pad", true);
      await adopt.getByRole("button", { name: "Clear signature" }).click();
      await expect(adopt.getByRole("img", { name: "Signature drawing pad" }).locator("path")).toHaveAttribute("d", "");
    }
    await drawOnPad(unauthenticated, "Signature drawing pad");
    await expect(adopt.getByRole("button", { name: "Adopt and sign" })).toBeDisabled();
    await drawOnPad(unauthenticated, "Initials drawing pad", phone);
    if (b2Captures) await captureBothThemes(unauthenticated, "draw-complete", b2Captures, false);
    await adopt.getByRole("button", { name: "Adopt and sign" }).click();
    await expect(adopt).toBeHidden();
    const filledValue = unauthenticated.locator(".hb-sign-fields-list").getByText("Approved by QA", { exact: true });
    await expect(filledValue).toBeVisible();
    await expect(unauthenticated.locator(".hb-sign-fields-list .hb-fbox-stamp .hb-drawn-stamp-ink").first()).toBeVisible();
    await expect(unauthenticated.locator(".hb-drawn-stamp-ink").first()).toBeAttached();
    const stamp = unauthenticated.locator(".hb-signature-stamp").first();
    await stamp.scrollIntoViewIfNeeded();
    await expect(stamp).toBeVisible();
    await capture(unauthenticated, "09c-signature-preview");
    await filledValue.scrollIntoViewIfNeeded();
    await capture(unauthenticated, "09b-fields-filled");
    await expect(signingBar.getByRole("button")).toHaveCount(1);
    await expect(signingBar.getByRole("status")).toHaveText("Finish");
    await captureStageA(unauthenticated, "signer-finish", false);
    await unauthenticated.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(unauthenticated.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
    await expect(unauthenticated.getByText(zone)).toBeVisible();
    await expect(unauthenticated.getByRole("link", { name: "Send a document free" })).toHaveAttribute("href", "/sign-up?utm_source=signed");
    await expect(unauthenticated.getByText("Lost this page? Open your completion email for a copy.")).toBeVisible();
    await expect(unauthenticated.getByText("The certificate shows who signed, when they signed, and how they were identified.")).toBeVisible();
    await captureStageA(unauthenticated, "signer-done");
    await capture(unauthenticated, "10-done");
    await captureProofScreen(unauthenticated, "signer-done");
    const directory = process.env.P2S3_ARTIFACTS;
    const artifact = (file: string) => directory && test.info().project.name === "1280-dark" ? join(directory, file) : undefined;
    const signedPath = artifact("signed.pdf") ?? test.info().outputPath("signed.pdf");
    const certificatePath = artifact("certificate.pdf") ?? test.info().outputPath("certificate.pdf");
    const fromDone = await digestDownload(unauthenticated,
      unauthenticated.getByRole("link", { name: "Signed PDF", exact: true }), true, signedPath);
    const fromDoneCertificate = await digestDownload(unauthenticated,
      unauthenticated.getByRole("link", { name: "Certificate only" }), true, certificatePath);
    const signersWithDrawings = await database(`/agreement_signers?agreement_id=eq.${draftId}&select=drawn_adoption`);
    expect(signersWithDrawings.ok).toBe(true);
    const [{ drawn_adoption: marks }] = await signersWithDrawings.json();
    expect(marks.signature.pointerType).toBe("mouse");
    expect(marks.initials.pointerType).toBe(phone ? "touch" : "mouse");
    await assertDrawnPdf(signedPath, [marks.signature, marks.initials], "signed-page-1", 0);
    const drawnCertificate = await assertDrawnPdf(certificatePath, [marks.signature, marks.initials], "drawn-certificate");
    expect(drawnCertificate).toContain("Drawn on screen · mouse");
    if (phone) expect(drawnCertificate).toContain("Drawn on screen · touch");
    const fromDoneCombined = await digestDownload(unauthenticated,
      unauthenticated.getByRole("link", { name: "Agreement and certificate (one PDF)" }), true, artifact("one-pdf.pdf"));

    await page.goto(agreementRoute);
    await expect(page.getByText(/^Completed · \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/)).toBeVisible();
    await paintedPdf(page);
    await paintedSignature(page, agreementRoute);
    await capture(page, "11-completed");
    await captureProofScreen(page, "agreement-completed");
    await page.locator(".hb-pdf-canvas-wrap canvas").first().evaluate((canvas) => {
      window.scrollBy(0, canvas.getBoundingClientRect().bottom - innerHeight + 20);
    });
    await capture(page, "11b-completed-stamps");
    expect(await digestDownload(page, page.getByRole("link", { name: "Agreement and certificate (one PDF)" }), true))
      .toBe(fromDoneCombined);
    expect(await digestDownload(page, page.getByRole("link", { name: "Certificate only" }), true))
      .toBe(fromDoneCertificate);
    const fromAgreement = await digestDownload(page, await openMore(page, "Signed PDF"), true);
    await expect(await openMore(page, "Download the original file")).toBeVisible();
    await page.keyboard.press("Escape");

    const completionHeading = page.getByRole("heading", { name: `Completed: ${title}` });
    await expect.poll(async () => {
      await page.goto("/dev/mailbox");
      await ready(page);
      return completionHeading.count();
    }, { timeout: 25_000 }).toBe(3);
    const agreementId = agreementRoute.split("/").at(-1);
    const receipts = await database(`/email_outbox?agreement_id=eq.${agreementId}&kind=eq.completion&select=id,status,mailbox_message`);
    expect(receipts.status, "Read the disposable agreement's completion receipts").toBe(200);
    const delivered = await receipts.json() as { id: string; status: string; mailbox_message: {
      signed_url: string; certificate_url: string; download_url: string;
    } }[];
    expect(delivered.map(({ status }) => status)).toEqual(["sent", "sent", "sent"]);
    await expect(page.getByRole("button", { name: "Open user menu" })).toBeVisible();
    await capture(page, "12-completion-mailbox");
    const copyCard = page.getByRole("region", { name: `Completed: ${title}` }).filter({
      has: page.getByText(`To ${copyRecipient}`, { exact: true }),
    });
    const copyReceiptId = await copyCard.getByRole("heading").getAttribute("id");
    const copy = delivered.find(({ id }) => id === copyReceiptId)!.mailbox_message;
    const certificateGrant = completionGrant(copy.certificate_url, "certificate");
    expect(await digestMailboxDownload(page, copyCard, "Download the certificate", certificateGrant, true)).toBe(fromDoneCertificate);
    const allFiles = copyCard.getByRole("link", { name: "See all download options" });
    const allFilesGrant = completionGrant(copy.download_url);
    if (allFilesGrant.origin === new URL(page.url()).origin) {
      expect(await allFiles.getAttribute("href") === allFilesGrant.href, "The mailbox button uses the full file grant").toBe(true);
    } else await expect(allFiles).toHaveCount(0);
    await Promise.all([
      unauthenticated.waitForRequest((request) =>
        request.isNavigationRequest() && request.resourceType() === "document" &&
        new URL(request.url()).pathname === "/sign-up"),
      unauthenticated.getByRole("link", { name: "Send a document free" }).click(),
    ]);
    await expect(unauthenticated).toHaveURL((url) => url.pathname === "/sign-up" && url.searchParams.get("redirect_url") === "/agreements?signup_source=signed");
    await expect(unauthenticated.locator(".cl-formFieldInput__firstName")).toBeVisible({ timeout: 30_000 });
    await expect(unauthenticated.locator("input[name=emailAddress]")).toBeVisible();
    await unauthenticated.goto(allFilesGrant.pathname);
    await expect(unauthenticated.getByRole("heading", { name: "Download files" })).toBeVisible();
    await expect(unauthenticated.getByRole("link", { name: "Signed PDF", exact: true })).toBeVisible();
    await expect(unauthenticated.getByRole("link", { name: "Certificate only" })).toBeVisible();
    await expect(unauthenticated.getByRole("link", { name: "Agreement and certificate (one PDF)" })).toBeVisible();
    await copyCard.getByRole("link", { name: "View completion email" }).click();
    await expect(page.frameLocator("iframe[title^='Completed:']").getByText("Everyone has signed. The signed PDF and certificate are attached.")).toBeVisible();
    await captureProofScreen(page, "completion-email");
    await page.goto("/dev/mailbox");
    const signerCard = page.getByRole("region", { name: `Completed: ${title}` }).filter({
      has: page.getByText(`To ${recipient}`, { exact: true }),
    });
    await signerCard.getByRole("link", { name: "View completion email" }).click();
    const signerEmail = page.frameLocator("iframe[title^='Completed:']");
    await expect(signerEmail.getByText("Everyone has signed. The signed PDF and certificate are attached.")).toBeVisible();
    await expect(signerEmail.locator('a[href*="/sign-up"]')).toHaveCount(0);
    await expect(signerEmail.getByText("Need signatures yourself?", { exact: false })).toHaveCount(0);
    await captureStageA(page, "completion-email");
    await page.goto("/dev/mailbox");
    for (const { id, mailbox_message } of delivered) {
      const card = page.locator(`[aria-labelledby="${id}"]`);
      await expect(card).toBeVisible();
      const signedGrant = completionGrant(mailbox_message.signed_url, "signed");
      expect(await digestMailboxDownload(page, card, "Download the signed PDF", signedGrant)).toBe(fromDone);
    }
    const copyGrant = completionGrant(copy.signed_url, "signed");
    const unsignedCopy = await unauthenticated.request.get(copyGrant.pathname + copyGrant.search).catch(() => null);
    expect(unsignedCopy?.status(), "A completion email grant works without a Clerk session").toBe(200);
    expect(createHash("sha256").update(await unsignedCopy!.body()).digest("hex")).toBe(fromDone);
    expect((await unauthenticated.request.get("/download/invalid-invalid-invalid")).status()).toBe(404);
    expect(fromAgreement).toBe(fromDone);

    await page.goto(agreementRoute);
    await paintedPdf(page);
    const reference = /^AGR-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;
    await expect(page.getByText(reference, { exact: true })).toHaveCount(2);
    const signers = page.getByRole("region", { name: "Signers" });
    await expect(signers.getByText("Ada Reader", { exact: true })).toBeVisible();
    await expect(signers.getByText("Email link", { exact: true })).toBeVisible();
    await expect(signers.getByText(/^Opened \d/)).toBeVisible();
    await expect(signers.getByText(/^Signed PDF and certificate sent \d/)).toBeVisible();
    const fingerprints = page.getByRole("region", { name: "Fingerprints" });
    const original = fingerprints.locator("details").filter({ hasText: "Original PDF SHA-256" });
    const signed = fingerprints.locator("details").filter({ hasText: "Signed PDF SHA-256" });
    await expect(original.locator("code")).toHaveText(/^[0-9a-f]{64}$/);
    await expect(original.locator("summary")).toHaveText(/Original PDF SHA-256 [0-9a-f]{4}…[0-9a-f]{4}/);
    await signed.locator("summary").click();
    await expect(signed.locator("code")).toHaveText(fromDone);
    const activity = page.getByRole("region", { name: /^Activity \(/ });
    await expect(activity.getByText("Ada Reader filled 6 fields", { exact: true })).toHaveCount(1);
    await expect(activity.getByText(/^All times Europe\/Warsaw \(UTC\+0[12]:00\)$/)).toBeVisible();
    const times = await activity.locator("time").evaluateAll((elements) =>
      elements.map((element) => Date.parse((element as HTMLTimeElement).dateTime)));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    await expect(page.getByRole("region", { name: "Seal" }).getByText(/with a trusted time stamp/)).toBeVisible();
    await expect(page.getByRole("region", { name: "Seal" }).getByRole("link", { name: "How this was signed" }))
      .toHaveAttribute("href", "/how-signing-works");
    await captureSealedPage(page);
    const publicPage = await other.newPage();
    await publicPage.goto("/how-signing-works");
    await expect(publicPage.getByRole("heading", { name: "How signing works", level: 1 })).toBeVisible();
    await expect(publicPage.getByText(/^([A-F0-9]{2}:){31}[A-F0-9]{2}$/)).toBeVisible();
    await captureProofScreen(publicPage, "how-signing-works");
    await publicPage.close();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await signed.getByRole("button", { name: "Copy Signed PDF SHA-256" }).click();
    await expect(signed.getByRole("status")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(fromDone);
    await page.getByRole("button", { name: "Send a copy" }).click();
    const sendCopy = page.getByRole("dialog", { name: "Send a copy" });
    await expect(sendCopy.getByRole("textbox", { name: "Email address" })).toBeVisible();
    await expect(sendCopy.getByRole("textbox", { name: "Name (optional)" })).toBeVisible();
    await sendCopy.getByRole("button", { name: "Cancel" }).click();

    await page.goto("/agreements?view=completed");
    await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
    await capture(page, "13-completed-list");
    await productLogo(page).click();
    await expect(page).toHaveURL((home) => home.pathname === "/agreements" && !home.search);


    const reopened = await unauthenticated.goto(url!).catch(() => null);
    expect(reopened?.status()).toBe(200);
    await expect(unauthenticated.getByRole("heading", { name: "This agreement is complete." })).toBeVisible();
    await expect(unauthenticated.getByText("Check your email for the completed files.")).toBeVisible();
    await expect(unauthenticated.locator("canvas")).toHaveCount(0);
    expect(reopened?.headers()["referrer-policy"]).toBe("no-referrer");
    const closedPdf = await unauthenticated.request.get(url! + "/pdf");
    expect(closedPdf.status()).toBe(404);
    expect(closedPdf.headers()["cache-control"]).toContain("no-store");
    expect(closedPdf.headers()["cache-control"]).toContain("private");
    await capture(unauthenticated, "14-closed");
    await expect(unauthenticated.locator('head meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
    const [privacyRequest] = await Promise.all([
      unauthenticated.waitForRequest((request) => new URL(request.url()).pathname === "/privacy"),
      unauthenticated.getByRole("navigation", { name: "Site" }).getByRole("link", { name: "Privacy policy", exact: true }).click(),
    ]);
    expect(await privacyRequest.headerValue("referer")).toBeNull();
    await expect(unauthenticated).toHaveURL(/\/privacy$/u);
    expect((await unauthenticated.goto("/sign/invalid-invalid-invalid"))?.status()).toBe(404);
    for (const path of [agreementRoute, agreementRoute + "/sign", "/agreements/new" + wizardQuery,
      "/agreements/new/fields" + wizardQuery, "/agreements/new/review" + wizardQuery, "/dev/mailbox"]) {
      // The signer already used their invitation. The same browser has no member access.
      await expectSignIn(unauthenticated, path);
    }

    const strangerPassword = await signup(unauthenticated, stranger);
    await signIn(unauthenticated, stranger, strangerPassword);
    for (const path of [agreementRoute, agreementRoute + "/sign", "/agreements/new" + wizardQuery,
      "/agreements/new/fields" + wizardQuery, "/agreements/new/review" + wizardQuery,
      "/agreements/11111111-1111-4111-8111-111111111111"]) {
      await expectNotFound(unauthenticated, path);
    }
    await unauthenticated.goto("/dev/mailbox");
    await ready(unauthenticated);
    await expect(unauthenticated.getByText("No signing emails yet.")).toBeVisible();

    const foreignUser = await clerkUser(stranger);
    const senderUser = await clerkUser(email);
    expect(Boolean(foreignUser && senderUser)).toBe(true);
    const foreign = (await workspaces((await memberships(foreignUser!))[0].organization.id))[0];
    const organization = (await memberships(senderUser!))[0].organization.id;
    const sender = (await workspaces(organization))[0];
    const row = await database(`/agreements?id=eq.${agreementRoute.split("/").at(-1)}&select=document_id`);
    expect(row.status).toBe(200);
    const document = (await row.json())[0].document_id;
    const docRoute = `/api/documents/${document}`;
    expect((await page.request.get(docRoute, { headers: { "x-inwitness-workspace": sender.id } })).status()).toBe(200);
    expect((await unauthenticated.request.get(docRoute, { headers: { "x-inwitness-workspace": foreign.id } })).status()).toBe(404);
    for (const file of ["signed", "certificate", "combined", "original"]) {
      expect((await unauthenticated.request.get("/api" + agreementRoute + "/signed-pdf?file=" + file)).status()).toBe(404);
    }
    expect((await unauthenticated.request.get("/api" + agreementRoute + "/signing-pdf")).status()).toBe(404);
    const scope = (workspace: string) => ({ headers: { "x-inwitness-workspace": workspace } });
    expect((await page.request.get("/api" + agreementRoute, scope(sender.id))).status()).toBe(200);
    expect((await unauthenticated.request.get("/api" + agreementRoute, scope(foreign.id))).status()).toBe(404);
    expect((await unauthenticated.request.get("/api/agreements", scope(sender.id))).status()).toBe(404);
    const foreignList = await unauthenticated.request.get("/api/agreements", scope(foreign.id));
    expect(foreignList.status()).toBe(200);
    expect(await foreignList.json()).toEqual([]);

    // Fixture-only membership change. They still use the real Clerk component and session.
    const joined = await clerk(`/organizations/${organization}/memberships`, "POST", {
      user_id: foreignUser!.id, role: "org:member",
    });
    expect(joined.ok, "Add the second test account as a member of the sender workspace").toBe(true);
    await signIn(unauthenticated, stranger, strangerPassword);
    await unauthenticated.evaluate((organization) => window.Clerk.setActive({ organization }), organization);
    await unauthenticated.goto("/agreements");
    await ready(unauthenticated);
    await expect(unauthenticated.getByRole("heading", { name: "All agreements" })).toBeVisible();
    await expect(unauthenticated.getByRole("button", { name: "Send a sample to yourself" })).toHaveCount(0);
    await expect(unauthenticated.getByRole("link", { name: title, exact: true })).toHaveCount(0);
    if (test.info().project.name === "390-light") await unauthenticated.getByRole("button", { name: "Open navigation menu" }).click();
    await expect(unauthenticated.getByRole("button", { name: "Rename the organization" })).toHaveCount(0);
    if (test.info().project.name === "390-light") await unauthenticated.getByRole("button", { name: "Close navigation menu" }).click();
    await capture(unauthenticated, "19-regular-member");
    await expectNotFound(unauthenticated, agreementRoute);
    await unauthenticated.goto("/dev/mailbox");
    await expect(unauthenticated.getByText("No signing emails yet.")).toBeVisible();
    await signSelf(unauthenticated);
    assertOther();
    assertBrowser();
  } finally {
    try {
      await Promise.all([page.context().unrouteAll({ behavior: "wait" }), other.unrouteAll({ behavior: "wait" })]);
      await other.close();
    } finally {
      console.warn = warn;
      try { await cleanup(stranger); }
      finally { await cleanup(email); }
    }
  }
});

async function expectPdfRefusal(input: Locator, surface: Page | Locator) {
  await input.setInputFiles({
    name: "partial.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pageFixture("broken")),
  });
  const refusal = surface.getByText(t("b2.pdfIncomplete"), { exact: true });
  await expect(refusal).toBeVisible();
  await expect(surface.getByText("partial.pdf", { exact: true })).toHaveCount(0);
}

test("a sender can retry a partial PDF and place fields on scans and Japanese text", async ({ page }) => {
  const email = `inwitness-pages-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const assertBrowser = monitorBrowser(page);
  try {
    await signup(page, email);
    for (const kind of ["scan", "cjk"] as const) {
      await page.goto("/agreements/new");
      await ready(page);
      const input = page.locator("input[type=file]");
      if (kind === "scan") await expectPdfRefusal(input, page);
      await input.setInputFiles({ name: kind + ".pdf", mimeType: "application/pdf", buffer: Buffer.from(await pageFixture(kind)) });
      await expect(page.getByText(kind + ".pdf", { exact: true })).toBeVisible();
      await expect(page.getByText(t("b2.pdfIncomplete"))).toHaveCount(0);
      await page.getByLabel("Title", { exact: true }).fill("Fixture " + kind);
      await page.getByRole("button", { name: "Next: place fields" }).click();
      await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
      await paintedPdf(page);
    }
    assertBrowser();
  } finally { await cleanup(email); }
});

test("the field editor renders a legacy PDF through a Storage redirect", async ({ page }) => {
  const email = `inwitness-legacy-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const assertBrowser = monitorBrowser(page);
  try {
    await signup(page, email);
    await page.getByRole("link", { name: "Send a document" }).click();
    await page.locator("input[type=file]").setInputFiles("public/samples/sample-practice-agreement.pdf");
    await expect(page.getByText("sample-practice-agreement.pdf", { exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill("Legacy PDF preview");
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
    await previewLegacyPdf(page);
    assertBrowser();
  } finally {
    await cleanup(email);
  }
});

test("j-send-order: a workspace colleague sees Needs my signature only on their turn", async ({ page, browser }) => {
  test.setTimeout(210_000);
  const email = `inwitness-b3-self-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const colleagueEmail = `inwitness-r6-colleague-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const colleaguePassword = `Pw-${randomUUID()}!-Q`;
  const colleagueContext = await browser.newContext({
    baseURL: "http://localhost:3000", viewport: page.viewportSize()!,
    colorScheme: test.info().project.name === "390-light" ? "light" : "dark",
  });
  const assertBrowser = monitorBrowser(page);
  try {
    await signup(page, email);
    await page.goto("/agreements/new");
    await expect(page.getByRole("heading", { name: "New agreement" })).toBeVisible();
    const sender = await clerkUser(email);
    expect(Boolean(sender)).toBe(true);
    const organization = (await memberships(sender!))[0].organization.id;
    const created = await clerk("/users", "POST", {
      first_name: "Ada", last_name: "Reader", email_address: [colleagueEmail], password: colleaguePassword,
    });
    expect(created.ok, "Create the disposable workspace colleague").toBe(true);
    const colleague: { id: string } = await created.json();
    const joined = await clerk(`/organizations/${organization}/memberships`, "POST", {
      user_id: colleague.id, role: "org:member",
    });
    expect(joined.ok, "Add the colleague to the sender's workspace").toBe(true);
    await page.locator("input[type=file]").setInputFiles("public/samples/website-redesign-fernhill.pdf");
    await expect(page.getByText("website-redesign-fernhill.pdf", { exact: true })).toBeVisible();
    const title = "Sender and signer agreement";
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Signer name").fill("Ada Reader");
    await page.getByLabel("Signer email").fill(colleagueEmail);
    await page.getByRole("button", { name: "Add signer" }).click();
    await page.getByRole("switch", { name: "Sign in order" }).check();
    await page.getByRole("button", { name: /Move Bea Tester/ }).press("ArrowUp");
    await expect(page.locator("[data-order-signer]").first()).toContainText("Bea Tester");
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
    await paintedPdf(page);
    await page.getByRole("button", { name: "Place it" }).click();
    await expect(page.getByRole("button", { name: "Signature — Bea Tester" })).toBeVisible();
    await page.getByRole("button", { name: "Place it" }).click();
    await expect(page.getByRole("button", { name: "Next: review" })).toBeEnabled();
    const placingFor = page.getByRole("combobox", { name: "Active signer for placing fields" });
    await placingFor.selectOption({ label: await placingFor.locator("option").filter({ hasText: "Bea Tester" }).innerText() });
    await addField(page, "Text");
    await expect(page.getByRole("button", { name: "Text — Bea Tester" })).toBeVisible();
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.waitForURL(/\/agreements\/new\/review\?draft=/);
    const people = page.getByRole("region", { name: "Who gets what" });
    await expect(people.getByRole("listitem").filter({ hasText: colleagueEmail }))
      .toContainText("Signs with a workspace account");
    await expect(people.getByText("Each invited signer can sign from their email link on a phone or computer. Workspace members sign in.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Send to Ada Reader" }).click();
    const style = page.getByRole("dialog", { name: "Your signature" });
    await expect(style).toBeVisible();
    await capture(page, "15-member-style-picker");
    await style.getByRole("button", { name: "Use this style and send" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await capture(page, "16-member-sent");
    const detailRoute = new URL(page.url()).pathname;
    await mailboxReceipt(page, t("b2.defaultSubject", { name: "Bea Tester", title }), email);
    const invitations = page.getByRole("link", { name: "Open signing link" });
    await expect(invitations).toHaveCount(1);
    await expect(page.getByText(`To ${email}`, { exact: true })).toBeVisible();
    await expect(page.getByText(`To ${colleagueEmail}`, { exact: true })).toHaveCount(0);
    const invited = await colleagueContext.newPage();
    const assertInvited = monitorBrowser(invited);
    await setupClerkTestingToken({ page: invited });
    await signInWithPassword(invited, colleagueEmail, colleaguePassword);
    await invited.evaluate((organization) => window.Clerk.setActive({ organization }), organization);
    const needsSignature = "/agreements?view=needs-signature";
    await invited.goto(needsSignature);
    await expect(invited.getByRole("heading", { name: "Needs my signature", exact: true })).toBeVisible();
    await expect(invited.getByText("Nothing waits for you", { exact: true })).toBeVisible();
    await expect(invited.getByRole("link", { name: title, exact: true })).toHaveCount(0);
    await invited.goto("/agreements?view=waiting");
    await expect(invited.getByRole("link", { name: title, exact: true })).toHaveCount(0);
    await invited.goto(detailRoute + "/sign");
    await expect(invited.getByRole("heading", { name: "Not your turn yet" })).toBeVisible();
    await expect(invited.getByText("Bea Tester signs before you.")).toBeVisible();
    await page.goto(detailRoute);
    await ready(page);
    await page.getByRole("link", { name: "Sign now", exact: true }).first().click();
    await consent(page);
    const changeStyle = page.getByRole("button", { name: "Change style" });
    await expect(changeStyle).toBeEnabled();
    await capture(page, "17-member-signing");
    await page.getByRole("button", { name: /^Next ·/ }).click();
    const textInput = page.getByRole("textbox", { name: "Required · Text" });
    await textInput.fill("Reviewed by the sender");
    await textInput.press("Enter");
    await expect(textInput).toBeHidden({ timeout: 15_000 });
    await confirmTyped(page);
    await expect(page.getByText("Signed in your saved style (Script).")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Finish", exact: true })).toBeEnabled();
    await capture(page, "17a-member-saved-style");
    await changeStyle.click();
    const adopt = page.getByRole("dialog", { name: "Adopt your signature" });
    await expect(adopt).toBeVisible();
    await adopt.getByRole("button", { name: "Change style" }).click();
    await confirmTyped(page);
    await expect(page.getByText("Signed in your saved style (Allura).")).toBeVisible();
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Done. You've signed." })).toBeVisible();
    await expect(page.getByText(/^Ada Reader signs next\./)).toBeVisible();
    await expect.poll(async () => {
      await page.goto("/dev/mailbox");
      return page.getByRole("region", { name: `Your turn to sign: ${title}`, exact: true }).count();
    }, { timeout: 25_000 }).toBe(1);
    const colleagueMail = page.getByRole("region", { name: `Your turn to sign: ${title}`, exact: true });
    await expect(colleagueMail.getByText(`To ${colleagueEmail}`, { exact: true })).toBeVisible();
    await expect(colleagueMail.getByRole("link", { name: "Open signing link" }))
      .toHaveAttribute("href", `http://localhost:3000${detailRoute}/sign`);
    await expect(invitations).toHaveCount(2);
    await invited.goto(needsSignature);
    await expect(invited.getByRole("link", { name: title, exact: true })).toBeVisible();
    await capture(invited, "16a-colleague-list");
    await invited.getByRole("link", { name: title, exact: true }).click();
    await expect(invited.getByRole("link", { name: "Sign now", exact: true })).toHaveAttribute("href", detailRoute + "/sign");
    const signerRoutes = invited.getByRole("region", { name: "Signers" });
    await expect(signerRoutes.getByText("Workspace account", { exact: true })).toBeVisible();
    await capture(invited, "16b-colleague-detail");
    await invited.goto(needsSignature);
    const sign = invited.getByRole("link", { name: "Sign", exact: true });
    await sign.press("Enter");
    await invited.waitForURL(detailRoute + "/sign");
    await invited.goBack();
    await expect(invited).toHaveURL(needsSignature);
    await sign.click();
    await invited.waitForURL(detailRoute + "/sign");
    await consent(invited);
    await invited.getByRole("button", { name: /^Next ·/ }).click();
    await confirmTyped(invited);
    await invited.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(invited.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
    await capture(invited, "16c-colleague-signed");
    await invited.goto(needsSignature);
    await expect(invited.getByText("Nothing waits for you", { exact: true })).toBeVisible();
    assertInvited();
    assertBrowser();
  } finally {
    try {
      await colleagueContext.close();
      await page.context().unrouteAll({ behavior: "wait" });
    }
    finally {
      try { await cleanup(colleagueEmail); }
      finally { await cleanup(email); }
    }
  }
});

async function captureBothThemes(page: Page, screen: string, directory: string, fullPage = true, beforeCapture?: () => Promise<void>) {
  const width = page.viewportSize()!.width;
  await mkdir(directory, { recursive: true });
  const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
  const mediaBefore = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  try {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await page.evaluate(() => document.fonts.ready);
      await beforeCapture?.();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: join(directory, `${screen}-${width}-${theme}.png`), fullPage, animations: "disabled" });
    }
  } finally {
    await page.emulateMedia({ colorScheme: mediaBefore });
    await page.evaluate((value) => {
      if (value) document.documentElement.dataset.theme = value;
      else delete document.documentElement.dataset.theme;
    }, themeBefore);
  }
}

async function captureStageA(page: Page, screen: string, fullPage = true) {
  const directory = process.env.S1A_CAPTURE_DIR;
  if (directory) await captureBothThemes(page, screen, directory, fullPage);
}

function defaultCaptureDir(subdir: string) {
  return join(process.env.E2E_CAPTURE_DIR ?? "test-results/captures", subdir);
}

function captureSigningOrder(page: Page, screen: string) {
  return captureBothThemes(page, screen, process.env.P3S1_CAPTURE_DIR ?? defaultCaptureDir("p3s1"));
}

function captureClosure(page: Page, screen: string) {
  return captureBothThemes(page, screen, process.env.P3S2_CAPTURE_DIR ?? defaultCaptureDir("p3s2"));
}

function captureP3Fix(page: Page, screen: string) {
  return captureBothThemes(page, screen, process.env.P3FIX_CAPTURE_DIR ?? defaultCaptureDir("p3fix"));
}

test("P4 library files in a nested folder can be sent again and an unsent copy opens from Drafts", async ({ page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  const email = `inwitness-p4-library-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const file = "website-redesign-fernhill.pdf";
  const title = "Fernhill website redesign";
  const captureLibrary = (screen: string, fullPage = true) => captureBothThemes(page, screen,
    process.env.P4S1_CAPTURE_DIR ?? defaultCaptureDir("p4s1"), fullPage);
  async function navigate(label: string) {
    if (page.viewportSize()!.width < 900) {
      await page.getByRole("button", { name: "Open navigation menu" }).click();
      await page.getByRole("dialog").getByRole("link", { name: label, exact: true }).click();
      await expect(page.getByRole("button", { name: "Open navigation menu" })).toHaveAttribute("aria-expanded", "false");
    } else {
      await page.locator(".hb-rail").getByRole("link", { name: label, exact: true }).click();
    }
  }
  async function newFolder(name: string) {
    await page.getByRole("button", { name: "New folder", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: /^New folder in/ });
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(page.getByRole("main").getByRole("link", { name, exact: true })).toBeVisible();
    const folderRow = page.getByRole("main").getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
    const folderMenu = folderRow.getByRole("button", { name: `Actions for ${name}` });
    const parentUrl = page.url();
    for (const activate of [() => folderMenu.click(), () => folderMenu.press("Enter")]) {
      await activate();
      const actions = page.getByRole("dialog", { name, exact: true });
      await expect(actions.getByRole("button", { name: "Rename", exact: true })).toBeVisible();
      await expect(page).toHaveURL(parentUrl);
      await actions.getByRole("button", { name: "Close", exact: true }).click();
    }
    await clickRowAt(page, folderRow.locator("time"));
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  function documentRow() {
    return page.getByRole("row").filter({ has: page.getByRole("link", { name: file, exact: true }) });
  }
  async function sendCopy(agreementTitle: string, activation: "pointer" | "keyboard", takeCapture = false) {
    const send = documentRow().getByRole("button", { name: "Send for signature" });
    if (activation === "keyboard") await send.press("Enter");
    else await send.click();
    await expect(page).toHaveURL(/\/agreements\/new\?draft=/);
    await expect(page.getByText("Save the agreement in", { exact: true })).toBeVisible();
    await expect(page.getByText("Clients / Fernhill Studio", { exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill(agreementTitle);
    await expect(page.getByLabel("Subject", { exact: true })).toHaveValue(`Bea Tester sent you "${agreementTitle}" to sign`);
    await page.getByRole("button", { name: "I don't need to sign" }).click();
    await page.getByLabel("Signer name").fill("Sofia Reader");
    await page.getByLabel("Signer email").fill("sofia@example.test");
    await page.getByRole("button", { name: "Add signer" }).click();
    if (takeCapture) await captureLibrary("03-send-for-signature");
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
    await paintedPdf(page);
    await page.getByRole("button", { name: "Place it" }).click();
    await expect(page.getByRole("button", { name: "Signature — Sofia Reader" })).toBeVisible();
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.getByRole("button", { name: "Send to Sofia Reader" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    await expect(page.getByRole("heading", { name: agreementTitle })).toBeVisible();
    return new URL(page.url()).pathname;
  }
  try {
    await signup(page, email);
    await expect(page.getByRole("main")).toBeVisible();
    await navigate("Library");
    await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await expect(page.getByText("Upload a PDF or Word file to keep here without sending it.")).toBeVisible();
    await newFolder("Clients");
    await newFolder("Fernhill Studio");
    const nested = new URL(page.url()).pathname;
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Clients", exact: true })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Fernhill Studio", exact: true })).toBeVisible();
    const libraryFilters = page.getByRole("group", { name: "Library contents" });
    await libraryFilters.getByRole("button", { name: "Templates", exact: true }).click();
    await expect(page).toHaveURL(`${nested}?kind=templates`);
    await expect(page.getByText(/Only templates in this folder are shown/)).toBeVisible();
    await expect(page.getByRole("link", { name: "View templates in all folders" })).toHaveAttribute("href", "/templates");
    await expect(page.getByRole("link", { name: "New template", exact: true })).toHaveAttribute("href", `/templates/new?folder=${nested.split("/").at(-1)}`);
    const agreementsFilter = libraryFilters.getByRole("button", { name: "Agreements", exact: true });
    await agreementsFilter.click();
    await expect(page).toHaveURL(`${nested}?kind=agreements`);
    await expect(agreementsFilter).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("main").getByRole("link", { name: "New agreement" })).toBeVisible();
    await expectPdfRefusal(page.getByLabel("PDF or Word file", { exact: true }), page);
    await expect(page).toHaveURL(`${nested}?kind=agreements`);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    await (await chooser).setFiles(`public/samples/${file}`);
    await expect(documentRow().getByText("Not sent yet")).toBeVisible();
    await expect(page).toHaveURL(nested);
    await expect(libraryFilters.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
    await libraryFilters.getByRole("button", { name: "Documents", exact: true }).click();
    const documentsUrl = `${nested}?kind=documents`;
    await expect(page).toHaveURL(documentsUrl);
    await page.reload();
    await expect(libraryFilters.getByRole("button", { name: "Documents", exact: true })).toHaveAttribute("aria-pressed", "true");
    const toolbar = page.locator(".hb-toolbar").filter({ has: libraryFilters });
    await expect(toolbar.locator(":scope > *")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Upload", exact: true })).toBeVisible();
    await expect(documentRow().getByRole("button", { name: "Send for signature" })).toBeVisible();
    await expect(page.getByText(/“Save as template” in its menu keeps signer roles/)).toBeVisible();
    const fileLink = documentRow().getByRole("link", { name: file, exact: true });
    const fileHref = (await fileLink.getAttribute("href"))!;
    // Let the real file route serve the bytes and keep the browser's PDF viewer out of the history assertion.
    await page.route((url) => url.pathname === fileHref, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ status: response.status(), contentType: "text/plain", body: response.headers()["content-type"] });
    }, { times: 1 });
    await clickRowAt(page, documentRow().locator("time"));
    await expect(page).toHaveURL(fileHref);
    await expect(page.locator("body")).toContainText("application/pdf");
    await page.goBack();
    await expect(page).toHaveURL(documentsUrl);
    await expect(libraryFilters.getByRole("button", { name: "Documents", exact: true })).toHaveAttribute("aria-pressed", "true");
    await libraryFilters.getByRole("button", { name: "All", exact: true }).click();
    await expect(page).toHaveURL(nested);
    const fileActions = documentRow().getByRole("button", { name: `Actions for ${file}` });
    await fileActions.click();
    const replacement = page.getByRole("dialog", { name: file, exact: true });
    await expectPdfRefusal(replacement.getByLabel("PDF or Word file", { exact: true }), replacement);
    await replacement.getByRole("button", { name: "Close", exact: true }).click();
    await expect(fileLink).toBeVisible();
    for (const activate of [() => fileActions.click(), () => fileActions.press("Enter")]) {
      await activate();
      const actions = page.getByRole("dialog", { name: file, exact: true });
      await expect(actions.getByRole("button", { name: "Send for signature", exact: true })).toBeVisible();
      await expect(page).toHaveURL(nested);
      await actions.getByRole("button", { name: "Close", exact: true }).click();
    }
    await captureLibrary("02-nested-folder");
    const first = await sendCopy(title, "pointer", true);
    await expect(page.getByRole("link", { name: "Clients / Fernhill Studio", exact: true })).toBeVisible();
    await captureLibrary("04-agreement-folder");
    await page.getByRole("link", { name: "Clients / Fernhill Studio", exact: true }).click();
    const filed = page.getByRole("main").getByRole("link", { name: title, exact: true });
    await expect(filed).toBeVisible();
    await clickRowAt(page, page.getByRole("main").getByRole("row").filter({ has: page.getByRole("link", { name: title, exact: true }) }).locator("time"));
    await expect(page).toHaveURL(first);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    const move = page.getByRole("dialog", { name: "Move to" });
    await move.getByLabel("Move to").selectOption({ label: "Clients" });
    await captureLibrary("05-agreement-move", false);
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByRole("link", { name: "Clients", exact: true }).filter({ has: page.locator("svg") }).last()).toBeVisible();
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Clients", exact: true }).click();
    await expect(page.getByRole("main").getByRole("link", { name: title, exact: true })).toBeVisible();
    await navigate("Library");
    await expect(page.getByRole("main").getByRole("link", { name: "Clients", exact: true })).toBeVisible();
    if (page.viewportSize()!.width === 390) {
      const folderRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Clients", exact: true }) });
      const titleBox = await folderRow.getByRole("link", { name: "Clients", exact: true }).boundingBox();
      const menuBox = await folderRow.getByRole("button").boundingBox();
      expect(menuBox!.x).toBeGreaterThan(titleBox!.x + titleBox!.width);
      expect(menuBox!.y).toBeLessThan(titleBox!.y + titleBox!.height);
    }
    await captureLibrary("01-library");
    await navigate("Waiting for others");
    await expect(page.getByRole("heading", { name: "Waiting for others", exact: true })).toBeVisible();
    const agreement = page.getByRole("link", { name: title, exact: true }).filter({ visible: true });
    await expect(agreement).toBeVisible();
    const folder = page.getByLabel("Folder", { exact: true });
    const sender = page.getByRole("combobox", { name: "Sender" });
    const sentSince = page.getByLabel("Sent since");
    const deadline = page.getByRole("checkbox", { name: "Deadline within 7 days" });
    await folder.selectOption({ label: "Clients" });
    await sender.selectOption({ label: "Bea Tester" });
    await sentSince.fill("2000-01-01");
    const filtered = new URL(page.url());
    expect(filtered.searchParams.get("view")).toBe("waiting");
    expect(filtered.searchParams.get("folder")).toBeTruthy();
    expect(filtered.searchParams.get("sender")).toBeTruthy();
    expect(filtered.searchParams.get("date")).toBe("2000-01-01");
    await deadline.press("Space");
    await expect(deadline).toBeChecked();
    await expect(page).toHaveURL(/deadline=week/);
    await page.goBack();
    await expect(deadline).not.toBeChecked();
    // The box follows the address, so it shows checked once the navigation lands.
    await deadline.click();
    await expect(deadline).toBeChecked();
    await expect(page).toHaveURL(/deadline=week/);
    await page.goto(filtered.href);
    await expect(folder).toHaveValue(filtered.searchParams.get("folder")!);
    await expect(sender).toHaveValue(filtered.searchParams.get("sender")!);
    await expect(sentSince).toHaveValue("2000-01-01");
    await page.reload();
    await expect(agreement).toBeVisible();
    await clickRowAt(page, page.locator(".hb-row-target").filter({ has: agreement }).locator(".hb-thumb"));
    await expect(page).toHaveURL(first);
    await page.goBack();
    await expect(page).toHaveURL(filtered.href);
    await expect(agreement).toBeVisible();
    if (page.viewportSize()!.width === 1280) {
      const folderLink = page.getByRole("row").filter({ has: agreement }).getByRole("link", { name: "Clients", exact: true });
      const folderHref = (await folderLink.getAttribute("href"))!;
      for (const activate of [() => folderLink.click(), () => folderLink.press("Enter")]) {
        await activate();
        await expect(page).toHaveURL(folderHref);
        await page.goBack();
        await expect(page).toHaveURL(filtered.href);
      }
    }
    await sentSince.fill("2099-01-01");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(/\/agreements\?view=waiting$/);
    await navigate("Fernhill Studio");
    await expect(page).toHaveURL(nested);
    await expect(documentRow().getByRole("button", { name: "Sent once", exact: true })).toBeVisible();
    const second = await sendCopy(`${title} again`, "keyboard");
    expect(second).not.toBe(first);
    await page.goto(nested);
    await expect(documentRow().getByRole("button", { name: "Sent 2 times", exact: true })).toBeVisible();
    const historyButton = documentRow().getByRole("button", { name: "Sent 2 times", exact: true });
    await historyButton.press("Enter");
    await expect(page).toHaveURL(nested);
    await page.getByRole("dialog", { name: file }).getByRole("button", { name: "Close", exact: true }).click();
    await historyButton.click();
    const sentHistory = page.getByRole("dialog", { name: file });
    await expect(sentHistory).toHaveAccessibleDescription("Agreements sent from this document");
    await expect(sentHistory.getByRole("link", { name: /^Fernhill website redesign ·/ })).toHaveAttribute("href", first);
    await expect(sentHistory.getByRole("link", { name: /^Fernhill website redesign again ·/ })).toHaveAttribute("href", second);
    await page.goto(first);
    await (await openMore(page, "Void")).click();
    const voidDialog = page.getByRole("dialog", { name: "Void this agreement?" });
    await voidDialog.getByLabel("Your reason (required)").fill("Updated terms");
    await voidDialog.getByRole("checkbox", { name: "Start a new draft with Copy and edit" }).uncheck();
    await voidDialog.getByRole("button", { name: "Void agreement" }).click();
    await page.getByRole("button", { name: "Copy and edit" }).click();
    await page.waitForURL(/\/agreements\/new\?draft=/);
    const draft = new URL(page.url()).searchParams.get("draft");
    await page.getByRole("button", { name: "Close and return to agreements" }).click();
    await expect(page.getByRole("heading", { name: "Drafts", exact: true })).toBeVisible();
    const row = page.locator("tbody tr, .hb-mobile-row").filter({ visible: true })
      .filter({ has: page.locator(`a[href="/agreements/new?draft=${draft}"]`) });
    await expect(row.getByText("Draft", { exact: true })).toBeVisible();
    const createdSince = page.getByLabel("Created since");
    await createdSince.fill("2000-01-01");
    await expect(row).toBeVisible();
    await createdSince.clear();
    await captureLibrary("06-drafts");
    await clickRowAt(page, row.locator(".hb-thumb"));
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);
    const editedTitle = `${title} revised`;
    await page.getByLabel("Title", { exact: true }).fill(editedTitle);
    const removeDraft = page.getByRole("button", { name: "Delete draft", exact: true });
    const confirmation = page.getByRole("dialog", { name: "Delete this draft?" });
    const keep = confirmation.getByRole("button", { name: "Keep editing" });
    for (const dismiss of ["Escape", "Keep editing"]) {
      await removeDraft.click();
      await expect(keep).toBeFocused();
      if (dismiss === "Escape") await page.keyboard.press("Escape");
      else await keep.click();
      await expect(confirmation).toBeHidden();
      await expect(removeDraft).toBeFocused();
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue(editedTitle);
    }
    await removeDraft.click();
    await confirmation.getByRole("button", { name: "Delete draft", exact: true }).click();
    await expect(page).toHaveURL("/agreements?view=drafts");
    await expect(page.getByText("No drafts", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText("No drafts", { exact: true })).toBeVisible();
    await expect(row).toHaveCount(0);
  } finally { await cleanup(email); }
});

const templateCaptures = process.env.P4S2_CAPTURE_DIR ?? defaultCaptureDir("p4s2");
const p4FixCaptures = process.env.P4FIX_CAPTURE_DIR ?? defaultCaptureDir("p4fix");

async function openMemberView(page: Page, label: string) {
  if (page.viewportSize()!.width < 900) {
    const menu = page.getByRole("button", { name: "Open navigation menu" });
    await menu.click();
    await page.getByRole("dialog").getByRole("link", { name: label, exact: true }).click();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
  } else {
    await page.locator(".hb-rail").getByRole("link", { name: label, exact: true }).click();
  }
}

async function templatePdf(pages: number) {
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

async function addSenderField(page: Page, label: string, bottom: string) {
  await page.getByLabel("Field type").selectOption("sender");
  await page.getByRole("button", { name: "Add field", exact: true }).click();
  await page.getByLabel("Value label").fill(label);
  await page.getByLabel("Bottom", { exact: true }).fill(bottom);
  await page.getByLabel("Bottom", { exact: true }).blur();
}

test("P4 templates turn a sent agreement into a reusable document with sender-filled values", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const email = `inwitness-p4-template-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const name = "Contractor services";
  const savedFolder = "Ready for signature";
  const rate = "€4,200 net a month";
  const outsideContext = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  try {
    await signup(page, email);
    await openMemberView(page, "All templates");
    await expect(page.getByText("No templates yet", { exact: true })).toBeVisible();
    await expect(page.getByText(/Start with a PDF, a Word file or a Library document/)).toBeVisible();
    await openMemberView(page, "Library");
    await page.getByRole("button", { name: "New folder", exact: true }).first().click();
    const folderDialog = page.getByRole("dialog", { name: /^New folder in/ });
    await folderDialog.getByLabel("Name", { exact: true }).fill(savedFolder);
    await folderDialog.getByRole("button", { name: "Create folder" }).click();
    await expect(page.getByRole("main").getByRole("link", { name: savedFolder, exact: true })).toBeVisible();

    await page.goto("/agreements/new");
    await page.locator("input[type=file]").setInputFiles({ name: "Contractor services.pdf", mimeType: "application/pdf", buffer: await templatePdf(2) });
    await expect(page.getByText("Contractor services.pdf", { exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill("Original services agreement");
    await page.getByRole("button", { name: "I don't need to sign" }).click();
    await page.getByLabel("Signer name").fill("Sofia Reader");
    await page.getByLabel("Signer email").fill("sofia@example.test");
    await page.getByRole("button", { name: "Add signer" }).click();
    const peopleHome = page.waitForEvent("popup");
    await productLogo(page).click();
    const peopleList = await peopleHome;
    await expect(peopleList).toHaveURL(/\/agreements$/);
    await peopleList.close();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Original services agreement");
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name: /^2\b/ }).click();
    await paintedPdf(page);
    await page.getByRole("button", { name: "Place it" }).click();
    await page.getByRole("button", { name: "Next: review" }).click();
    await expect(page.getByText("Each invited signer can sign from their email link on a phone or computer. Outside signers need no account.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Send to Sofia Reader" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    await page.getByRole("link", { name: "Save as template" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Document language").fill("Polish and English");
    await page.getByLabel("Role name").fill("Contractor");
    await page.getByRole("button", { name: "Add copy role" }).click();
    const accountant = page.locator(".hb-role-row").last();
    await accountant.getByLabel("Role name").fill("Accountant");
    await accountant.getByRole("checkbox", { name: "Default person" }).check();
    await accountant.getByLabel("Name", { exact: true }).fill("Piotr Nowicki");
    await accountant.getByLabel("Email", { exact: true }).fill("accountant@example.test");
    await page.getByLabel("Save agreements in").selectOption({ label: savedFolder });
    await paintedPdf(page);
    await addSenderField(page, "Rate", "307");
    await expect(page.getByText(/Fields sit on top of the page and never replace the PDF’s text/)).toBeVisible();
    await addSenderField(page, "Start date", "307");
    await page.getByLabel("Left", { exact: true }).fill("56");
    await page.getByRole("button", { name: "Save template", exact: true }).last().click();
    await expect(page.getByRole("alert").filter({ hasText: /Rate.*overlaps.*Start date/ })).toBeVisible();
    await page.getByLabel("Bottom", { exact: true }).fill("247");
    await page.getByLabel("Bottom", { exact: true }).blur();
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.getByRole("button", { name: "Add field", exact: true })).toBeEnabled();
    await addSenderField(page, "End date", "307");
    await page.getByRole("button", { name: "Save template", exact: true }).first().click();
    await expect(page).toHaveURL(/\/templates$/);
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name }) });
    await expect(card.getByText("Document in Polish and English")).toBeVisible();
    await expect(card.getByText("Not used yet")).toBeVisible();
    await page.getByRole("button", { name: "Mine", exact: true }).click();
    await expect(page).toHaveURL(/\/templates\?owner=mine$/);
    await page.reload();
    await expect(page.getByRole("button", { name: "Mine", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(card).toBeVisible();
    await page.getByRole("group", { name: "Whose templates" }).getByRole("button", { name: "All" }).click();
    await expect(page).toHaveURL(/\/templates$/);
    await page.goBack();
    await expect(page.getByRole("button", { name: "Mine", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.goForward();
    const segments = page.getByRole("group", { name: "Whose templates" });
    const unselectedWeight = await segments.getByRole("button", { pressed: false }).evaluate((node) => getComputedStyle(node).fontWeight);
    await expect(segments.getByRole("button", { pressed: true })).toHaveCSS("font-weight", unselectedWeight);
    await expect(segments.getByRole("button", { pressed: true })).toHaveCSS("text-decoration-line", "underline");
    await captureBothThemes(page, "01-templates", templateCaptures);
    await card.getByRole("button", { name: `Edit ${name}` }).click();
    await expect(page.getByLabel("Save agreements in").locator("option:checked")).toHaveText(savedFolder);
    await paintedPdf(page);
    await captureBothThemes(page, "02-template-settings", templateCaptures);
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await card.getByRole("link", { name: "Use", exact: true }).click();
    await expect(page).toHaveURL(/\/templates\/[^/]+\/use$/);
    const useUrl = page.url();
    const role = page.getByRole("group", { name: "Contractor" });
    const defaultPerson = page.getByRole("group", { name: "Accountant" });
    await expect(defaultPerson.getByText("Piotr Nowicki", { exact: true })).toBeVisible();
    await expect(defaultPerson.getByText("accountant@example.test", { exact: true })).toBeVisible();
    async function fillTemplate() {
      await role.getByLabel("Name", { exact: true }).fill("Natalia Reader");
      await role.getByLabel("Email", { exact: true }).fill("natalia@example.test");
      await page.getByLabel("Rate", { exact: true }).fill("4 000 zł netto miesięcznie");
      await page.getByLabel("Start date", { exact: true }).fill("1 Feb 2027");
      await page.getByLabel("End date", { exact: true }).fill("31 Jan 2028");
      await page.getByLabel("End date", { exact: true }).blur();
    }
    await fillTemplate();
    await productLogo(page).click({ button: "right" });
    await expect(page.getByRole("menu", { name: "Brand files" })).toBeVisible();
    await page.keyboard.press("Escape");
    const templateHome = page.waitForEvent("popup");
    await productLogo(page).click();
    const agreementsList = await templateHome;
    await expect(agreementsList).toHaveURL(/\/agreements$/);
    await agreementsList.close();
    await expect(role.getByLabel("Name", { exact: true })).toHaveValue("Natalia Reader");
    await expect(page.getByLabel("Rate", { exact: true })).toHaveValue("4 000 zł netto miesięcznie");
    await expect(page.getByText(savedFolder, { exact: true })).toBeVisible();
    const steps = page.getByRole("navigation", { name: "Steps" });
    const currentStep = steps.locator("[aria-current=step]");
    await expect(steps.locator(".hb-step")).toHaveText([/1People and values/, /2Review and send/]);
    await captureBothThemes(page, "use-template", p4FixCaptures);
    await page.getByLabel("Swap the file for this agreement only").setInputFiles({
      name: "One-page alternative.pdf", mimeType: "application/pdf", buffer: await templatePdf(1),
    });
    await expect(page.getByText("End date · Page 2", { exact: true })).toBeVisible();
    await expect(steps.locator(".hb-step")).toHaveText([/1People and values/, /2Fields/, /3Review and send/]);
    await captureBothThemes(page, "04-swap-file", templateCaptures);
    await page.getByRole("button", { name: "Restore template file" }).click();
    await expect(steps.locator(".hb-step")).toHaveCount(2);
    await page.getByLabel("Swap the file for this agreement only").setInputFiles({
      name: "One-page alternative.pdf", mimeType: "application/pdf", buffer: await templatePdf(1),
    });
    await page.getByRole("button", { name: "Continue to place fields" }).click();
    await expect(currentStep).toContainText("Fields");
    await expect(currentStep.locator(".hb-step-n")).toHaveText("2");
    await expect(steps.locator(".hb-step-done")).toContainText("People and values");
    await paintedPdf(page);
    await page.getByRole("button", { name: "Place it" }).click();
    await page.getByRole("button", { name: "Next: review" }).click();
    await expect(currentStep).toContainText("Review and send");
    await expect(currentStep.locator(".hb-step-n")).toHaveText("3");
    await page.goto(useUrl);
    await fillTemplate();
    await page.getByRole("button", { name: "Continue to review" }).click();
    await expect(page.getByRole("heading", { name: "New agreement", exact: true })).toBeVisible();
    await expect(steps.locator(".hb-step")).toHaveText([/People and values/, /Review and send/]);
    await expect(currentStep).toContainText("Review and send");
    await expect(currentStep.locator(".hb-step-n")).toHaveText("2");
    await expect(steps.locator(".hb-step-done")).toContainText("People and values");
    const review = page.getByRole("region", { name: "Who gets what" });
    await expect(review.getByText("When everyone has signed, everyone below gets the signed PDF, and so do you.")).toBeVisible();
    await expect(review.getByText("natalia@example.test", { exact: true })).toBeVisible();
    await expect(review.getByText("accountant@example.test", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Change values", exact: true }).click();
    const values = page.getByRole("dialog", { name: "Change values" });
    await expect(values.getByLabel("Rate", { exact: true })).toHaveValue("4 000 zł netto miesięcznie");
    await values.getByLabel("Rate", { exact: true }).fill(rate);
    await values.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(page.getByText(rate, { exact: true })).toBeVisible();
    await captureBothThemes(page, "review-emails", p4FixCaptures);
    const draftId = new URL(page.url()).searchParams.get("draft");
    expect(draftId).toBeTruthy();
    await expect(page).toHaveURL(`/agreements/new/review?draft=${draftId}&steps=template`);
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(`/agreements/new/fields?draft=${draftId}&steps=template-fields`);
    await expect(currentStep).toContainText("Fields");
    await page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name: /^1\b/ }).click();
    await paintedPdf(page);
    const fieldOverlay = page.locator(".hb-pdf-overlay").first();
    await expect(fieldOverlay.getByText("Rate", { exact: true })).toBeVisible();
    await expect(fieldOverlay.getByRole("button", { name: "Rate", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Next: review" }).click();
    await expect(page).toHaveURL(`/agreements/new/review?draft=${draftId}&steps=template-fields`);
    await expect(page.getByText(rate, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Send to Natalia Reader" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    const sentHref = new URL(page.url()).pathname;
    await page.getByRole("link", { name: savedFolder, exact: true }).filter({ has: page.locator("svg") }).last().click();
    // The replacement-file check above leaves its own unsent draft with the same title in this folder.
    await expect(page.getByRole("main").getByRole("link", { name, exact: true }).and(page.locator(`[href="${sentHref}"]`))).toBeVisible();
    await openMemberView(page, "Waiting for others");
    await expect(page.locator('a[href^="/agreements/new?draft="]').filter({ visible: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name, exact: true }).and(page.locator(`[href="${sentHref}"]`)).filter({ visible: true })).toBeVisible();

    const receipt = await mailboxReceipt(page, `Bea Tester sent you "${name}" to sign`, "natalia@example.test");
    const link = (await receipt.getByRole("link", { name: "Open signing link" }).getAttribute("href"))!;
    const signer = await outsideContext.newPage();
    await setupClerkTestingToken({ page: signer });
    await signer.goto(link);
    await consent(signer);
    await paintedPdf(signer);
    const valueInk = await signer.locator("canvas.hb-pdf-canvas").first().evaluate((element: HTMLCanvasElement) => {
      const context = element.getContext("2d")!;
      const scale = element.width / 440;
      return [307, 247].map((bottom) => {
        const { data } = context.getImageData(56 * scale, (520 - bottom - 30) * scale, 180 * scale, 30 * scale);
        let pixels = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] && data[i] + data[i + 1] + data[i + 2] < 420) pixels += 1;
        }
        return pixels;
      });
    });
    expect(Math.min(...valueInk), "Each populated value is visible in the signer’s PDF canvas").toBeGreaterThan(10);
    const pdf = await signer.request.get(`${new URL(link, page.url()).pathname}/pdf`);
    expect(pdf.ok()).toBe(true);
    const task = getDocument({ data: Uint8Array.from(await pdf.body()), useSystemFonts: false });
    try {
      const document = await task.promise;
      const extract = async (index: number) => (await (await document.getPage(index)).getTextContent()).items
        .flatMap((item) => "str" in item ? [item.str] : []);
      expect(await extract(1)).toEqual(expect.arrayContaining([rate, "1 Feb 2027"]));
      expect(await extract(2)).toContain("31 Jan 2028");
    } finally { await task.destroy(); }
    await captureBothThemes(signer, "05-signing-values", templateCaptures, false);
  } finally {
    await outsideContext.close();
    await cleanup(email);
  }
});

async function openUploadedTemplate(page: Page, name: string, withValue = false, checkRefusal = false) {
  await openMemberView(page, "All templates");
  await expect(page.getByRole("heading", { name: "Templates", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "New template" }).click();
  await expect(page.getByText(/Leave a blank space in the file for anything that varies by client/)).toBeVisible();
  if (checkRefusal) {
    await expectPdfRefusal(page.getByLabel("PDF or Word file", { exact: true }), page);
    await expect(page.getByRole("button", { name: "Save template", exact: true }).first()).toBeDisabled();
  }
  await page.getByLabel("PDF or Word file", { exact: true }).setInputFiles({
    name: `${name}.pdf`, mimeType: "application/pdf", buffer: await templatePdf(1),
  });
  await page.getByLabel("Role name").fill("Client");
  await page.getByRole("checkbox", { name: "Default person" }).check();
  await page.getByLabel("Name", { exact: true }).last().fill("Oliver Client");
  await page.getByLabel("Email", { exact: true }).fill("oliver@example.test");
  await paintedPdf(page);
  await page.getByRole("button", { name: "Add field", exact: true }).click();
  if (withValue) await addSenderField(page, "Rate", "320");
  await page.getByRole("button", { name: "Save template", exact: true }).first().click();
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
  await card.getByRole("link", { name: "Use", exact: true }).click();
}

test("P5 team invitation, shared work and sender takeover", async ({ page, browser }) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(20_000);
  const suffix = randomUUID().slice(0, 12);
  const adminEmail = `inwitness-p5-admin-${suffix}+clerk_test@example.com`;
  const memberEmail = `inwitness-p5-member-${suffix}+clerk_test@example.com`;
  const adminTitle = "Website maintenance agreement";
  const memberTitle = "Partner services agreement";
  const sharedFile = "website-redesign-fernhill.pdf";
  const captures = defaultCaptureDir("p5s1");
  const memberContext = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  const outsideContext = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  memberContext.setDefaultTimeout(20_000);
  outsideContext.setDefaultTimeout(20_000);
  try {
    await signup(page, adminEmail);
    const admin = (await clerkUser(adminEmail))!;
    const [membership] = await memberships(admin);
    expect(membership.role).toBe("org:admin");
    const orgId = membership.organization.id;
    await expect.poll(async () => (await workspaces(orgId)).length, { message: "The new organization's workspace is provisioned", timeout: 20_000 }).toBe(1);
    const [workspace] = await workspaces(orgId);
    const adminAgreement = await sendClosureFixture(page, adminTitle, false);

    await openMemberView(page, "Library");
    await page.getByRole("button", { name: "New folder", exact: true }).first().click();
    const folderDialog = page.getByRole("dialog", { name: /^New folder in/ });
    await folderDialog.getByLabel("Name", { exact: true }).fill("Partners");
    await folderDialog.getByRole("button", { name: "Create folder" }).click();
    const folderLink = page.getByRole("main").getByRole("link", { name: "Partners", exact: true });
    await expect(folderLink).toBeVisible();
    await folderLink.click();
    await expect(page.getByRole("heading", { name: "Partners", exact: true })).toBeVisible();
    const folder = new URL(page.url()).pathname;
    await page.getByLabel("PDF or Word file").setInputFiles(`public/samples/${sharedFile}`);
    await expect(page.getByRole("main").getByRole("link", { name: sharedFile, exact: true })).toBeVisible();
    await openUploadedTemplate(page, memberTitle);

    const member = await memberContext.newPage();
    await setupClerkTestingToken({ page: member });
    await test.step("Accept Clerk's organization invitation ticket", async () => {
      const response = await clerk(`/organizations/${orgId}/invitations`, "POST", {
        inviter_user_id: admin.id, email_address: memberEmail, role: "org:member",
        redirect_url: "http://localhost:3000/sign-up",
      });
      expect(response.status, "Clerk Backend API invitation").toBe(200);
      const invite: { url: string | null } = await response.json();
      expect(Boolean(invite.url), "Clerk returned an acceptance link").toBe(true);
      // Avoid exposing a ticket URL if navigating to Clerk fails.
      await member.goto(invite.url!).catch(() => { throw new Error("Clerk invitation navigation failed."); });
      await member.locator(".cl-formFieldInput__firstName").fill("Nora");
      await member.locator(".cl-formFieldInput__lastName").fill("Novak");
      await member.locator("input[name=password]").fill(`Pw-${randomUUID()}!-Q`);
      await member.locator(".cl-formButtonPrimary").first().click();
      await member.waitForURL(/localhost:3000\/agreements$/, { timeout: 40_000 });
      await ready(member);
      expect(await member.evaluate(() => window.Clerk.organization?.id)).toBe(orgId);
      const colleague = (await clerkUser(memberEmail))!;
      expect(await memberships(colleague)).toContainEqual(expect.objectContaining({
        role: "org:member", organization: expect.objectContaining({ id: orgId }),
      }));
    });

    await test.step("Member uses the shared library and template with personal agreement visibility", async () => {
      if (member.viewportSize()!.width < 900) await member.getByRole("button", { name: "Open navigation menu" }).click();
      await expect(member.getByRole("link", { name: "Everyone", exact: true })).toHaveCount(0);
      if (member.viewportSize()!.width < 900) await member.keyboard.press("Escape");
      const list = await member.request.get("/api/agreements?view=everyone", { headers: { "x-inwitness-workspace": workspace.id } });
      expect(list.status()).toBe(403);
      await expectNotFound(member, "/agreements?view=everyone");
      await expectNotFound(member, adminAgreement);
      await member.goto(folder);
      const shared = member.getByRole("row").filter({ has: member.getByRole("link", { name: sharedFile, exact: true }) });
      await shared.getByRole("button", { name: "Send for signature" }).click();
      await expect(member.getByRole("main").getByText(sharedFile, { exact: true })).toBeVisible();
      await member.getByLabel("Title", { exact: true }).fill("Unsent partner draft");
      await member.getByRole("button", { name: "Close and return to agreements" }).click();
      await openMemberView(member, "All templates");
      const template = member.getByRole("article").filter({ has: member.getByRole("heading", { name: memberTitle }) });
      await expect(template.getByRole("button", { name: `Edit ${memberTitle}` })).toHaveCount(0);
      await template.getByRole("link", { name: "Use", exact: true }).click();
      await expect(member.getByRole("group", { name: "Client" }).getByText("Oliver Client")).toBeVisible();
      await member.getByRole("button", { name: "Continue to review" }).click();
      await member.getByRole("button", { name: "Send to Oliver Client" }).click();
      await member.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    });
    const memberAgreement = new URL(member.url()).pathname;
    const invitation = await mailboxReceipt(member, `Nora Novak sent you "${memberTitle}" to sign`, "oliver@example.test");
    const signingLink = await invitation.getByRole("link", { name: "Open signing link" }).getAttribute("href");

    await test.step("Admin sees both agreements and reviews the takeover", async () => {
      await page.goto("/agreements");
      await openMemberView(page, "Everyone");
      await expect(page.getByRole("heading", { name: "Everyone", exact: true })).toBeVisible();
      const titles = page.locator(".hb-row-title").filter({ visible: true });
      await expect(titles).toHaveText([memberTitle, adminTitle]);
      const newAgreement = page.getByRole("button", { name: "New agreement", exact: true });
      const newChoices = page.getByRole("menu", { name: "New agreement options" });
      await newAgreement.press("Enter");
      await expect(newChoices.getByRole("menuitem", { name: "Send for signature" })).toBeFocused();
      await expect(newChoices.getByRole("menuitem", { name: /^Sign a document myself/ })).toHaveAttribute("href", "/agreements/new?mode=self");
      await expect(newChoices.getByRole("menuitem", { name: "Use a template" })).toHaveAttribute("href", "/templates");
      await page.keyboard.press("Escape");
      await expect(newChoices).toBeHidden();
      await expect(newAgreement).toBeFocused();
      await newAgreement.click();
      await page.getByRole("heading", { name: "Everyone", exact: true }).click();
      await expect(newChoices).toBeHidden();
      await expect(newAgreement).toBeFocused();
      await productLogo(page).click({ button: "right" });
      await expect(page.getByRole("menu", { name: "Brand files" })).toBeVisible();
      // At phone width the brand menu, opened at the logo, covers New agreement.
      if (page.viewportSize()!.width >= 900) await newAgreement.click();
      else await newAgreement.press("Enter");
      await expect(page.getByRole("menu", { name: "Brand files" })).toBeHidden();
      await expect(newChoices.getByRole("menuitem", { name: "Send for signature" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByText("Nora Novak", { exact: page.viewportSize()!.width >= 900 }).filter({ visible: true }).first()).toBeVisible();
      await captureBothThemes(page, "everyone", captures);
      const agreementRow = page.locator(".hb-row-target").filter({ has: page.getByRole("link", { name: memberTitle, exact: true }).filter({ visible: true }) });
      for (const click of [{ button: "middle" } as const, { newTab: true }]) {
        const [opened] = await Promise.all([page.context().waitForEvent("page"), clickRowAt(page, agreementRow.locator(".hb-thumb"), click)]);
        await expect(opened).toHaveURL(memberAgreement);
        await opened.close();
      }
      await clickRowAt(page, agreementRow.locator(".hb-thumb"));
      await expect(page).toHaveURL(memberAgreement);
      await expect(page.getByRole("heading", { name: memberTitle })).toBeVisible();
      await expect(page.getByText(/^Sent \d{1,2} \w+ \d{4} by Nora Novak$/)).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Void", exact: true, includeHidden: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Save as template" })).toHaveCount(0);
      await captureBothThemes(page, "admin-agreement", captures);
      await page.getByRole("button", { name: "Take over as sender" }).click();
      const dialog = page.getByRole("dialog", { name: "Take over as sender" });
      await expect(dialog).toHaveAccessibleDescription(/receive future notifications/);
      await captureBothThemes(page, "take-over-confirmation", captures, false);
      await dialog.getByRole("button", { name: "Take over as sender" }).click();
      await expect(page.getByText("Bea Tester took over from Nora Novak", { exact: true }).or(dialog.getByRole("alert")))
        .toHaveText("Bea Tester took over from Nora Novak");
      await expect(await openMore(page, "Void")).toBeVisible();
      await page.keyboard.press("Escape");
      await captureBothThemes(page, "sender-after-takeover", captures);
    });

    await test.step("The original signer still acts and the new sender receives the decline", async () => {
      const outside = await outsideContext.newPage();
      await setupClerkTestingToken({ page: outside });
      await outside.goto(signingLink!);
      await outside.getByRole("button", { name: "Menu: download PDF, decline, help" }).click();
      await outside.getByRole("menuitem", { name: "Decline to sign" }).click();
      const dialog = outside.getByRole("dialog", { name: "Decline to sign?" });
      await dialog.getByLabel("Your reason (required)").fill("Please update the delivery date.");
      await dialog.getByRole("button", { name: "Decline", exact: true }).click();
      await expect(outside.getByRole("heading", { name: "Oliver Client declined this agreement" })).toBeVisible();
      const receipt = await mailboxReceipt(page, `Declined: ${memberTitle}`);
      await expect(receipt.getByText(`To ${adminEmail}`, { exact: false })).toBeVisible();
      await captureBothThemes(page, "new-sender-notification", captures);
      await expectNotFound(member, memberAgreement);
      await page.goto(memberAgreement);
      await page.getByRole("button", { name: "Copy and edit" }).click();
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue(memberTitle);
    });

    await test.step("The original sender signs after takeover and retains their identity in both PDFs", async () => {
      const title = "Member signature after takeover";
      await prepareSelfSigning(member, title);
      await member.getByRole("button", { name: "Sign now", exact: true }).click();
      await member.getByRole("button", { name: "Use this style and sign" }).click();
      await member.waitForURL(/\/agreements\/[^/]+\/sign$/);
      const detailRoute = new URL(member.url()).pathname.replace(/\/sign$/, "");
      await page.goto(detailRoute);
      await page.getByRole("button", { name: "Take over as sender" }).click();
      const dialog = page.getByRole("dialog", { name: "Take over as sender" });
      await dialog.getByRole("button", { name: "Take over as sender" }).click();
      await expect(page.getByText("Bea Tester took over from Nora Novak", { exact: true })).toBeVisible();

      await member.reload();
      await consent(member);
      await member.getByRole("button", { name: /^Next ·/ }).click();
      await confirmTyped(member);
      await member.getByRole("button", { name: "Finish", exact: true }).click();
      await expect(member.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
      await page.goto(detailRoute);
      const signedPdf = await agreementPdfText(page, await openMore(page, "Signed PDF"));
      expect(signedPdf).toContain("Nora Novak");
      expect(signedPdf).not.toContain("Bea Tester");
      const certificate = await agreementPdfText(page, page.getByRole("link", { name: "Certificate only", exact: true }));
      expect(certificate).toContain(`Sent by Nora Novak, ${memberEmail}`);
      expect(certificate).toContain("Signer 1 of 1 · Nora Novak");
      expect(certificate).toMatch(/Bea Tester took over from Nora Novak on \d{1,2} \w+ \d{4} \d{2}:\d{2}:\d{2}/);
      const receipt = await mailboxReceipt(page, `Completed: ${title}`, memberEmail);
      await expect(receipt.getByText(`To ${memberEmail}`, { exact: true })).toBeVisible();
    });

    await test.step("Saving template values keeps a typed colleague on Review", async () => {
      await page.goto("/agreements");
      await openUploadedTemplate(page, "Team rates", true);
      const role = page.getByRole("group", { name: "Client" });
      await role.getByRole("button", { name: "Change" }).click();
      await role.getByLabel("Name").fill("Team member");
      await role.getByLabel("Email").fill(memberEmail);
      await page.getByLabel("Rate", { exact: true }).fill("100");
      await page.getByRole("button", { name: "Continue to review" }).click();
      const signer = page.getByRole("listitem").filter({ hasText: memberEmail });
      await expect(signer).toContainText("Signs with a workspace account");
      await page.getByRole("button", { name: "Change values" }).click();
      const values = page.getByRole("dialog", { name: "Change values" });
      await values.getByLabel("Rate").fill("200");
      await values.getByRole("button", { name: "Save draft" }).click();
      await expect(page.getByText("200", { exact: true })).toBeVisible();
      await expect(signer).toContainText("Signs with a workspace account");
    });
  } finally {
    await Promise.allSettled([memberContext.close(), outsideContext.close()]);
    try { await cleanup(memberEmail); }
    finally { await cleanup(adminEmail, cleanTeamWorkspaceRows); }
  }
});

test("P4 templates can start with an upload and keep a default person for a role", async ({ page }) => {
  const email = `inwitness-p4-scratch-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  try {
    await signup(page, email);
    await openUploadedTemplate(page, "Mutual NDA", false, true);
    await expectPdfRefusal(page.getByLabel(t("templates.swap"), { exact: true }), page);
    await expect(page.getByRole("link", { name: "Mutual NDA.pdf", exact: true })).toBeVisible();
    const role = page.getByRole("group", { name: "Client" });
    await expect(role.getByText("Oliver Client", { exact: true })).toBeVisible();
    await expect(role.getByText("oliver@example.test", { exact: true })).toBeVisible();
    await expect(role.getByText("Default from the template")).toBeVisible();
    await role.getByRole("button", { name: "Change" }).click();
    await expect(role.getByLabel("Email")).toHaveValue("oliver@example.test");
  } finally { await cleanup(email); }
});

test("P4 template copy opened from Void keeps editable sender values in Review", async ({ page }) => {
  const email = `inwitness-p4-copy-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  try {
    await signup(page, email);
    await openUploadedTemplate(page, "Service fees", true);
    await page.getByLabel("Rate", { exact: true }).fill("EUR 4,200");
    await page.getByRole("button", { name: "Continue to review" }).click();
    await page.getByRole("button", { name: "Send to Oliver Client" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    await (await openMore(page, "Void")).click();
    const voidDialog = page.getByRole("dialog", { name: "Void this agreement?" });
    await voidDialog.getByLabel("Your reason (required)").fill("Correct the rate");
    await voidDialog.getByRole("checkbox", { name: "Start a new draft with Copy and edit" }).check();
    await voidDialog.getByRole("button", { name: "Void agreement" }).click();
    await page.waitForURL(/\/agreements\/new\?draft=/);
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await paintedPdf(page);
    await page.getByRole("button", { name: "Next: review" }).click();
    await expect(page.getByText("EUR 4,200", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Change values" }).click();
    const values = page.getByRole("dialog", { name: "Change values" });
    await values.getByLabel("Rate", { exact: true }).fill("EUR 5,600");
    await values.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText("EUR 5,600", { exact: true })).toBeVisible();
    await captureBothThemes(page, "copied-template-review", p4FixCaptures);
    const draftId = new URL(page.url()).searchParams.get("draft");
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/agreements/new/fields\\?draft=${draftId}$`));
  } finally { await cleanup(email); }
});

async function prepareClosureFixture(page: Page, agreementTitle: string, ordered: boolean, withEmailField = false) {
  await page.goto("/agreements/new");
  await ready(page);
  await page.locator("input[type=file]").setInputFiles("public/samples/website-redesign-fernhill.pdf");
  await expect(page.getByText("website-redesign-fernhill.pdf", { exact: true })).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill(agreementTitle);
  await page.getByRole("button", { name: "I don't need to sign" }).click();
  const people = [["Sofia Reader", "sofia@example.test"], ["Tomasz Reader", "tomasz@example.test"]];
  if (ordered) people.push(["Natalia Reader", "natalia@example.test"]);
  for (const [name, email] of people) {
    await page.getByLabel("Signer name").fill(name);
    await page.getByLabel("Signer email").fill(email);
    await page.getByRole("button", { name: "Add signer" }).click();
  }
  await page.getByLabel("Email (required)", { exact: true }).fill("copy@example.test");
  await page.getByRole("button", { name: "Add copy" }).click();
  if (ordered) await page.getByRole("switch", { name: "Sign in order" }).check();
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
  await paintedPdf(page);
  for (const [name] of people) {
    await page.getByRole("button", { name: "Place it" }).click();
    await expect(page.getByRole("button", { name: `Signature — ${name}` })).toBeVisible();
  }
  if (withEmailField) {
    await page.getByLabel("Active signer for placing fields").selectOption({ label: "SR · Sofia Reader" });
    await addField(page, "Email");
    await expect(page.getByRole("button", { name: "Email — Sofia Reader" })).toBeVisible();
  }
  await page.getByRole("button", { name: "Next: review" }).click();
  const send = page.getByRole("button", { name: `Send to ${people.length} signers`, exact: true });
  await expect(send).toBeVisible();
  return send;
}

async function sendClosureFixture(
  page: Page, agreementTitle: string, ordered: boolean, beforeSend?: () => Promise<void>, withEmailField = false,
) {
  const send = await prepareClosureFixture(page, agreementTitle, ordered, withEmailField);
  await beforeSend?.();
  await send.click();
  await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
  return new URL(page.url()).pathname;
}

test("P5 first run sends a branded practice agreement without spending quota and preserves a refused draft", async ({ page, context }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  const email = `inwitness-p5s2-admin-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const directory = defaultCaptureDir("p5s2");
  const agreementTitle = "First client agreement";
  const address = "17 Paper Street";
  const companyNumber = "PL-2048";
  const zeroUsage = /Free: \d+ agreements a month, \d+ a day · 0 sent this month/;
  const modal = page.locator(".cl-organizationProfile-root");
  try {
    await signup(page, email);
    await expect(page.getByRole("heading", { name: "Welcome, Bea" })).toBeVisible();
    await expect(page.getByText(zeroUsage)).toBeVisible();
    await expect(page.getByText("0 of 3 done", { exact: true })).toBeVisible();
    await captureBothThemes(page, "first-run", directory);
    const user = (await clerkUser(email))!;
    const [membership] = await memberships(user);
    const orgId = membership.organization.id;
    await expect.poll(async () => (await workspaces(orgId)).length, { message: "The new organization's workspace is provisioned", timeout: 20_000 }).toBe(1);
    const [workspace] = await workspaces(orgId);

    await page.getByRole("button", { name: "Usage and limits", exact: true }).click();
    await expect(modal.getByRole("heading", { name: "Usage and limits", exact: true })).toBeVisible();
    await expect(modal.getByText("0 of 50", { exact: true })).toBeVisible();
    await expect(modal.getByText("0 of 500", { exact: true })).toBeVisible();
    await expect(modal.getByText(/^Resets /)).toHaveCount(2);
    await captureBothThemes(page, "usage-and-limits", directory, false);

    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();

    // Upload a raster logo to the disposable Clerk organization through its signed-in resource.
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 96;
      const ink = canvas.getContext("2d")!;
      ink.fillStyle = "#2447C2";
      ink.fillRect(0, 0, 96, 96);
      ink.fillStyle = "white";
      ink.font = "bold 48px Arial";
      ink.textAlign = "center";
      ink.fillText("B", 48, 65);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
      if (!blob || !window.Clerk.organization) throw new Error("Missing test logo or active organization.");
      await window.Clerk.organization.setLogo({ file: new File([blob], "fixture-logo.png", { type: blob.type }) });
    });
    // A new logo takes a moment to be served resized; the certificate fetches it once, so wait for the size it asks for.
    const logoUrl = await page.evaluate(async () => {
      await window.Clerk.organization!.reload();
      return window.Clerk.organization!.imageUrl;
    });
    const certificateLogo = new URL(logoUrl);
    for (const [name, value] of [["width", "128"], ["height", "128"], ["fit", "scale-down"]]) certificateLogo.searchParams.set(name, value);
    await expect.poll(async () => {
      const response = await fetch(certificateLogo, { cache: "no-store", redirect: "error" }).catch(() => undefined);
      await response?.body?.cancel();
      return response?.ok && response.headers.get("content-type")?.startsWith("image/");
    }, { timeout: 30_000 }).toBe(true);
    await page.reload();
    await expect(page.getByText("1 of 3 done", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add your logo and company details" }).click();
    await expect(modal.getByRole("heading", { name: "Company details", exact: true })).toBeVisible();
    await modal.getByLabel("Company address (optional)").fill(address);
    await modal.getByLabel("Company number (optional)").fill(companyNumber);
    await modal.getByRole("button", { name: "Save company details" }).click();
    await expect(modal.getByText("Company details saved.")).toBeVisible();
    await captureBothThemes(page, "company-details", directory, false);
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();

    await page.getByRole("button", { name: "Send a sample to yourself" }).click();
    await expect(page.getByText(`Sample sent to ${email}`)).toBeVisible();
    const invitation = await mailboxReceipt(page, t("b2.defaultSubject", { name: "Bea Tester", title: "Sample agreement" }), email);
    const signingLink = await invitation.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    const signingUrl = new URL(signingLink!, page.url());
    expect(signingUrl.origin).toBe(new URL(page.url()).origin);
    expect(signingUrl.pathname).toMatch(/^\/agreements\/[\w-]+\/sign$/);
    await invitation.getByRole("link", { name: "View email" }).click();
    const message = page.frameLocator(".hb-mail-preview");
    await expect(message.getByText(address, { exact: true })).toBeVisible();
    await expect(message.getByText(`Company number ${companyNumber}`, { exact: true })).toBeVisible();
    await expect(message.locator("img")).toHaveCount(1);
    await expect.poll(() => message.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await captureBothThemes(page, "signing-email", directory);

    await page.goto(signingUrl.href);
    const header = page.locator(".hb-appbar");
    await expect(header.getByText(address, { exact: true })).toBeVisible();
    await expect(header.getByText(`Company number ${companyNumber}`, { exact: true })).toBeVisible();
    await expect.poll(() => header.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await paintedPdf(page);
    await captureBothThemes(page, "signing-page-header", directory);
    await consent(page);
    await page.getByRole("button", { name: /^Next ·/ }).click();
    await confirmTyped(page);
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
    const certificate = join(directory, `certificate-${page.viewportSize()!.width}.pdf`);
    await digestDownload(page, page.getByRole("link", { name: "Certificate only", exact: true }), true, certificate);
    const bytes = await readFile(certificate);
    const pdf = await PDFDocument.load(bytes);
    const images = pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    expect(images?.keys()).toHaveLength(1);
    const rendering = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
    try {
      const loaded = await rendering.promise;
      const first = await loaded.getPage(1);
      const text = (await first.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []);
      expect(text).toContain(address);
      expect(text).toContain(companyNumber);
      const viewport = first.getViewport({ scale: 2 });
      const canvas = (loaded.canvasFactory as { create(w: number, h: number): {
        canvas: { toBuffer(type: "image/png"): Buffer }; context: CanvasRenderingContext2D;
      } }).create(viewport.width, viewport.height);
      await first.render({ canvas: null, canvasContext: canvas.context, viewport }).promise;
      const proof = await context.newPage();
      try {
        await proof.setContent(`<style>html{color-scheme:light dark}body{margin:0;display:grid;place-items:start center;background:Canvas}img{display:block;width:min(100%,720px)}</style><img alt="Certificate of completion" src="data:image/png;base64,${canvas.canvas.toBuffer("image/png").toString("base64")}">`);
        await captureBothThemes(proof, "certificate-first-page", directory);
      } finally { await proof.close(); }
    } finally { await rendering.destroy(); }

    await page.goto(signingUrl.pathname.replace(/\/sign$/, ""));
    await expect(page.getByRole("link", { name: "Certificate only" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send a copy" })).toHaveCount(0);
    await mailboxReceipt(page, "Completed: Sample agreement", email);
    await page.goto("/agreements");
    await expect(page.getByRole("heading", { name: "Welcome, Bea" })).toBeVisible();
    await expect(page.getByText(zeroUsage)).toBeVisible();
    await expect(page.getByRole("link", { name: "Sample agreement", exact: true })).toBeVisible();

    // The sample above used one slot. Seed the other two in this disposable workspace.
    const sentAt = new Date().toISOString();
    const seedSamples = await database("/workspace_sample_sends", "POST", [
      { workspace_id: workspace.id, sent_at: sentAt },
      { workspace_id: workspace.id, sent_at: sentAt },
    ]);
    expect(seedSamples.status, "Seeding the other two sample sends").toBe(201);
    await page.getByRole("button", { name: "Send a sample to yourself" }).click();
    await expect(page.getByText(/Your organization has sent 3 samples today\. You can send another after/)).toBeVisible();
    const unsentSamples = await database(`/agreements?workspace_id=eq.${workspace.id}&is_sample=eq.true&status=eq.draft&select=id`);
    expect(unsentSamples.status).toBe(200);
    expect(await unsentSamples.json()).toEqual([]);

    const fixture = (operation: "pause-sends" | "restore-sends") => promisify(execFile)(
      process.execPath, ["tests/e2e/clean-team-fixture.mjs", workspace.id, orgId, user.id, email, operation], { windowsHide: true },
    );
    await fixture("pause-sends");
    const send = await prepareClosureFixture(page, agreementTitle, false);
    const review = new URL(page.url()).pathname + new URL(page.url()).search;
    await send.click();
    await expect(page.getByText(/reached its daily sending limit.*This agreement stays in Drafts/)).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(send).toHaveAccessibleDescription(/daily sending limit.*resets/);
    await expect(page.locator(".hb-banner").filter({ hasText: /daily sending limit/ })).toHaveCount(0);
    await expect(page).toHaveURL(review);
    await captureBothThemes(page, "send-refused", directory);
    await page.goto("/agreements?view=drafts");
    await expect(page.getByRole("link", { name: agreementTitle, exact: true }).filter({ visible: true })).toBeVisible();
    await fixture("restore-sends");
    await page.goto(review);
    const isReview = (url: URL) => url.pathname === "/agreements/new/review";
    await page.route(isReview, (route) => route.request().method() === "POST" ? route.abort() : route.continue());
    await send.click();
    await expect(page.locator(".hb-banner").getByText(t("auth.actionFailed"), { exact: true })).toBeVisible();
    await expect(send).toBeEnabled();
    await page.unroute(isReview);
    await send.click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    await page.goto("/agreements");
    await expect(page.getByRole("heading", { name: "Welcome, Bea" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: agreementTitle, exact: true }).filter({ visible: true })).toBeVisible();
  } finally { await cleanup(email, cleanTeamWorkspaceRows); }
});

async function mailboxReceipt(page: Page, subject: string, email?: string) {
  const receipts = page.getByRole("region", { name: subject, exact: true });
  const receipt = email ? receipts.filter({ hasText: `To ${email}` }) : receipts;
  await expect.poll(async () => {
    await page.goto("/dev/mailbox");
    return receipt.count();
  }, { timeout: 25_000 }).toBe(1);
  return receipt;
}

test("P3 sends a reminder, corrects a bounced signer and expires the agreement at its deadline", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const email = `inwitness-p3-schedule-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const agreementTitle = "Signing deadline fixture";
  const screenshotDirectory = process.env.P3S3_CAPTURE_DIR ?? defaultCaptureDir("p3s3");
  const screenshot = (target: Page, name: string) => captureBothThemes(target, name, screenshotDirectory);
  const outsideZone = "America/Los_Angeles";
  const workspaceZone = "Europe/Warsaw";
  const outsideContext = await browser.newContext({
    baseURL: "http://localhost:3000", viewport: page.viewportSize()!, timezoneId: outsideZone,
  });
  try {
    await signup(page, email);
    const detailRoute = await sendClosureFixture(page, agreementTitle, false, async () => {
      const deadline = page.getByLabel("Signing deadline (days after sending)");
      await expect(deadline).toHaveValue("30");
      await deadline.fill("1");
      await screenshot(page, "deadline-control");
    }, true);
    const id = detailRoute.split("/").at(-1)!;
    const user = (await clerkUser(email))!;
    const [{ organization }] = await memberships(user);
    const [{ id: workspace }] = await workspaces(organization.id);
    const scoped = `workspace_id=eq.${workspace}&agreement_id=eq.${id}`;
    const agreementRoute = `/agreements?workspace_id=eq.${workspace}&id=eq.${id}`;
    const deadlineResponse = await database(agreementRoute + "&select=deadline_days,expires_at,sent_at");
    expect(deadlineResponse.status).toBe(200);
    const [schedule] = await deadlineResponse.json();
    expect(schedule.deadline_days).toBe(1);
    expect(Date.parse(schedule.expires_at) - Date.parse(schedule.sent_at)).toBe(86_400_000);
    const deadlineLabel = formatDateTime(schedule.expires_at, workspaceZone);
    const invitationSubject = `Bea Tester sent you "${agreementTitle}" to sign`;
    const first = await mailboxReceipt(page, invitationSubject, "sofia@example.test");
    const firstLink = (await first.getByRole("link", { name: "Open signing link" }).getAttribute("href"))!;
    await page.goto(detailRoute);
    const signer = page.getByRole("listitem").filter({ hasText: "Sofia Reader" }).filter({ hasText: "sofia@example.test" });
    await expect(page.getByText("Signing deadline", { exact: true })).toBeVisible();
    await expect(page.getByText(deadlineLabel, { exact: true })).toBeVisible();
    await expect(signer.getByRole("button", { name: "Remind now" })).toBeDisabled();
    await expect(signer.getByText(/^You can remind Sofia from /)).toBeVisible();
    expect((await database(`/agreement_signers?${scoped}&email=eq.sofia%40example.test`, "PATCH", {
      invited_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    })).status).toBe(204);
    await page.reload();
    await expect(signer.getByRole("button", { name: "Remind now" })).toBeEnabled();
    await expect(signer.getByText("Signing link not opened yet. A reminder may land in junk too, so ask Sofia directly.")).toBeVisible();
    await screenshot(page, "agreement-deadline-and-remind");
    await signer.getByRole("button", { name: "Remind now" }).click();
    await expect(signer.getByText(/^You can remind Sofia again from /)).toBeVisible();
    await expect(signer.getByRole("button", { name: "Remind now" })).toBeDisabled();
    const reminder = await mailboxReceipt(page, `Reminder to sign: ${agreementTitle}`, "sofia@example.test");
    await expect(reminder.getByRole("link", { name: "Open signing link" })).toHaveAttribute("href", firstLink);
    await ready(page);
    await reminder.getByRole("link", { name: "View email" }).click();
    await expect(page.frameLocator("iframe[title^='Reminder']").getByText(`Signing closes on ${deadlineLabel}.`)).toBeVisible();
    await screenshot(page, "reminder-email");

    const providerId = randomUUID();
    const signerResponse = await database(`/agreement_signers?${scoped}&email=eq.sofia%40example.test&select=id`);
    expect(signerResponse.status).toBe(200);
    const [{ id: signerId }] = await signerResponse.json();
    expect((await database(`/email_outbox?${scoped}&kind=eq.signing_request&signer_id=eq.${signerId}`,
      "PATCH", { provider_message_id: providerId })).status).toBe(204);
    const posted = await page.request.post("/api/webhooks/postmark", {
      headers: { "x-postmark-webhook-secret": e2eWebhookSecret },
      data: { RecordType: "Bounce", Type: "HardBounce", MessageID: providerId },
    });
    expect(posted.status()).toBe(200);
    expect((await page.request.post("/api/internal/drain-email", {
      headers: { authorization: `Bearer ${e2eDrainBearer}` },
    })).status()).toBe(200);
    const bounce = await mailboxReceipt(page, `Email bounced: ${agreementTitle}`);
    await bounce.getByRole("link", { name: "View email" }).click();
    await expect(page.frameLocator("iframe[title^='Email bounced']").getByText(/could not be delivered/)).toBeVisible();
    await screenshot(page, "bounce-email");
    await page.goto(detailRoute);
    await expect(signer.getByText("Email bounced", { exact: true })).toBeVisible();
    await expect(page.getByText("Email sent to Bea Tester about a bounced signing invitation", { exact: true })).toBeVisible();
    await screenshot(page, "bounced-signer-row");
    await signer.getByRole("button", { name: "Correct email" }).click();
    const dialog = page.getByRole("dialog", { name: "Correct Sofia Reader" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Email", { exact: true }).fill(`${"w".repeat(60)}@${"w".repeat(48)}.example.test`);
    await dialog.getByRole("button", { name: "Save and resend" }).click();
    const refusal = dialog.getByRole("alert");
    await expect(refusal).toHaveText("The new email doesn’t fit the Email field. To make room, close this, open More and choose Void. Signing stops, and you can start a new draft with a larger field.");
    await expect(dialog.getByLabel("Email", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.getByLabel("Email", { exact: true })).toHaveAccessibleDescription(/close this, open More and choose Void/);
    await expect(dialog.getByLabel("Name", { exact: true })).not.toHaveAttribute("aria-invalid");
    await expect(refusal).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "Save and resend" })).toBeInViewport({ ratio: 1 });
    await captureP3Fix(page, "correct-refusal");
    await dialog.getByLabel("Email", { exact: true }).fill("sofia-corrected@example.test");
    await screenshot(page, "correct-dialog");
    await dialog.getByRole("button", { name: "Save and resend" }).click();
    await expect(page.getByText("Signer corrected.", { exact: true })).toBeVisible();
    const newInvitation = await mailboxReceipt(page, invitationSubject, "sofia-corrected@example.test");
    const newLink = (await newInvitation.getByRole("link", { name: "Open signing link" }).getAttribute("href"))!;
    expect(newLink).not.toBe(firstLink);
    const outside = await outsideContext.newPage();
    await setupClerkTestingToken({ page: outside });
    await outside.goto(firstLink);
    await expect(outside.getByRole("heading", { name: "This signing link has been replaced" })).toBeVisible();

    // Keep the 1-day setting and advance only this disposable agreement to the deadline.
    const expiry = new Date(Date.now() - 60_000).toISOString();
    expect((await database(agreementRoute, "PATCH", { expires_at: expiry })).status).toBe(204);
    const scheduled = await page.request.post("/api/internal/agreement-schedule", {
      headers: { authorization: `Bearer ${e2eScheduleBearer}` },
    });
    expect(scheduled.status()).toBe(200);
    expect((await scheduled.json()).expired).toBeGreaterThanOrEqual(1);
    await outside.goto(newLink);
    await expect(outside.getByRole("heading", { name: `This agreement expired on ${formatDateTime(expiry, outsideZone)}` })).toBeVisible();
    await screenshot(outside, "expired-signer");
    await page.goto("/agreements?view=all");
    await expect(page.getByText(formatDateTime(expiry, workspaceZone), { exact: true }).filter({ visible: true })).toBeVisible();
    expect((await page.request.post("/api/internal/drain-email", {
      headers: { authorization: `Bearer ${e2eDrainBearer}` },
    })).status()).toBe(200);
    const expirySubject = `Expired: ${agreementTitle} wasn’t signed by ${formatDate(expiry, workspaceZone)}`;
    const expiryReceipt = await mailboxReceipt(page, expirySubject);
    await expiryReceipt.getByRole("link", { name: "View email" }).click();
    await expect(page.frameLocator("iframe").getByText(`${agreementTitle} wasn’t signed by its deadline, ${formatDateTime(expiry, workspaceZone)}, and has expired.`)).toBeVisible();
    await page.goto(detailRoute);
    await expect(page.getByText(`This agreement expired on ${formatDateTime(expiry, workspaceZone)}`, { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Reminders and deadline" })).toHaveCount(0);
    await page.getByRole("button", { name: "Copy and edit" }).click();
    await expect(page).toHaveURL(/\/agreements\/new\?draft=/);
  } finally {
    await outsideContext.close();
    await cleanup(email);
  }
});

test("P3 decline records the reason, closes other links, and sends a replacement from Copy and edit", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const email = `inwitness-p3-decline-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const agreementTitle = "Services agreement";
  const reason = "The payment term should be 14 days, not 30.";
  const outsideContext = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  try {
    await signup(page, email);
    const detailRoute = await sendClosureFixture(page, agreementTitle, false);
    const reference = (await page.getByRole("navigation", { name: "Breadcrumb" }).getByText(/AGR-/).textContent())!.trim();
    const first = await mailboxReceipt(page, 'Bea Tester sent you "Services agreement" to sign', "sofia@example.test");
    const firstLink = await first.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    const second = await mailboxReceipt(page, 'Bea Tester sent you "Services agreement" to sign', "tomasz@example.test");
    const secondLink = await second.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    const outside = await outsideContext.newPage();
    await setupClerkTestingToken({ page: outside });
    await outside.goto(firstLink!);
    const declineMenu = outside.getByRole("button", { name: "Menu: download PDF, decline, help" });
    await expect(declineMenu).toBeVisible();
    const byline = outside.getByRole("banner").getByText(/^From Bea Tester/);
    const senderLine = await byline.innerText();
    const menu = outside.getByRole("menu", { name: "Menu", exact: true });
    await declineMenu.press("Enter");
    // Focus lands on the first enabled item; Download PDF is disabled until the PDF has loaded.
    await expect(menu.locator('[role="menuitem"]:focus:not(:disabled)')).toHaveCount(1);
    await outside.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(declineMenu).toBeFocused();
    await declineMenu.click();
    await expect(menu).toBeVisible();
    await outside.locator(".hb-appbar-doc").click();
    await expect(menu).toBeHidden();
    await expect(declineMenu).toBeFocused();
    await declineMenu.click();
    await outside.getByRole("menuitem", { name: "Decline to sign" }).click();
    const dialog = outside.getByRole("dialog", { name: "Decline to sign?" });
    await expect(dialog.getByLabel("Your reason (required)")).toBeFocused();
    await dialog.getByRole("button", { name: "Back to the document" }).click();
    await expect(declineMenu).toBeFocused();
    await declineMenu.press("Enter");
    await menu.getByRole("menuitem", { name: "Decline to sign" }).press("Enter");
    await dialog.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(dialog.getByText("Enter a reason of 1 to 500 characters.")).toBeVisible();
    await dialog.getByLabel("Your reason (required)").fill(reason);
    await captureClosure(outside, "decline-dialog");
    await dialog.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(outside.getByRole("heading", { name: "Sofia Reader declined this agreement" })).toBeVisible();
    await expect(byline).toHaveText(senderLine);
    await outside.goto(secondLink!);
    await expect(outside.getByRole("heading", { name: "Sofia Reader declined this agreement" })).toBeVisible();
    await expect(byline).toHaveText(senderLine);
    await expect(outside.getByText(reason)).toHaveCount(0);
    await captureClosure(outside, "signer-closed");

    await page.goto(detailRoute);
    await expect(page.getByText("Declined by Sofia Reader", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Reminders and deadline" })).toHaveCount(0);
    await expect(page.getByRole("blockquote").filter({ hasText: reason })).toBeVisible();
    await captureClosure(page, "declined-agreement");
    const declined = await mailboxReceipt(page, `Declined: ${agreementTitle}`);
    await declined.getByRole("link", { name: "View email" }).click();
    const preview = page.frameLocator("iframe[title^='Declined:']");
    await expect(preview.getByText(reason, { exact: true })).toBeVisible();
    await captureClosure(page, "declined-email");

    await page.goto(detailRoute);
    await page.getByRole("button", { name: "Copy and edit" }).click();
    await page.waitForURL(/\/agreements\/new\?draft=/);
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(agreementTitle);
    await expect(page.getByText("website-redesign-fernhill.pdf", { exact: true })).toBeVisible();
    const draftId = new URL(page.url()).searchParams.get("draft")!;
    const wizardPath = `/agreements/new?draft=${draftId}`;
    await page.getByRole("button", { name: "Close and return to agreements" }).click();
    await expect(page).toHaveURL(/\/agreements\?view=drafts$/);
    const draftRow = page.locator("tbody tr, .hb-mobile-row")
      .filter({ has: page.locator(`a[href="${wizardPath}"]`) }).filter({ visible: true });
    await expect(page.getByText("Draft", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(draftRow.getByText("Draft", { exact: true })).toBeVisible();
    await expect(draftRow.getByText(/Waiting for|of \d+ signed/)).toHaveCount(0);
    if (page.viewportSize()!.width > 800) await expect(draftRow.getByText("Not sent yet")).toBeVisible();
    await captureP3Fix(page, "agreements-draft");
    await draftRow.locator('a[href^="/agreements/new?draft="]').first().click();
    await expect(page).toHaveURL(wizardPath);
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(agreementTitle);
    await page.goto("/agreements?view=waiting");
    await expect(page.getByRole("heading", { name: "Waiting for others" })).toBeVisible();
    await expect(page.locator(`a[href="${wizardPath}"]`)).toHaveCount(0);
    await page.goto(`/agreements/${draftId}`);
    await expect(page).toHaveURL(wizardPath);
    await page.getByLabel("Title", { exact: true }).fill("Services agreement revised");
    await page.getByLabel("Subject", { exact: true }).fill("Revised services agreement");
    await page.getByRole("button", { name: "Next: place fields" }).click();
    await expect(page.getByRole("button", { name: "Signature — Sofia Reader" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Signature — Tomasz Reader" })).toBeVisible();
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.getByRole("button", { name: "Send to 2 signers" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    expect(new URL(page.url()).pathname).not.toBe(detailRoute);
    const replacement = await mailboxReceipt(page, "Revised services agreement", "sofia@example.test");
    await replacement.getByRole("link", { name: "View email" }).click();
    await expect(page.frameLocator("iframe[title='Revised services agreement']")
      .getByText(`This agreement replaces “${agreementTitle}” (${reference}).`)).toBeVisible();
  } finally {
    await outsideContext.close();
    await cleanup(email);
  }
});

test("P3 void closes the next signer's link and sends no email to the held signer", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const email = `inwitness-p3-void-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const reason = "Wrong price in section 4. A corrected version follows.";
  const agreementTitle = "Ordered services agreement";
  const outsideContext = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  try {
    await signup(page, email);
    const detailRoute = await sendClosureFixture(page, agreementTitle, true);
    const first = await mailboxReceipt(page, 'Bea Tester sent you "Ordered services agreement" to sign', "sofia@example.test");
    const invitation = await first.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    const outside = await outsideContext.newPage();
    await setupClerkTestingToken({ page: outside });
    await outside.goto(invitation!);
    await consent(outside);
    await outside.getByRole("button", { name: /^Next ·/ }).click();
    await confirmTyped(outside);
    await outside.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(outside.getByText(/^Tomasz Reader signs next\./)).toBeVisible();
    const next = await mailboxReceipt(page, `Your turn to sign: ${agreementTitle}`, "tomasz@example.test");
    const nextLink = await next.getByRole("link", { name: "Open signing link" }).getAttribute("href");
    const agreementId = detailRoute.split("/").at(-1);
    const signerResponse = await database(`/agreement_signers?agreement_id=eq.${agreementId}&email=eq.natalia%40example.test&select=id`);
    expect(signerResponse.status).toBe(200);
    const heldSigners: { id: string }[] = await signerResponse.json();
    expect(heldSigners).toHaveLength(1);
    const heldId = encodeURIComponent(heldSigners[0].id);
    const invitationResponse = await database(`/email_outbox?agreement_id=eq.${agreementId}&signer_id=eq.${heldId}&kind=eq.signing_request&select=status`);
    expect(invitationResponse.status).toBe(200);
    expect(await invitationResponse.json()).toEqual([{ status: "held" }]);

    await page.goto(detailRoute);
    await (await openMore(page, "Void")).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Void this agreement?" });
    await expect(dialog.getByLabel("Your reason (required)")).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeFocused();
    await (await openMore(page, "Void")).click();
    await dialog.getByLabel("Your reason (required)").fill(reason);
    await captureClosure(page, "void-dialog");
    await dialog.getByRole("checkbox", { name: "Start a new draft with Copy and edit" }).uncheck();
    await dialog.getByRole("button", { name: "Void agreement" }).click();
    await expect(page.getByText("Voided", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Reminders and deadline" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeFocused();
    await expect(page.getByText(/^Signed /).first()).toBeVisible();

    await outside.goto(nextLink!);
    await expect(outside.getByRole("heading", { name: "Agreement voided" })).toBeVisible();
    await expect(outside.getByRole("checkbox", { name: "I agree" })).toHaveCount(0);
    const voided = await mailboxReceipt(page, `Voided: ${agreementTitle}`, "sofia@example.test");
    await voided.getByRole("link", { name: "View email" }).click();
    await expect(page.frameLocator("iframe[title^='Voided:']").getByText(reason, { exact: true })).toBeVisible();
    await captureClosure(page, "voided-email");
    await mailboxReceipt(page, `Voided: ${agreementTitle}`, "tomasz@example.test");
    await expect(page.getByRole("region", { name: `Voided: ${agreementTitle}`, exact: true })).toHaveCount(2);
    await expect(page.getByText("To natalia@example.test", { exact: true })).toHaveCount(0);
    const heldResponse = await database(`/email_outbox?agreement_id=eq.${agreementId}&signer_id=eq.${heldId}&select=kind,status,last_failure`);
    expect(heldResponse.status).toBe(200);
    expect(await heldResponse.json()).toEqual([{ kind: "signing_request", status: "failed", last_failure: "agreement_closed" }]);
  } finally {
    await outsideContext.close();
    await cleanup(email);
  }
});

async function expectSeparateFields(first: Locator, second: Locator) {
  await expect.poll(async () => {
    const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
    if (!a || !b) return Infinity;
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return Math.min(width, height);
  }, { message: "The two boxes have no interior overlap" }).toBeLessThanOrEqual(0.5);
}

test("P3 sends to the outside signer first and then to the sender for countersignature", async ({ page, browser }) => {
  test.setTimeout(210_000);
  const email = `inwitness-p3-order-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const title = "Ordered services agreement";
  const outsideSigner = "Zofia Łęcka-Źróbek";
  const outsideContext = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  try {
    await signup(page, email);
    await page.goto("/agreements/new");
    await ready(page);
    await page.locator("input[type=file]").setInputFiles("public/samples/website-redesign-fernhill.pdf");
    await expect(page.getByText("website-redesign-fernhill.pdf", { exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Signer name").fill(outsideSigner);
    await page.getByLabel("Signer email").fill("sofia@example.test");
    await page.getByRole("button", { name: "Add signer" }).click();
    await page.getByLabel("Email (required)", { exact: true }).fill("copy@example.test");
    await page.getByRole("button", { name: "Add copy" }).click();
    const order = page.getByRole("switch", { name: "Sign in order" });
    await expect(order).not.toBeChecked();
    await order.check();
    const signers = page.getByRole("region", { name: "Signers" });
    const position = signers.locator("[data-order-signer]");
    await expect(position.first()).toContainText(outsideSigner);
    const moveSofia = signers.getByRole("button", { name: t("order.move", { name: outsideSigner }), exact: true });
    await moveSofia.press("ArrowDown");
    await expect(position.first()).toContainText("Bea Tester");
    await moveSofia.dragTo(position.first());
    await expect(position.first()).toContainText(outsideSigner);
    await captureSigningOrder(page, "people");

    await page.getByRole("button", { name: "Next: place fields" }).click();
    await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
    await paintedPdf(page);
    const picker = page.getByRole("combobox", { name: "Active signer for placing fields" });
    await expect(picker.locator("option")).toContainText([outsideSigner, "Bea Tester"]);
    const outsideBox = page.getByRole("button", { name: `Signature — ${outsideSigner}` });
    const senderBox = page.getByRole("button", { name: "Signature — Bea Tester" });
    await page.getByRole("button", { name: "Place it" }).click();
    await expect(outsideBox).toBeVisible();
    await expect(page.getByText(t("editor.dragOntoLineHint", { name: outsideSigner }))).toBeVisible();
    await page.getByRole("button", { name: "Place it" }).click();
    await expect(senderBox).toBeVisible();
    await expect(page.getByText(t("editor.dragOntoYourLineHint"))).toBeVisible();
    await expect(page.getByRole("img", { name: t("pdf.pageAriaLabel", { page: 2 }) })).toBeVisible();
    await expectSeparateFields(outsideBox, senderBox);
    if (process.env.T55_CAPTURE_DIR) {
      await senderBox.scrollIntoViewIfNeeded();
      await expect(outsideBox).toBeInViewport();
      await captureBothThemes(page, "fields-after-place-it", process.env.T55_CAPTURE_DIR, false, () => paintedPdf(page));
    }
    await page.getByRole("button", { name: "Next: review" }).click();
    await page.waitForURL(/\/agreements\/new\/review\?draft=/);
    await expect(page.getByText("Signers, in order", { exact: true })).toBeVisible();
    const reviewPeople = page.getByRole("region", { name: "Who gets what" });
    await expect(reviewPeople.getByText("sofia@example.test", { exact: true })).toBeVisible();
    await expect(reviewPeople.getByText(email, { exact: true })).toBeVisible();
    await expect(reviewPeople.getByText("Gets the first signing email")).toBeVisible();
    await page.getByRole("button", { name: `Send to ${outsideSigner}` }).click();
    await page.getByRole("button", { name: "Use this style and send" }).click();
    await page.waitForURL(/\/agreements\/[^/]+\?justSent=1/);
    const detailRoute = new URL(page.url()).pathname;
    await expect(page.getByText(`Waiting for ${outsideSigner} to sign`, { exact: true })).toBeVisible();
    await page.goto(detailRoute + "/sign");
    await expect(page.getByRole("heading", { name: "Not your turn yet" })).toBeVisible();
    const signerHeader = page.getByRole("banner");
    await expect(signerHeader.getByText(title, { exact: true })).toBeVisible();
    await expect(signerHeader.getByText("From Bea Tester", { exact: true })).toBeVisible();
    await expect(signerHeader.getByRole("button", { name: /^Switch to (dark|light) theme$/u })).toBeVisible();
    await expect(page.getByRole("contentinfo", { name: "Inwitness links" }).getByRole("link", { name: "Privacy policy" }))
      .toHaveAttribute("href", "/privacy");
    await expect(page.getByRole("link", { name: "Back to agreements", exact: true })).toHaveAttribute("href", "/agreements");
    await expect(page.getByText(`${outsideSigner} signs before you.`)).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "I agree" })).toHaveCount(0);
    await captureSigningOrder(page, "not-your-turn");

    await mailboxReceipt(page, t("b2.defaultSubject", { name: "Bea Tester", title }), "sofia@example.test");
    const links = page.getByRole("link", { name: "Open signing link" });
    await expect(links).toHaveCount(1);
    await expect(page.getByText("To sofia@example.test", { exact: true })).toBeVisible();
    const invitation = await links.getAttribute("href");
    expect(invitation).toMatch(/\/sign\/[\w-]+$/);
    const outside = await outsideContext.newPage();
    await setupClerkTestingToken({ page: outside });
    await outside.goto(invitation!);
    await consent(outside);
    await expect(outside.locator(".hb-bottombar .hb-progress")).toHaveText("1 required field left.");
    if (process.env.S1B1_CAPTURE_DIR) {
      await captureBothThemes(outside, "signer-progress", process.env.S1B1_CAPTURE_DIR, false);
    }
    await outside.getByRole("button", { name: /^Next ·/ }).click();
    const adopt = adoptionDialog(outside);
    await adopt.getByRole("tab", { name: "Type" }).click();
    const typeInk = adopt.getByRole("img", { name: /Signature preview for Zofia Łęcka-Źróbek/u });
    const change = adopt.getByRole("button", { name: "Change style" });
    const styles = ["Allura", "Great Vibes", "Dancing Script", "Caveat", "Parisienne", "Alex Brush", "Sacramento", "Pinyon Script"];
    const directory = process.env.S1B2_CAPTURE_DIR;
    for (const [index, style] of styles.entries()) {
      await expect(adopt.getByRole("status")).toHaveText(`${style} · ${index + 1} of 8`);
      expect(await typeInk.evaluate((element) => {
        const svg = element as unknown as SVGSVGElement;
        const ink = svg.getBBox();
        const box = svg.viewBox.baseVal;
        return ink.width > 0 && ink.x >= 0 && ink.y >= 0 && ink.x + ink.width <= box.width && ink.y + ink.height <= box.height;
      })).toBe(true);
      if (directory && (outside.viewportSize()!.width === 390 || index === 0)) {
        const name = index === 0 ? "type-allura" : `type-${style.toLowerCase().replaceAll(" ", "-")}`;
        await captureBothThemes(outside, name, directory, false);
      }
      await change.click();
    }
    await expect(adopt.getByRole("status")).toHaveText("Allura · 1 of 8");
    await adopt.getByRole("tab", { name: "Draw" }).click();
    await drawOnPad(outside, "Signature drawing pad");
    await adopt.getByRole("button", { name: "Adopt and sign" }).click();
    await expect(adopt).toBeHidden();
    await outside.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(outside.getByText(/^Bea Tester signs next\./)).toBeVisible();
    await expect(outside.getByRole("link", { name: "Send a document free" })).toHaveAttribute("href", "/sign-up?utm_source=signed");
    await expect(outside.getByText(/^Lost this page\?/u)).toHaveCount(0);
    if (process.env.S1B1_CAPTURE_DIR) {
      await captureBothThemes(outside, "signer-done-waiting", process.env.S1B1_CAPTURE_DIR);
    }

    await expect.poll(async () => {
      await page.goto("/dev/mailbox");
      return page.getByRole("heading", { name: `Your turn to sign: ${title}` }).count();
    }, { timeout: 25_000 }).toBe(1);
    const senderInvitation = page.getByRole("region", { name: `Your turn to sign: ${title}`, exact: true });
    await expect(senderInvitation.getByText(`To ${email}`, { exact: true })).toBeVisible();
    await expect(senderInvitation.getByRole("link", { name: "Open signing link" }))
      .toHaveAttribute("href", `http://localhost:3000${detailRoute}/sign`);
    await expect(page.getByText("To copy@example.test", { exact: true })).toHaveCount(0);
    await expect(links).toHaveCount(2);
    await page.goto(detailRoute);
    await expect(page.getByText(/Needs my signature · 1 of 2 signed/)).toBeVisible();
    await captureSigningOrder(page, "agreement-midway");
    const round28Captures = process.env.T54_CAPTURE_DIR;
    if (round28Captures) await captureBothThemes(page, "sender-in-progress", round28Captures);
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const senderPreview = page.getByRole("dialog", { name: /Document preview/ });
    await senderPreview.getByRole("button", { name: t("pdf.nextPage") }).click();
    await expect(senderPreview.getByText("Page 2 of 2")).toBeVisible();
    const senderInk = senderPreview.locator(".hb-pdf-overlay .hb-drawn-stamp-ink");
    await expect(senderInk).toHaveAttribute("d", /^M .+ L /);
    const committedPath = (await senderInk.getAttribute("d"))!;
    if (round28Captures) {
      await senderInk.scrollIntoViewIfNeeded();
      await captureBothThemes(page, "sender-document-preview", round28Captures, false,
        () => paintedPdf(page, senderPreview.locator(".hb-pdf-canvas-wrap")));
    }
    await senderPreview.getByRole("button", { name: "Close", exact: true }).click();
    await page.goto("/agreements?view=needs-signature");
    await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
    await captureSigningOrder(page, "list");
    await page.getByRole("link", { name: "Sign", exact: true }).click();
    await consent(page);
    const peerInk = page.locator(".hb-pdf-overlay .hb-drawn-stamp-ink");
    await expect(peerInk).toHaveCount(1);
    await expect(peerInk).toHaveAttribute("d", committedPath);
    await peerInk.scrollIntoViewIfNeeded();
    await expect(page.getByRole("img", { name: t("pdf.pageAriaLabel", { page: 2 }) }))
      .toHaveAttribute("data-pdf-status", "ready");
    await expect(peerInk).toBeInViewport();
    const ownField = page.locator(".hb-sign-page-card").filter({ has: peerInk }).locator(".hb-placed-field-interactive");
    await expectSeparateFields(peerInk, ownField);
    if (round28Captures) {
      await captureBothThemes(page, "second-signer", round28Captures, false,
        () => paintedPdf(page, page.getByRole("img", { name: t("pdf.pageAriaLabel", { page: 2 }) })));
    }
    await page.getByRole("button", { name: /^Next ·/ }).click();
    await expect(adoptionDialog(page).getByRole("tab", { name: "Type" })).toHaveAttribute("aria-selected", "true");
    await confirmTyped(page);
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
    await page.goto(detailRoute);
    const orderCaption = `Signing order set at send: 1. ${outsideSigner} → 2. Bea Tester`;
    await expect(page.getByText(orderCaption, { exact: false })).toBeVisible();
    const certificateLink = page.getByRole("link", { name: "Certificate only" });
    const certificate = await page.request.get((await certificateLink.getAttribute("href"))!);
    expect(certificate.ok()).toBe(true);
    const task = getDocument({ data: Uint8Array.from(await certificate.body()), useSystemFonts: false });
    try {
      const pdf = await task.promise;
      const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, index) => pdf.getPage(index + 1)));
      const text = (await Promise.all(pages.map((pdfPage) => pdfPage.getTextContent())))
        .flatMap(({ items }) => items.flatMap((item) => "str" in item ? [item.str] : [])).join(" ");
      expect(text.replace(/\s+/g, " ")).toContain(orderCaption);
      expect(text.replace(/\s+/g, " ")).toContain("Drawn on screen · mouse");
    } finally { await task.destroy(); }
    const completion = page.getByRole("region", { name: `Completed: ${title}` }).filter({
      has: page.getByText("To sofia@example.test", { exact: true }),
    });
    await expect.poll(async () => {
      await page.goto("/dev/mailbox");
      return completion.count();
    }, { timeout: 25_000 }).toBe(1);
    await completion.getByRole("link", { name: "View completion email" }).click();
    const preview = page.frameLocator("iframe[title^='Completed:']");
    await expect(preview.getByText("Everyone has signed. The signed PDF and certificate are attached.")).toBeVisible();
    await expect(preview.locator('a[href*="/sign-up"]')).toHaveCount(0);
    await expect(preview.getByText("Need signatures yourself?", { exact: false })).toHaveCount(0);
    if (process.env.S1B1_CAPTURE_DIR) {
      await captureBothThemes(page, "completion-email", process.env.S1B1_CAPTURE_DIR);
    }
  } finally {
    await outsideContext.close();
    await cleanup(email);
  }
});

async function prepareSelfSigning(page: Page, title: string) {
  await page.goto("/agreements/new");
  await ready(page);
  await page.locator("input[type=file]").setInputFiles("public/samples/sample-practice-agreement.pdf");
  await expect(page.getByText("sample-practice-agreement.pdf", { exact: true })).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByRole("button", { name: "Next: place fields" }).click();
  await page.waitForURL(/\/agreements\/new\/fields\?draft=/);
  await paintedPdf(page);
  await page.getByRole("button", { name: "Place it" }).click();
  await page.getByRole("button", { name: "Next: review" }).click();
  await page.waitForURL(/\/agreements\/new\/review\?draft=/);
  await expect(page.getByRole("button", { name: "Sign now", exact: true })).toBeVisible();
}

async function agreementPdfText(page: Page, control: Locator) {
  const href = await control.getAttribute("href");
  const response = await page.request.get(href!);
  expect(response.ok()).toBe(true);
  const bytes = await response.body();
  expect(await readStoredSeal(bytes)).toMatchObject({ source: "tsa" });
  const loading = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const pdf = await loading.promise;
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, index) => pdf.getPage(index + 1)));
    const texts = await Promise.all(pages.map((pdfPage) => pdfPage.getTextContent()));
    return texts.flatMap(({ items }) => items.flatMap((item) => "str" in item ? [item.str] : [])).join(" ").replace(/\s+/g, " ");
  } finally { await loading.destroy(); }
}

async function signSelf(page: Page) {
  await prepareSelfSigning(page, "Self-only agreement");
  await capture(page, "20-self-only-review");
  await page.getByRole("button", { name: "Sign now", exact: true }).click();
  await page.getByRole("button", { name: "Use this style and sign" }).click();
  await page.waitForURL(/\/agreements\/[^/]+\/sign$/);
  await consent(page);
  await page.getByRole("button", { name: /^Next \u00b7/ }).click();
  await confirmTyped(page);
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Send a document free" })).toHaveCount(0);
  await capture(page, "21-self-only-done");
  await expect.poll(async () => {
    await page.goto("/dev/mailbox");
    return page.getByRole("heading", { name: "Completed: Self-only agreement" }).isVisible();
  }, { timeout: 25_000 }).toBe(true);
  await expect(page.getByRole("link", { name: "Open signing link" })).toHaveCount(0);
}


async function openOrganizationClosure(page: Page, action: "Rename the organization" | "Organization settings") {
  await page.goto("/agreements");
  await ready(page);
  if (page.viewportSize()!.width === 390) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: action, exact: true }).filter({ visible: true }).click({ timeout: 15_000 });
  const modal = page.locator(".cl-organizationProfile-root");
  await expect(modal).toBeVisible();
  const nav = modal.locator(".cl-navbarMobileMenuButton");
  if (await nav.isVisible()) await nav.click();
  await modal.getByRole("button", { name: "Close the organization", exact: true }).filter({ visible: true }).click({ timeout: 15_000 });
  await expect(modal.getByRole("heading", { name: "Close the organization" })).toBeVisible();
  return modal;
}

test("P5 closure settings are available in Clerk before an admin downloads the export", async ({ page }) => {
  const email = `inwitness-p5s3-admin-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  try {
    await signup(page, email);
    const modal = await openOrganizationClosure(page, "Rename the organization");
    await expect(modal.getByText("Signing links for agreements still in progress stop working, and their signers receive no email about the closure.", { exact: false })).toBeVisible();
    await expect(modal.getByRole("checkbox", { name: /I’ve saved the final export/ })).toBeDisabled();
    await expect(modal.getByRole("button", { name: "Close the organization", exact: true }).last()).toBeDisabled();
    await captureBothThemes(page, "close-organization", defaultCaptureDir("p5s3"), false);
  } finally { await cleanup(email, cleanTeamWorkspaceRows); }
});

test("P5 stage 3 reports signing mail, deletes a completed agreement, pauses Send and closes a disposable organization", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const email = `inwitness-p5s3-admin-${randomUUID().slice(0, 12)}+clerk_test@example.com`;
  const directory = defaultCaptureDir("p5s3");
  const guest = await browser.newContext({ baseURL: "http://localhost:3000", viewport: page.viewportSize()! });
  const guestPage = await guest.newPage();
  let workspaceId: string | undefined;
  try {
    await signup(page, email);
    const user = (await clerkUser(email))!;
    const [membership] = await memberships(user);
    const organization = membership.organization.id;
    expect(membership.role).toBe("org:admin");
    await expect.poll(async () => {
      workspaceId = (await workspaces(organization))[0]?.id;
      return workspaceId;
    }, { timeout: 15_000 }).toBeTruthy();

    await page.goto("/");
    await expect(page.getByRole("banner").getByRole("link", { name: "Agreements", exact: true })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    await page.getByRole("banner").getByRole("link", { name: "Agreements", exact: true }).click();
    await page.getByRole("button", { name: "Send a sample to yourself" }).click();
    const invitation = await mailboxReceipt(page, t("b2.defaultSubject", { name: "Bea Tester", title: "Sample agreement" }), email);
    const personal = new URL((await invitation.getByRole("link", { name: "Open signing link" }).getAttribute("href"))!, page.url());
    await invitation.getByRole("link", { name: "View email" }).click();
    const report = page.frameLocator(".hb-mail-preview").getByRole("link", { name: "Report this email" });
    const reportUrl = await report.getAttribute("href");
    expect(reportUrl).toContain("/report/");
    await guest.addCookies([{ name: "__client_uat", value: "1", url: "http://localhost:3000" }]);
    await guestPage.goto(reportUrl!);
    await expect(guestPage.getByRole("heading", { name: "Report this email" })).toBeVisible();
    expect(await guestPage.evaluate(async () => [localStorage.length, sessionStorage.length, (await indexedDB.databases()).length]))
      .toEqual([0, 0, 0]);
    await captureBothThemes(guestPage, "report-email", directory, false);
    await guestPage.getByLabel("Why are you reporting this email?").selectOption("phishing");
    await guestPage.getByRole("button", { name: "Send report" }).click();
    await expect(guestPage.getByRole("status")).toHaveText("We received your report.");

    await page.goto(personal.href);
    await ready(page);
    await consent(page);
    await page.getByRole("button", { name: /^Next ·/ }).click();
    await confirmTyped(page);
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Done. Everyone has signed." })).toBeVisible({ timeout: 30_000 });
    const detail = personal.pathname.replace(/\/sign$/u, "");
    await page.goto(detail);
    await paintedPdf(page);
    await (await openMore(page, "Delete agreement")).click();
    const dialog = page.getByRole("dialog", { name: "Delete agreement" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeFocused();
    await (await openMore(page, "Delete agreement")).click();
    await expect(dialog.getByText(/Everyone who received a copy keeps it/)).toBeVisible();
    await captureBothThemes(page, "delete-confirmation", directory, false);
    await dialog.getByRole("button", { name: "Delete agreement" }).click();
    await expect(page).toHaveURL(/\/agreements$/u);
    await expectNotFound(page, detail);

    const pausedSend = await prepareClosureFixture(page, "P5 stage 3 paused draft", false);
    const draftId = new URL(page.url()).searchParams.get("draft");
    const operator = (operation: "abuse-pause" | "abuse-unpause") => promisify(execFile)(
      process.execPath, ["tests/e2e/clean-team-fixture.mjs", workspaceId!, organization, user.id, email, operation],
      { windowsHide: true },
    );
    await operator("abuse-pause");
    await pausedSend.click();
    const pauseNotice = page.getByText("Sending is paused for your organization. Contact contact@inwitness.app.");
    await expect(pauseNotice).toBeVisible();
    await expect(pausedSend).toBeDisabled();
    await expect(pausedSend).toHaveAccessibleDescription("Sending is paused for your organization. Contact contact@inwitness.app.");
    await expect(page.locator(".hb-banner").filter({ hasText: /Sending is paused/ })).toHaveCount(0);
    await pauseNotice.scrollIntoViewIfNeeded();
    await captureBothThemes(page, "send-paused", directory, false);
    await operator("abuse-unpause");
    await page.reload();
    await expect(pausedSend).toBeEnabled();
    await pausedSend.click();
    await expect(page).toHaveURL(/\/agreements\/[^/]+\?justSent=1/u);
    expect(draftId).toBe(new URL(page.url()).pathname.split("/").at(-1));

    const modal = await openOrganizationClosure(page, "Organization settings");
    await captureBothThemes(page, "close-organization", directory, false);
    const exportDownload = page.waitForEvent("download");
    await modal.getByRole("link", { name: "Download final export" }).click();
    const archive = await exportDownload;
    expect(archive.suggestedFilename()).toBe("Inwitness-final-export.zip");
    expect(await archive.failure()).toBeNull();
    await modal.getByRole("checkbox", { name: /I’ve saved the final export/ }).check();
    await modal.getByRole("button", { name: "Close the organization", exact: true }).last().click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    expect((await clerk(`/organizations/${organization}`)).status).toBe(404);
    expect(await workspaces(organization)).toEqual([]);
    await guestPage.goto(reportUrl!);
    await guestPage.getByLabel("Why are you reporting this email?").selectOption("other");
    await guestPage.getByRole("button", { name: "Send report" }).click();
    await expect(guestPage.getByRole("status")).toHaveText("We received your report.");
  } finally {
    await guest.close();
    if (workspaceId) {
      await cleanWorkspaceFiles(workspaceId);
      const removed = await database(`/erasure_jobs?workspace_id=eq.${workspaceId}`, "DELETE");
      expect(removed.ok).toBe(true);
    }
    await cleanup(email, cleanTeamWorkspaceRows);
  }
});
