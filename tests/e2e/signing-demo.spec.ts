import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { t } from "../../src/i18n";
import { demoFields } from "../../src/lib/data/sample/demo-signature-layout.mjs";

const sourcePath = "/samples/website-redesign-fernhill-demo.pdf";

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
      standardFontDataUrl: join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts") + "/",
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
