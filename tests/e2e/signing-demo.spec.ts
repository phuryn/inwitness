import { expect, test } from "@playwright/test";

test("the public signing demo finishes with only same-origin GET requests and no saved state", async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect(new URL(origin).hostname).toBe("localhost");
  const requests: { method: string; url: string }[] = [];
  const sockets: string[] = [];
  context.on("request", (request) => requests.push({ method: request.method(), url: request.url() }));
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
  await expect(page.getByText("Fictional agreement. Your entries stay on this page.")).toBeVisible();
  const consent = page.getByRole("checkbox");
  await consent.check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Next · 1 of 2" }).click();
  const company = page.getByRole("textbox", { name: /company/i });
  await company.fill("Fernhill Studio");
  await company.press("Enter");

  const signature = page.getByRole("dialog", { name: "Adopt your signature" });
  await expect(signature).toBeVisible();
  if (test.info().project.name.startsWith("390")) {
    await signature.getByRole("tab", { name: "Type" }).click();
  } else {
    await signature.getByRole("tab", { name: "Draw" }).click();
    const pad = await signature.getByRole("img", { name: "Signature drawing pad" }).boundingBox();
    expect(pad).not.toBeNull();
    await page.mouse.move(pad!.x + 20, pad!.y + 35);
    await page.mouse.down();
    await page.mouse.move(pad!.x + 70, pad!.y + 25, { steps: 6 });
    await page.mouse.move(pad!.x + 95, pad!.y + 45, { steps: 6 });
    await page.mouse.up();
  }
  await signature.getByRole("button", { name: "Adopt and sign" }).click();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Demo complete" })).toBeVisible();
  await expect(page.getByText("In a real agreement, Inwitness would now seal the signed PDF and email everyone involved.")).toBeVisible();
  await expect(page.getByText("These sample files are unsealed. Real agreement files carry Inwitness’s seal.")).toBeVisible();
  for (const [label, href] of [
    ["Sample signed PDF", "/samples/completed/website-redesign-fernhill-signed.pdf"],
    ["Sample certificate of completion", "/samples/completed/website-redesign-fernhill-certificate.pdf"],
  ] as const) {
    const link = page.getByRole("link", { name: label });
    await expect(link).toHaveAttribute("href", href);
    const pdf = await page.request.get(href);
    expect(pdf.ok()).toBe(true);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
  }
  await expect(page.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/sign-up");
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/try");
  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(async () => ({
    local: localStorage.length, session: sessionStorage.length, databases: await indexedDB.databases(),
  }))).toEqual({ local: 0, session: 0, databases: [] });

  await page.reload();
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  expect(requests.some(({ url }) => new URL(url).pathname === "/samples/website-redesign-fernhill.pdf")).toBe(true);
  expect(requests.filter(({ url }) => ["/privacy", "/terms", "/dpa"].includes(new URL(url).pathname))).toEqual([]);
  expect(requests.filter(({ method, url }) => method !== "GET" || new URL(url).origin !== origin)).toEqual([]);
  expect(sockets).toEqual([]);
});

test("leaving /try through a legal footer link loads a full page so Clerk sign-up works", async ({ context, page }) => {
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
  await privacyLink.scrollIntoViewIfNeeded();
  await expect(privacyLink).toBeVisible();
  await expect(page.getByRole("checkbox")).toBeEnabled();
  expect(preClickLegalRequests).toEqual([]);

  clicked = true;
  await privacyLink.click();
  await expect(page).toHaveURL(/\/privacy\/?$/u, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Privacy policy", exact: true })).toBeVisible();

  await page.getByRole("banner").getByRole("link", { name: "Start free", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-up\/?$/u, { timeout: 15_000 });
  await expect(page.locator(".cl-formFieldInput__firstName")).toBeVisible({ timeout: 15_000 });
});
