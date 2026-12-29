import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { t } from "../../src/i18n";
import { demoFields } from "../../src/lib/data/sample/demo-signature-layout.mjs";
import { pageFixture } from "../fixtures/pdf-pages";
import { expectPhoneField, simulateSigningKeyboard } from "./signing-sheet";

const sourcePath = "/samples/website-redesign-fernhill-demo.pdf";
const standardFontDataUrl = join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts") + "/";

async function expectClearLabel(page: Page, field: typeof demoFields.name, label: string) {
  // Use the printed label's baseline and font descent in PDF points. The demo
  // layout identifies the correct column even when two labels are identical.
  const loading = getDocument({
    data: new Uint8Array(await readFile(join(process.cwd(), "public", sourcePath))),
    standardFontDataUrl, useSystemFonts: false,
  });
  try {
    const pdf = await (await loading.promise).getPage(field.page);
    const { items, styles } = await pdf.getTextContent();
    const text = items.filter((item) => "str" in item).find((item) =>
      item.str === label && item.transform[4] >= field.x && item.transform[4] < field.x + field.width)!;
    expect(text).toBeDefined();
    const labelBottom = text.transform[5] + styles[text.fontName].descent * text.height;
    const ring = await page.locator(".hb-pdf-overlay .hb-placed-field-selected").evaluate((element) => {
      const sheet = element.closest(".hb-pdf-page-box")!;
      const style = getComputedStyle(element);
      return {
        scale: Number(getComputedStyle(sheet).getPropertyValue("--hb-pdf-scale")),
        top: element.getBoundingClientRect().top - sheet.getBoundingClientRect().top,
        extent: parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset),
        style: style.outlineStyle,
      };
    });
    const height = pdf.getViewport({ scale: 1 }).height;
    expect(ring.style).toBe("solid");
    expect(ring.top).toBeCloseTo((height - field.y - field.height) * ring.scale, 1);
    expect(ring.top - Math.max(0, ring.extent)).toBeGreaterThanOrEqual((height - labelBottom) * ring.scale);
  } finally {
    await loading.destroy();
  }
}

// The demo's fields are on page two. Keep the synthetic documents in sync
// so a missing page cannot mask a decoder or font failure.
async function demoDocument(kind: Parameters<typeof pageFixture>[0]) {
  const pdf = await PDFDocument.load(await pageFixture(kind));
  pdf.addPage().drawText("Signature");
  return pdf.save();
}

for (const kind of ["scan", "inline-scan", "cjk", "missing-font"] as const) {
  test(`the signing preview paints the ${kind} page before consent`, async ({ page, context }) => {
    const bytes = await demoDocument(kind);
    // Replace only the document. Use the real worker, decoder and font requests.
    await page.route((url) => url.pathname === sourcePath, (route) =>
      route.fulfill({ contentType: "application/pdf", body: Buffer.from(bytes) }));
    const assets: URL[] = [];
    context.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/pdf-worker/")) assets.push(url);
    });
    await page.goto("/try");
    const preview = page.locator(".hb-pdf-canvas-wrap").first();
    await expect(preview).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
    await expect(page.getByRole("checkbox")).toBeEnabled();
    const ink = await preview.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
      const { width, height } = canvas;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] && data[i] < 120 && data[i + 1] < 120 && data[i + 2] < 120) dark++;
      }
      return { dark, fraction: dark / (width * height) };
    });
    expect(ink.dark).toBeGreaterThan(50);
    if (kind === "scan" || kind === "inline-scan") expect(ink.fraction).toBeCloseTo(0.5, 1);
    const origin = new URL(page.url()).origin;
    expect(assets.every((url) => url.origin === origin && !url.pathname.endsWith(".wasm"))).toBe(true);
    expect(assets.some((url) => url.pathname.endsWith("/wasm/jbig2_nowasm_fallback.js"))).toBe(true);
    if (kind === "cjk") expect(assets.some((url) => url.pathname.endsWith("/cmaps/UniJIS-UCS2-H.bcmap"))).toBe(true);
  });
}

test("an unreadable signature page pauses signing after first-page consent", async ({ page }) => {
  const pdf = await PDFDocument.load(await pageFixture("bad-image"));
  pdf.insertPage(0).drawText("Agreement");
  const body = Buffer.from(await pdf.save());
  await page.route((url) => url.pathname === sourcePath, (route) =>
    route.fulfill({ contentType: "application/pdf", body }));
  await page.goto("/try");
  const pages = page.locator(".hb-pdf-canvas-wrap");
  await expect(pages.first()).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
  await expect(pages).toHaveCount(1);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: t("sign.consent.continue"), exact: true }).click();
  await expect(pages.nth(1)).toHaveAttribute("data-pdf-status", "error");
  await expect(page.getByText(t("sign.documentLoadFailedTitle")).first()).toBeVisible();
  await expect(page.locator(".hb-bottombar .hb-btn-primary")).toBeDisabled();
});

for (const { fault, kind, blocked } of [
  { fault: "an image can't be decoded", kind: "bad-image", blocked: undefined },
  { fault: "the scan decoder doesn't load", kind: "scan", blocked: "_nowasm_fallback.js" },
  { fault: "the decoder for an inline fax doesn't load", kind: "inline-scan", blocked: "jbig2_nowasm_fallback.js" },
  { fault: "a font can't be loaded", kind: "broken-font", blocked: undefined },
  { fault: "a character map doesn't load", kind: "cjk", blocked: ".bcmap" },
] as const) {
  test(`signing stays paused when ${fault}`, async ({ page, context }) => {
    const bytes = await demoDocument(kind);
    await page.route((url) => url.pathname === sourcePath, (route) =>
      route.fulfill({ contentType: "application/pdf", body: Buffer.from(bytes) }));
    if (blocked) await context.route((url) => url.pathname.endsWith(blocked), (route) => route.abort());
    await page.goto("/try");
    await expect(page.locator(".hb-pdf-canvas-wrap").first()).toHaveAttribute("data-pdf-status", "error", { timeout: 25_000 });
    await expect(page.getByText(t("sign.documentLoadFailedTitle")).first()).toBeVisible();
    await expect(page.getByRole("checkbox")).toBeDisabled();
    await expect(page.getByRole("button", { name: t("sign.consent.continue"), exact: true })).toBeDisabled();
  });
}

test("the signing demo paints the agreement and accepts a name without native Map, Promise and buffer helpers", async ({ context, page }) => {
  const removeMethods = `
    for (const prototype of [Map.prototype, WeakMap.prototype]) {
      delete prototype.getOrInsert;
      delete prototype.getOrInsertComputed;
    }
    delete Promise.withResolvers;
    delete ArrayBuffer.prototype.transferToFixedLength;
    globalThis.pdfMethodsRemoved = !Promise.withResolvers && !ArrayBuffer.prototype.transferToFixedLength &&
      [Map.prototype, WeakMap.prototype].every(p => !p.getOrInsert && !p.getOrInsertComputed);
  `;
  await page.addInitScript({ content: removeMethods });
  // Init scripts run in documents. Apply the same conditions before the real worker module starts.
  await context.route((url) => url.pathname.endsWith("/pdf.worker.min.mjs"), async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: removeMethods + await response.text() });
  });
  await page.goto("/try");
  expect(await page.evaluate(() => Reflect.get(globalThis, "pdfMethodsRemoved"))).toBe(true);
  const preview = page.locator(".hb-pdf-canvas-wrap").first();
  await expect(preview).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
  await expect(preview.locator("canvas")).toBeVisible();
  // This sample has printed text. An empty render used to report ready too.
  const ink = await preview.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] && data[i] < 120 && data[i + 1] < 120 && data[i + 2] < 120) dark++;
    }
    return dark;
  });
  expect(ink, "The agreement text is painted before consent").toBeGreaterThan(50);
  const worker = page.workers().find((item) => new URL(item.url()).pathname.startsWith("/pdf-worker/"));
  expect(worker, "PDF.js must use the self-hosted worker").toBeDefined();
  expect(await worker!.evaluate(() => Reflect.get(globalThis, "pdfMethodsRemoved"))).toBe(true);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(preview).toHaveAttribute("data-pdf-status", "ready", { timeout: 25_000 });
  await page.getByRole("button", { name: "Next · 1 of 3" }).click();
  const name = page.getByRole("textbox", { name: "Required · Full name" });
  await name.fill("Sample Reader");
  await expect(name).toHaveValue("Sample Reader");
  await name.press("Enter");
  await expect(page.getByRole("textbox", { name: "Required · Company" })).toBeFocused();
});

test("the signing field stays clear of the label and the phone editor replaces the page list", async ({ page }) => {
  await page.goto("/try");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const list = page.locator(".hb-sign-fields-list");
  const row = list.locator("button.hb-fbox").first();
  const next = page.locator(".hb-bottombar .hb-btn-primary");
  await expect(row).toBeEnabled();
  await expectClearLabel(page, demoFields.name, "Full name");
  const phone = page.viewportSize()!.width <= 768;
  if (phone) {
    // At document bubble time React has handled the click, but the browser
    // hasn't returned from the gesture or run a deferred focus callback.
    await page.evaluate(() => document.addEventListener("click", () => {
      document.body.dataset.focusedOnClick = String(document.activeElement?.matches(".hb-sign-sheet-input"));
    }, { once: true }));
  }
  await row.click();
  const input = page.getByRole("textbox", { name: "Required · Full name" });
  await expect(input).toBeFocused();
  if (!phone) {
    await expect(list).toBeVisible();
    await expect(page.locator(".hb-sign-inline-field input")).toBeFocused();
    await expect(page.locator(".hb-sign-entry-sheet")).toHaveCount(0);
    return;
  }
  await expect(page.locator("body")).toHaveAttribute("data-focused-on-click", "true");
  await expect(input).toHaveAttribute("placeholder", "Type here");
  await expectPhoneField(page, "Required · Full name");
  await expectClearLabel(page, demoFields.name, "Full name");
  await input.fill("Mila Avery");
  await expect(page.locator(".hb-sign-field-preview")).toHaveText("Mila Avery");
  await page.getByRole("button", { name: "Close field editor" }).click();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  await expect(row).toContainText("Mila Avery");
  await page.getByRole("button", { name: "Edit on page: Full name" }).click();
  await expectPhoneField(page, "Required · Full name");
  const dismiss = await simulateSigningKeyboard(page, 315);
  await expectPhoneField(page, "Required · Full name");
  const editor = await input.elementHandle();
  await next.click();
  await expectPhoneField(page, "Required · Company");
  expect(await editor!.evaluate((element) => element === document.activeElement)).toBe(true);
  await expectClearLabel(page, demoFields.company, "Company");
  await dismiss();
  await expectPhoneField(page, "Required · Company");
  await page.keyboard.type("Cedar Grove Studio");
  await next.click();
  const signature = page.getByRole("dialog", { name: "Adopt your signature" });
  await expect(signature).toBeVisible();
  await expect(page.locator(".hb-sign-entry-sheet")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(signature).toBeHidden();
  await expect(list.getByText("Cedar Grove Studio")).toBeVisible();
  await expect(list.getByRole("button", { name: /Tap to sign/ })).toBeInViewport();
  await expectClearLabel(page, demoFields.visitorSignature, "Signature");
});

for (const mode of ["typed", "drawn"] as const) {
  test(`the public signing demo downloads the visitor's ${mode} signature without sending entries`, async ({ context, page, baseURL }) => {
    const name = mode === "typed" ? "Mila Avery" : "Riley Brooks";
    const company = mode === "typed" ? "Cedar Grove Studio" : "Maple Workshop";
    const origin = new URL(baseURL!).origin;
    expect(new URL(origin).hostname).toBe("localhost");
    const requests: { method: string; url: string; body: string | null }[] = [];
    const sockets: string[] = [];
    context.on("request", (request) => requests.push({ method: request.method(), url: request.url(), body: request.postData() }));
    page.on("websocket", (socket) => sockets.push(socket.url()));
    await context.route("**/*", (route) => {
      const request = route.request();
      return request.method() === "GET" && new URL(request.url()).origin === origin
        ? route.continue()
        : route.abort();
    });

    const response = await page.goto("/try");
    expect(response?.ok()).toBe(true);
    expect(response?.headers()["content-security-policy"]).toContain("connect-src 'self'");
    await expect(page.getByText(t("demo.ribbon"))).toBeVisible();
    const sheet = page.getByRole("region", { name: t("sign.consent.heading") });
    await expect(sheet.getByText(t("sign.consent.body"), { exact: true })).toBeVisible();
    await expect(sheet.getByText(t("demo.consentNotice"), { exact: true })).toBeVisible();
    await sheet.getByText(t("sign.consent.detailsSummary"), { exact: true }).click();
    await expect(sheet.getByRole("listitem")).toHaveText([
      t("sign.consent.bullet1"), t("sign.consent.bullet2"), t("sign.consent.bullet3"),
    ]);
    await sheet.getByText(t("sign.consent.detailsSummary"), { exact: true }).click();
    const consent = page.getByRole("checkbox");
    await expect(consent).toHaveAccessibleName(t("sign.consent.agreeCheckbox"));
    await expect(consent).toHaveAccessibleDescription(`${t("demo.consentNotice")} ${t("sign.consent.beforeContinue")}`);
    await expect(sheet.getByText(t("sign.consent.beforeContinue"), { exact: true })).toBeVisible();
    await consent.check();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Next · 1 of 3" }).click();
    const fullName = page.getByRole("textbox", { name: /full name/i });
    await fullName.fill(name);
    await fullName.press("Enter");
    const companyInput = page.getByRole("textbox", { name: /company/i });
    await companyInput.fill(company);
    await companyInput.press("Enter");

    const signature = page.getByRole("dialog", { name: "Adopt your signature" });
    await expect(signature).toBeVisible();
    if (mode === "typed") {
      await signature.getByRole("tab", { name: "Type" }).click();
      await expect(signature.getByText(/entered it/)).toHaveCount(0);
      await signature.getByRole("button", { name: "Change style" }).click();
    } else {
      await signature.getByRole("tab", { name: "Draw" }).click();
      const drawingPad = signature.getByRole("img", { name: "Signature drawing pad" });
      await expect(drawingPad.locator("line")).toHaveCount(0);
      const pad = await drawingPad.boundingBox();
      expect(pad).not.toBeNull();
      await page.mouse.move(pad!.x + 20, pad!.y + 35);
      await page.mouse.down();
      await page.mouse.move(pad!.x + 70, pad!.y + 25, { steps: 6 });
      await page.mouse.move(pad!.x + 95, pad!.y + 45, { steps: 6 });
      await page.mouse.up();
    }
    await signature.getByRole("button", { name: "Adopt and sign" }).click();
    const listStamp = page.locator(".hb-sign-fields-list .hb-fbox-stamp");
    await expect(listStamp).toBeVisible();
    await expect(listStamp.locator(mode === "drawn" ? "path.hb-drawn-stamp-ink" : "g")).not.toHaveCount(0);
    const overlay = page.locator(".hb-signature-stamp").last();
    const overlayProof = overlay.locator(".hb-signature-stamp-mark");
    await expect(overlayProof).toHaveCount(1);
    await expect(overlay).toHaveCSS("overflow", "hidden");
    await expect(overlay.locator("xpath=..")).toHaveCSS("border-bottom-width", "0px");
    const preview = await overlayProof.evaluate((group: SVGGElement) => {
      const { e: x, f: y } = group.transform.baseVal.getItem(0).matrix;
      const { a: scale } = group.transform.baseVal.getItem(1).matrix;
      return { x, y, scale };
    });
    const finishRequestIndex = requests.length;
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByRole("heading", { name: t("demo.done.title") })).toBeFocused();
    await expect(page.getByText(t("demo.done.sealNote"))).toBeVisible();
    await expect(page.getByText(t("demo.done.emailNote"))).toBeVisible();

    const copy = page.getByRole("link", { name: t("demo.done.signed") });
    await expect(copy).toHaveAttribute("href", /^blob:/);
    const [download] = await Promise.all([page.waitForEvent("download"), copy.click()]);
    expect(download.suggestedFilename()).toBe("website-redesign-fernhill-demo-copy.pdf");
    const bytes = await readFile((await download.path())!);
    const loading = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: false,
      standardFontDataUrl,
    });
    try {
      const pdf = await loading.promise;
      expect(pdf.numPages).toBe(2);
      for (let number = 1; number <= pdf.numPages; number++) {
        const sheet = await pdf.getPage(number);
        const items = (await sheet.getTextContent()).items.filter((item) => "str" in item);
        const fragments = items.map(({ str }) => str);
        const text = fragments.join(" ");
        expect(text).toContain(t("demo.pdf.notice"));
        expect(text).not.toContain("Signed with Inwitness");
        if (number === 2) {
          expect(fragments).toContain(company);
          expect(fragments.filter((entry) => entry === name)).toHaveLength(mode === "typed" ? 2 : 1);
          const field = demoFields.visitorSignature;
          const proof = items.find(({ str, transform }) => str === t("demo.pdf.signature") &&
            transform[4] >= field.x && transform[4] < field.x + field.width)!;
          expect(proof).toBeDefined();
          expect(proof.transform[4] - field.x).toBeCloseTo(preview.x);
          expect(field.y + field.height - proof.transform[5]).toBeCloseTo(preview.y);
          expect(proof.height).toBeCloseTo(preview.scale * 1000);
          expect(text).toContain(t("demo.signer"));
          expect(text).not.toMatch(/Oliver Grant|For Fernhill Studio Ltd/);
          const { fnArray } = await sheet.getOperatorList();
          expect(fnArray.includes(OPS.paintFormXObjectBegin)).toBe(mode === "drawn");
        }
      }
    } finally {
      await loading.destroy();
    }

    const finishRequests = requests.slice(finishRequestIndex);
    const unexpected = finishRequests.filter(({ method, url, body }) => {
      const asset = new URL(url);
      return method !== "GET" || body !== null || asset.origin !== origin || asset.search !== "" ||
        !(asset.pathname === sourcePath || /^\/(?:fonts\/v1\/|_next\/static\/chunks\/)/.test(asset.pathname));
    });
    expect(unexpected).toEqual([]);
    expect(finishRequests.some(({ url }) => url.endsWith("/SourceSans3%5Bwght%5D.ttf"))).toBe(true);
    expect(requests.slice(0, finishRequestIndex).some(({ url }) => url.endsWith("/SourceSans3%5Bwght%5D.ttf"))).toBe(false);

    await expect(page.getByRole("link", { name: t("demo.done.certificate") })).toHaveAttribute(
      "href", "/samples/completed/website-redesign-fernhill-certificate.pdf",
    );
    await expect(page.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/sign-up");
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/try");
    expect(await context.cookies()).toEqual([]);
    expect(await page.evaluate(async () => ({
      local: localStorage.length, session: sessionStorage.length, databases: await indexedDB.databases(),
    }))).toEqual({ local: 0, session: 0, databases: [] });

    await page.reload();
    await expect(consent).toBeVisible();
    await expect(consent).not.toBeChecked();
    expect(requests.some(({ url }) => new URL(url).pathname === sourcePath)).toBe(true);
    expect(requests.filter(({ url }) => ["/privacy", "/terms", "/dpa"].includes(new URL(url).pathname))).toEqual([]);
    expect(requests.filter(({ method, url }) => method !== "GET" || new URL(url).origin !== origin)).toEqual([]);
    expect(sockets).toEqual([]);
  });
}

test("the signing footer opens a full page in a new tab and preserves unsent consent", async ({ context, page }) => {
  const preClickLegalRequests: string[] = [];
  let clicked = false;
  context.on("request", (request) => {
    if (!clicked && ["/privacy", "/terms", "/dpa"].includes(new URL(request.url()).pathname)) {
      preClickLegalRequests.push(request.url());
    }
  });

  await page.goto("/try");
  const privacyLink = page.getByRole("navigation", { name: "Site", exact: true })
    .getByRole("link", { name: "Privacy policy", exact: true });
  const consent = page.getByRole("checkbox", { name: "I agree" });
  await consent.check();
  await expect(consent).toBeChecked();
  expect(preClickLegalRequests).toEqual([]);

  clicked = true;
  const [popup] = await Promise.all([page.waitForEvent("popup"), privacyLink.click()]);
  await expect(popup).toHaveURL(/\/privacy\/?$/u);
  await expect(popup.getByRole("heading", { name: "Privacy policy", exact: true })).toBeVisible();
  expect(await popup.evaluate(() => window.opener)).toBeNull();
  await popup.close();
  await expect(page).toHaveURL(/\/try$/u);
  await expect(consent).toBeChecked();
});
