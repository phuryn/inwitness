import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setupClerkTestingToken } from "@clerk/testing/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { t } from "../../src/i18n";
import { clerkAppearance } from "../../src/lib/auth/clerk-appearance";
import { assertPinnedSupabaseHost } from "../../scripts/target-pins.mjs";
import { captureBrandMenu, productLogo } from "./brand-menu";

const directory = process.env.S1A_CAPTURE_DIR
  ? join(process.env.S1A_CAPTURE_DIR, "public-journey")
  : join(process.env.E2E_CAPTURE_DIR ?? "test-results/captures", "public-launch");
const statusUrl = "https://status.staygreen.io/inwitness";
const legal = [
  ["/privacy", "Privacy policy"],
  ["/terms", "Terms of service"],
  ["/dpa", "Data processing agreement"],
  ["/sub-processors", "Sub-processors"],
] as const;
const essentialCookies = /^(?:inwitness-theme|__clerk_(?:db_jwt(?:_[A-Za-z0-9]+)?|redirect_count|handshake)|__client(?:_uat)?(?:_[A-Za-z0-9]+)?|__session(?:_[A-Za-z0-9]+)?)$/u;

async function storage(page: Page) {
  return page.evaluate(async () => ({
    local: Object.keys(localStorage), session: Object.keys(sessionStorage),
    databases: (await indexedDB.databases()).map((value) => value.name),
  }));
}

const githubUrl = "https://github.com/phuryn/inwitness";
const publicFooter = {
  Product: ["/try", "/how-signing-works", "/pricing", "/guides/connect-chatgpt-or-claude", "/brand"],
  Help: ["/guides", "/support", statusUrl, githubUrl],
  Legal: legal.map(([href]) => href),
};

// Clerk's script loads from its own host after the page; on a loaded machine that takes longer than the default expect timeout.
async function clerkLoaded(page: Page) {
  await page.waitForFunction(() => window.Clerk?.loaded === true, null, { timeout: 30_000 });
}

async function expectClerkEdges(controls: Locator) {
  await expect(controls.first()).toBeVisible({ timeout: 15_000 });
  for (const control of await controls.all()) {
    await expect(control).toBeVisible();
    await expect.poll(() => control.evaluate((element) => {
      (document.activeElement as HTMLElement | null)?.blur();
      const style = getComputedStyle(element);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      function luminance(colors: string[]) {
        context.clearRect(0, 0, 1, 1);
        for (const color of colors) {
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3).map((value) => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const backdrop = ["white"];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        backdrop.splice(1, 0, getComputedStyle(parent).backgroundColor);
      }
      const edge = luminance([style.borderTopColor]);
      const contrast = (background: number) => (Math.max(edge, background) + 0.05) / (Math.min(edge, background) + 0.05);
      const sides = ["top", "right", "bottom", "left"];
      const fullEdge = sides.every((side) => style.getPropertyValue(`border-${side}-style`) === "solid" &&
        style.getPropertyValue(`border-${side}-width`) === "1px" &&
        style.getPropertyValue(`border-${side}-color`) === style.borderTopColor);
      return {
        fullEdge,
        noRestingShadow: style.boxShadow === "none",
        meetsContrast: Math.min(contrast(luminance(backdrop)), contrast(luminance([...backdrop, style.backgroundColor]))) >= 3,
      };
    })).toEqual({ fullEdge: true, noRestingShadow: true, meetsContrast: true });
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`Clerk auth controls have a 3:1 resting edge in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await setupClerkTestingToken({ page });
    await page.goto("/sign-in");
    await clerkLoaded(page);
    const identifier = page.locator(".cl-formFieldInput__identifier");
    await expectClerkEdges(identifier);
    await expectClerkEdges(page.locator(".cl-socialButtonsBlockButton"));
    await identifier.focus();
    await expect(identifier).toBeFocused();
    await expect.poll(() => identifier.evaluate((element) => {
      const style = getComputedStyle(element);
      return style.boxShadow !== "none" || (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0);
    })).toBe(true);

    // Render the icon layout with the same Clerk instance and appearance, without changing its provider settings.
    await page.locator(".hb-auth-clerk").evaluate((root, appearance) => {
      const mount = document.createElement("div");
      mount.id = "clerk-icon-layout";
      root.append(mount);
      window.Clerk.mountSignIn(mount, { routing: "hash", appearance: {
        ...appearance, options: { socialButtonsVariant: "iconButton" },
      } });
    }, clerkAppearance);
    await expectClerkEdges(page.locator("#clerk-icon-layout .cl-socialButtonsIconButton"));

    await page.goto("/sign-up");
    await clerkLoaded(page);
    await expectClerkEdges(page.locator(".cl-socialButtonsBlockButton"));
    await expect(page.locator(".cl-formFieldInput__firstName")).toBeVisible();
    await expectClerkEdges(page.locator(".cl-formFieldInput"));
    const email = `auth-edge-${randomUUID()}+clerk_test@example.com`;
    await page.locator(".cl-formFieldInput__firstName").fill("Alex");
    await page.locator(".cl-formFieldInput__lastName").fill("Reader");
    await page.locator("input[name=emailAddress]").fill(email);
    await page.locator("input[name=password]").fill(`Pw-${randomUUID()}!-Q`);
    await page.locator(".cl-formButtonPrimary").first().click();
    await expectClerkEdges(page.locator(".cl-otpCodeFieldInput"));
  });
}

test("P5 public pages share the site footer, use no browser storage and lead to Clerk sign-up", async ({ browser, page }) => {
  await mkdir(directory, { recursive: true });
  const targets = [
    ["/", "Inwitness: free e-signature for small organizations"],
    ...legal,
    ["/how-signing-works", "How signing works"],
    ["/try", "Agree to sign electronically"],
    ["/support", "Support"],
    ["/report/invalid", "Report this email"],
  ];
  const robots = await page.request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect((await robots.text()).trim()).toBe("User-Agent: *\nDisallow: /");
  const sitemap = await page.request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  const xml = await sitemap.text();
  expect(xml).toContain("<urlset");
  expect(xml).not.toContain("<loc>");
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  for (const [path, heading] of targets) {
    const context = await browser.newContext({ viewport: page.viewportSize()! });
    const isolated = await context.newPage();
    try {
      const response = await isolated.goto(path);
      expect(response?.ok()).toBe(true);
      expect(response?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
      const html = await response!.text();
      const head = html.split("</head>")[0];
      expect(head).toContain('<meta name="robots" content="noindex, nofollow"');
      if (path !== "/report/invalid") {
        const canonical = "https://inwitness.app" + path;
        const title = head.match(/<title>([^<]+)<\/title>/)?.[1];
        const description = head.match(/<meta name="description" content="([^"]+)"/)?.[1];
        expect(title).toBeTruthy();
        expect(description).toBeTruthy();
        titles.add(title!);
        descriptions.add(description!);
        expect(head).toContain(`<link rel="canonical" href="${canonical}"`);
        expect(head).toContain(`<meta property="og:url" content="${canonical}"`);
        expect(head).toContain('<meta property="og:image" content="https://inwitness.app/social-image.png"');
        expect(head).toContain('<meta name="twitter:card" content="summary_large_image"');
        expect(html).toMatch(/<html[^>]+lang="en"/);
        const schema = html.match(/<script[^>]+type="application\/ld\+json"[^>]*>([^<]+)<\/script>/)?.[1];
        const graph = JSON.parse(schema ?? "null")?.["@graph"];
        expect(graph).toContainEqual(expect.objectContaining({ "@type": "WebPage", url: canonical }));
        if (path === "/") {
          const publisher = { "@id": "https://inwitness.app/#organization" };
          expect(graph).toContainEqual(expect.objectContaining({
            ...publisher, "@type": "Organization", name: "HURYN Sp. z o.o.", email: "contact@inwitness.app",
            sameAs: ["https://github.com/phuryn/inwitness"],
          }));
          expect(graph).toContainEqual(expect.objectContaining({ "@type": "WebSite", publisher }));
          expect(graph).toContainEqual(expect.objectContaining({
            "@type": "SoftwareApplication", publisher, sameAs: [
              "https://claude.ai/directory/connectors/inwitness", "https://www.g2.com/products/inwitness/reviews",
              "https://www.capterra.com/p/10323265/Inwitness/", "https://www.getapp.com/all-software/a/inwitness/",
              "https://www.softwareadvice.com/product/830809-Inwitness/", "https://toolradar.com/tools/inwitness",
            ],
          }));
          const video = { "@id": "https://inwitness.app/#demo-film" };
          expect(graph).toContainEqual({
            ...video, "@type": "VideoObject", name: "Inwitness: free e-signature for small organizations",
            description: "An 80-second tour of Inwitness: upload a PDF or Word file, add who signs, send it, and everyone gets the sealed PDF with a certificate. You can also ask Claude to write and send an agreement. Free for your whole organization.",
            thumbnailUrl: "https://inwitness.app/films/inwitness-demo-poster.jpg",
            contentUrl: "https://inwitness.app/films/inwitness-demo.mp4",
            uploadDate: "2026-12-26", duration: "PT1M20S", inLanguage: "en", publisher,
          });
          expect(graph).toContainEqual(expect.objectContaining({ "@type": "WebPage", url: canonical, video }));
        } else {
          expect(graph).not.toContainEqual(expect.objectContaining({ "@type": "VideoObject" }));
        }
      }
      await expect(isolated.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      if (path === "/how-signing-works") {
        await expect(isolated.getByRole("link", { name: "Download and check a signed PDF, step by step" }))
          .toHaveAttribute("href", "/guides/download-and-check-the-signed-pdf");
      }
      expect(await storage(isolated)).toEqual({ local: [], session: [], databases: [] });
      expect((await context.cookies(isolated.url())).every(({ name }) => essentialCookies.test(name))).toBe(true);
      const footer = isolated.getByRole("navigation", { name: "Site", exact: true });
      const signerFooter = path === "/try";
      const publicFooterLinks = signerFooter ? ["/privacy", "/terms"] : Object.values(publicFooter).flat();
      expect(await footer.getByRole("link").evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href"))))
        .toEqual(publicFooterLinks);
      if (!signerFooter) {
        for (const [label, hrefs] of Object.entries(publicFooter)) {
          expect(await footer.getByRole("group", { name: label }).getByRole("link")
            .evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")))).toEqual(hrefs);
        }
      }
      for (const link of await (signerFooter ? footer.getByRole("link") : footer.locator('a[href^="https:"]')).all()) {
        await expect(link).toHaveAttribute("rel", "noopener noreferrer");
        await expect(link).toHaveAttribute("target", "_blank");
      }
      if (path === "/" || legal.some(([href]) => path === href)) {
        const name = path === "/" ? "landing" : path.slice(1);
        for (const colorScheme of ["light", "dark"] as const) {
          await isolated.emulateMedia({ colorScheme });
          await isolated.evaluate(() => document.fonts.ready);
          expect(await isolated.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
          await isolated.screenshot({ path: join(directory, `${name}-${page.viewportSize()!.width}-${colorScheme}.png`), animations: "disabled" });
          if (path === "/") {
            await isolated.locator("#demo-film").screenshot({
              path: join(directory, `landing-film-${page.viewportSize()!.width}-${colorScheme}.png`), animations: "disabled",
            });
            await isolated.evaluate(() => window.scrollTo(0, 0));
          }
        }
      }
    } finally { await context.close(); }
  }
  expect(titles.size).toBe(8);
  expect(descriptions.size).toBe(8);

  const landing = await page.goto("/");
  const head = (await landing!.text()).split("</head>")[0];
  expect(head).toMatch(/<link rel="icon" href="\/icon\.svg[?"]/);
  expect(head).toMatch(/<link rel="apple-touch-icon" href="\/apple-icon\.png[?"]/);
  const favicon = await page.request.get("/favicon.ico");
  expect(favicon.status()).toBe(200);
  expect(favicon.headers()["content-type"]).toMatch(/^image\/(?:x-icon|vnd\.microsoft\.icon)\b/i);
  const iconHref = await page.locator('head link[rel="icon"][type="image/svg+xml"]').getAttribute("href");
  const icon = await page.request.get(iconHref!);
  expect(icon.status()).toBe(200);
  expect(icon.headers()["content-type"]).toContain("image/svg+xml");
  expect(await page.evaluate((source) => {
    const svg = new DOMParser().parseFromString(source, "image/svg+xml");
    return svg.documentElement.localName === "svg" && !svg.querySelector("parsererror");
  }, await icon.text())).toBe(true);
  const banner = page.getByRole("banner");
  await captureBrandMenu(page, "public", true);
  await expect(banner.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await expect(banner.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/sign-up");
  await expect(page.locator("#pricing").getByText("500 agreements a month, 50 a day by default", { exact: true })).toBeVisible();
  const hero = page.getByRole("region", { name: "Inwitness: free e-signature for small organizations" });
  await expect(hero.getByText("Free for your whole organization: 500 agreements a month, 50 a day by default. No credit card.")).toBeVisible();
  await expect(hero.getByText("Inwitness uses your Google account only to let you sign in.")).toBeVisible();
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://inwitness.app/social-image.png");
  expect((await page.request.get("/social-image.png")).headers()["content-type"]).toContain("image/png");
  expect((await page.request.get("/sign-up")).headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await hero.getByRole("link", { name: "Start free" }).click();
  await expect(page).toHaveURL(/\/sign-up\/?$/u);
  await expect(page.locator(".cl-formFieldInput__firstName")).toBeVisible();
  await captureBrandMenu(page, "sign-up");
  expect((await page.context().cookies(page.url())).every(({ name }) => essentialCookies.test(name))).toBe(true);
  const stores = await storage(page);
  expect(stores.local.every((name) => /^__clerk_(?:environment|protect_(?:pid|st:.*))$/u.test(name))).toBe(true);
  expect(stores).toMatchObject({ session: [], databases: [] });

  await page.goto("/sign-in");
  await expect(page.locator(".cl-formFieldInput__identifier")).toBeVisible();
  await captureBrandMenu(page, "sign-in");

  for (const [href, heading] of legal) {
    await page.goto("/sign-up");
    await page.getByRole("navigation", { name: "Site", exact: true }).locator(`a[href="${href}"]`).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page).toHaveURL(new URL(href, landing!.url()).href);
  }
});

test("the sub-processors page shows the provider table and links to the privacy policy", async ({ page }) => {
  const response = await page.goto("/sub-processors");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Sub-processors", level: 1 })).toBeVisible();
  await expect(page.getByRole("table", { name: "Sub-processors" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Privacy policy" }).click();
  await expect(page).toHaveURL("/privacy");
  await expect(page.getByRole("heading", { name: "Sign in with Google" })).toBeVisible();
  await expect(page.getByText(/openid, email, profile/)).toBeVisible();
});

test("an attributed landing or pricing visit carries its source into Clerk without browser tracking storage", async ({ page }) => {
  for (const [path, referer, source] of [
    ["/?utm_source=fixture-newsletter", "https://search.example.test/search?q=private", "fixture-newsletter"],
    ["/pricing", "https://directory.example.test/path?private=1", "directory.example.test"],
  ]) {
    await page.goto(path, { referer });
    const links = page.locator('a[href^="/sign-up"]');
    expect(await links.count()).toBeGreaterThan(1);
    for (const href of await links.evaluateAll((elements) => elements.map((element) => element.getAttribute("href")))) {
      expect(href).toBe(`/sign-up?utm_source=${source}`);
    }
    expect(await storage(page)).toEqual({ local: [], session: [], databases: [] });
    expect((await page.context().cookies(page.url())).every(({ name }) => essentialCookies.test(name))).toBe(true);
  }
  await page.getByRole("main").getByRole("link", { name: "Start free" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/sign-up" && url.searchParams.get("redirect_url") === "/agreements?signup_source=directory.example.test");
  await expect(page.locator(".cl-formFieldInput__firstName")).toBeVisible();
});

async function expectGuidePicturePopup(page: Page, picture: Locator, expectedCrop?: string) {
  const image = picture.getByRole("img");
  await image.scrollIntoViewIfNeeded();
  const currentSrc = () => image.evaluate((img: HTMLImageElement) => img.currentSrc);
  await expect.poll(currentSrc).toMatch(/\/guide-pictures\/[^/]+\.webp$/u);
  if (expectedCrop) {
    await expect.poll(async () => new URL(await currentSrc()).pathname.replace(/-(?:light|dark)(?:@2x)?\.webp$/u, ""))
      .toBe(`/guide-pictures/${expectedCrop}`);
  }
  const fullSize = (await currentSrc()).replace(/(?:@2x)?\.webp$/u, "@2x.webp");
  await expect(picture).toHaveAttribute("href", new URL(fullSize).pathname);
  const [popup, response] = await Promise.all([
    page.waitForEvent("popup"),
    page.context().waitForEvent("response", (response) => response.url() === fullSize && response.request().isNavigationRequest()),
    picture.click(),
  ]);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^image\/webp\b/u);
  await expect(popup).toHaveURL(fullSize);
  await popup.close();
}

test("the public guides link to each article and reflow in a single column", async ({ page }) => {
  const viewport = page.viewportSize()!;
  if (viewport.width < 768) await page.setViewportSize({ ...viewport, width: 320 });

  async function checkLayout(selector: string) {
    await page.evaluate(() => document.fonts.ready);
    const { clientWidth, scrollWidth } = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(scrollWidth).toBe(clientWidth);
    for (const link of await page.locator("main .hb-prose-link, main .hb-crumbs a").all()) {
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    const blocks = await page.locator(selector).evaluateAll((elements) =>
      elements.map((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, top, bottom };
      }),
    );
    expect(blocks.length).toBeGreaterThan(0);
    for (const [index, block] of blocks.entries()) {
      expect(block.left).toBe(blocks[0].left);
      expect(block.right).toBeLessThanOrEqual(clientWidth);
      if (index > 0) expect(block.top).toBeGreaterThanOrEqual(blocks[index - 1].bottom);
    }
  }

  async function checkMetadata(path: string, title: string) {
    const response = await page.request.get(path);
    expect(response.status()).toBe(200);
    expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    const head = (await response.text()).split("</head>")[0];
    expect(head).toContain(`<title>${title} · Inwitness</title>`);
    expect(head).toContain('<meta name="description" content="');
    expect(head).toContain(`<link rel="canonical" href="https://inwitness.app${path}"`);
    expect(head).toContain(`<meta property="og:url" content="https://inwitness.app${path}"`);
    expect(head).toContain('<meta property="og:image" content="https://inwitness.app/social-image.png"');
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image"');
  }

  await checkMetadata("/guides", "Guides");
  await page.goto("/guides");
  await expect(page.getByRole("heading", { name: "Guides", exact: true })).toBeVisible();
  await checkLayout("main li");
  const cards = page.getByRole("main").getByRole("listitem");
  await expect(cards).toHaveCount(6);
  for (const card of await cards.all()) await expect(card.getByRole("link")).toHaveCount(1);
  const guideLinks = cards.getByRole("heading", { level: 2 }).getByRole("link");
  const guides = await guideLinks.evaluateAll((links) =>
    links.map((link) => ({ path: link.getAttribute("href")!, title: link.textContent! })),
  );
  for (const guide of guides) {
    expect(guide.title).toMatch(/^How to /u);
    await checkMetadata(guide.path, guide.title);
    await cards.getByRole("heading", { level: 2, name: guide.title, exact: true }).getByRole("link").click();
    await expect(page.getByRole("heading", { name: guide.title, level: 1 })).toBeVisible();
    if (guide.path === "/guides/send-an-agreement-for-signature") {
      await expect(page.getByText(t("guides.pdfImageTooLarge"), { exact: true })).toBeVisible();
    }
    await checkLayout("main article > section");
    const pictures = page.getByRole("article", { name: guide.title }).getByRole("link", { name: /^Open full-size image\./u });
    expect(await pictures.count()).toBeGreaterThan(0);
    for (const picture of await pictures.all()) await expectGuidePicturePopup(page, picture);
    await page.getByRole("main").getByRole("link", { name: "Guides", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Guides", exact: true })).toBeVisible();
  }
  expect((await page.request.get("/guides/unknown-guide")).status()).toBe(404);
});

test("guide picture popups follow the field editor and workspace drawer breakpoints", async ({ page }) => {
  for (const { path, step, crop, breakpoint, widths } of [
    { path: "send-an-agreement-for-signature", step: "Place fields on the document", crop: "send-fields",
      breakpoint: 1080, widths: [390, 768, 1080, 1081] },
    { path: "connect-chatgpt-or-claude", step: "Before you connect", crop: "connect-workspace",
      breakpoint: 900, widths: [390, 900, 901] },
  ]) {
    await page.goto(`/guides/${path}`);
    const picture = page.getByRole("heading", { name: step, exact: true })
      .locator("..").getByRole("link", { name: /^Open full-size image\./u });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await expectGuidePicturePopup(page, picture, width <= breakpoint ? `${crop}-mobile` : crop);
    }
  }
});

test("tip and caution notes use the same frame and keep their icon colours", async ({ page }) => {
  for (const [slug, tone, iconToken] of [
    ["download-and-check-the-signed-pdf", "tip", "--hb-color-accent"],
    ["connect-chatgpt-or-claude", "caution", "--hb-color-warn"],
  ] as const) {
    await page.goto(`/guides/${slug}`);
    const note = page.locator(`.hb-guide-note[data-tone=${tone}]`);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(note).toBeVisible();
      const expected = await note.evaluate((element, token) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--hb-color-line)";
        probe.style.backgroundColor = `var(${token})`;
        probe.style.borderRadius = "var(--hb-radius-md)";
        element.append(probe);
        const css = getComputedStyle(probe);
        const values = { border: css.color, radius: css.borderTopLeftRadius, icon: css.backgroundColor };
        probe.remove();
        return values;
      }, iconToken);
      for (const side of ["top", "right", "bottom", "left"]) {
        await expect(note).toHaveCSS(`border-${side}`, `1px solid ${expected.border}`);
      }
      await expect(note).toHaveCSS("border-top-left-radius", expected.radius);
      await expect(note.locator(".hb-icon")).toHaveCSS("color", expected.icon);
    }
  }
});

test("the signed-in public header and menu show a single primary agreement link", async ({ page }) => {
  // The public header uses this Clerk marker to select its signed-in label.
  await page.addInitScript(() => { document.cookie = "__client_uat=1; path=/"; });
  await page.goto("/guides");
  await page.evaluate(() => document.fonts.ready);
  const header = page.getByRole("banner");
  const home = header.getByRole("link", { name: "Agreements", exact: true });
  await expect(home).toHaveAttribute("href", "/agreements");
  await expect(home).toBeInViewport({ ratio: 1 });
  await expect(header.getByRole("link", { name: /^(Sign in|Start free)$/u })).toHaveCount(0);
  if (page.viewportSize()!.width === 390) {
    await header.getByRole("button", { name: "Menu", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(menu.getByRole("link", { name: "Go to agreements" })).toHaveAttribute("href", "/agreements");
    await expect(menu.getByRole("link", { name: /^(Sign in|Start free)$/u })).toHaveCount(0);
  }
});

test("the public response HTML selects account actions from the request cookie", async ({ page }) => {
  const signedOut = [["/sign-in", "Sign in"], ["/sign-up", "Start free"]];
  for (const [cookie, expected] of [
    ["", [signedOut, signedOut]],
    ["__client_uat=0", [signedOut, signedOut]],
    ["__client_uat=1733190000", [[["/agreements", "Agreements"]], [["/agreements", "Go to agreements"]]]],
  ] as const) {
    // A raw HTML fetch with Accept: */* avoids Clerk's document handshake for a marker-only request.
    const response = await page.request.get("/guides", {
      headers: { accept: "*/*", ...(cookie ? { cookie } : {}) }, maxRedirects: 0,
    });
    expect(response.status()).toBe(200);
    const actions = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      return [".hb-site-actions a", ".hb-site-menu-account a"].map((selector) =>
        Array.from(doc.querySelectorAll(selector), (link) => [link.getAttribute("href"), link.textContent?.trim()]),
      );
    }, await response.text());
    expect(actions).toEqual(expected);
  }
});

test.describe("public theme switch without JavaScript", () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });

  for (const override of [undefined, "light", "dark"] as const) {
    test(`names the next theme with ${override ?? "no"} theme cookie`, async ({ page, context, baseURL, colorScheme }) => {
      if (override) await context.addCookies([{ name: "inwitness-theme", value: override, url: baseURL! }]);
      const theme = override ?? (colorScheme === "dark" ? "dark" : "light");
      const action = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

      const response = await page.goto("/guides");
      expect(response?.status()).toBe(200);
      await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
      const toggle = page.getByRole("banner").locator("button.hb-site-theme");
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAccessibleName(action);
      await expect(toggle.getByText(action, { exact: true })).toHaveAttribute("title", action);
    });
  }
});

test("landing sections stay in place and the public header fits at 320 pixels", async ({ page }) => {
  await page.goto("/");
  const sections = [
    ["hero", "Inwitness: free e-signature for small organizations"],
    ["demo-film", "Watch Inwitness in action"],
    ["signer-journey", "What your signer sees"],
    ["sending", "How sending works"],
    ["assistants", "Send from Claude"],
    ["proof", "Proof you can check"],
    ["law", "Electronic signatures and the law"],
    ["pricing", "Free for your whole organization"],
    ["data", "EU document storage and preparation"],
    ["faq", "Frequently asked questions"],
    ["start", "Send your first agreement"],
  ] as const;
  expect(await page.locator(".hb-landing > section").evaluateAll((elements) => elements.map(({ id }) => id)))
    .toEqual(sections.map(([id]) => id));
  for (const [anchor, heading] of sections) {
    await expect(page.getByRole("region", { name: heading, exact: true })).toHaveAttribute("id", anchor);
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    })).toBe(0);
    const header = page.getByRole("banner");
    await expect(header.getByRole("link", { name: "Start free" })).toBeInViewport({ ratio: 1 });
    await expect(header.getByRole("button", { name: "Menu", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(header.getByRole("navigation")).toHaveCount(0);
    await expect(header.getByRole("link", { name: "Sign in" })).toHaveCount(width === 320 ? 0 : 1);
  }
  await expect(page.getByRole("link", { name: "Help for signers", exact: true })).toHaveAttribute("href", "/for-signers");
  await page.getByRole("link", { name: "Try signing a sample", exact: true }).click();
  await expect(page).toHaveURL(/\/try$/);
});

test("the landing film waits for playback and serves same-origin English captions", async ({ page }) => {
  const posterPath = "/films/inwitness-demo-poster.jpg";
  const videoPath = "/films/inwitness-demo.mp4";
  const captionsPath = "/films/inwitness-demo.en.vtt";
  const filmRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/films/")) filmRequests.push(pathname);
  });
  const [poster] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === posterPath),
    page.goto("/"),
  ]);
  expect(poster.status()).toBe(200);
  expect(poster.headers()["content-type"]).toMatch(/^image\/jpeg\b/u);

  const video = page.locator("#demo-film video");
  await expect(video).toBeVisible();
  await expect(video).toHaveAccessibleName("Watch Inwitness in action");
  await expect(video).toHaveAttribute("controls", "");
  await expect(video).toHaveAttribute("preload", "none");
  await expect(video).toHaveAttribute("poster", posterPath);
  await expect(video).toHaveAttribute("playsinline", "");
  await expect(video).not.toHaveAttribute("autoplay");
  await expect(video).not.toHaveAttribute("muted");
  await expect(video).not.toHaveAttribute("loop");
  await expect(video.locator("source[type='video/mp4']")).toHaveAttribute("src", videoPath);
  const captions = video.locator("track[kind='captions'][srclang='en'][label='English']");
  await expect(captions).toHaveAttribute("src", captionsPath);
  await expect(captions).not.toHaveAttribute("default");
  const before = (await video.boundingBox())!;
  expect(before.width / before.height).toBeCloseTo(16 / 9, 2);
  expect(filmRequests).toEqual([posterPath]);

  await page.getByRole("link", { name: "Try signing a sample", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Help for signers", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(video).toBeFocused();
  await page.keyboard.press("Space");
  // Playback can take several seconds to start while the suite's other pages load in parallel.
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 15_000 }).toBeGreaterThan(0);
  expect(filmRequests).toContain(videoPath);
  expect(await video.boundingBox()).toMatchObject({ width: before.width, height: before.height });

  const [vtt] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === captionsPath),
    captions.evaluate((element: HTMLTrackElement) => { element.track.mode = "showing"; }),
  ]);
  expect(vtt.status()).toBe(200);
  expect(vtt.headers()["content-type"]).toMatch(/^text\/vtt\b/u);
  expect(vtt.headers()["content-security-policy"]).toBeUndefined();
  await expect.poll(() => captions.evaluate((element: HTMLTrackElement) => element.track.cues?.length)).toBe(22);

  const range = await page.request.get(videoPath, { headers: { Range: "bytes=0-1" }, maxRedirects: 0 });
  expect(range.status()).toBe(206);
  expect(range.headers()["content-type"]).toMatch(/^video\/mp4\b/u);
  expect(range.headers()["content-range"]).toMatch(/^bytes 0-1\/\d+$/u);
  expect(range.headers()["content-security-policy"]).toBeUndefined();
  expect((await range.body()).length).toBe(2);
});

test("the phone menu opens, holds focus and scroll, and closes by mouse, keyboard and navigation", async ({ page }) => {
  test.skip(page.viewportSize()!.width !== 390, "The desktop header shows all destinations without a menu.");
  await page.goto("/guides");
  const trigger = page.getByRole("button", { name: "Menu", exact: true });
  const menu = page.getByRole("dialog", { name: "Menu" });
  const close = menu.getByRole("button", { name: "Close menu" });

  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(menu).toBeVisible();
  expect(await menu.evaluate((dialog) => dialog.matches(":modal"))).toBe(true);
  await expect(close).toBeFocused();
  const initialScroll = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 500);
  await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
  expect(await page.evaluate(() => window.scrollY)).toBe(initialScroll);
  expect(await menu.getByRole("link").or(menu.getByRole("button")).evaluateAll((controls) =>
    controls.every((control) => control.getBoundingClientRect().height >= 44))).toBe(true);
  await close.click();
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Space");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  await trigger.click();
  await expect(menu.getByRole("link", { name: "Guides" })).toHaveAttribute("aria-current", "page");
  await menu.getByRole("link", { name: "Pricing" }).click();
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL("/pricing");
  await trigger.click();
  await expect(menu.getByRole("link", { name: "Pricing" })).toHaveAttribute("aria-current", "page");
});

test("every visible header or menu link reaches a dedicated page heading", async ({ page }) => {
  const phone = page.viewportSize()!.width === 390;
  const targets = [
    ["Inwitness", "/", t("landing.hero.heading")],
    ["Try it", "/try", t("sign.consent.heading")],
    ["How it works", "/how-signing-works", "How signing works"],
    ["For signers", "/for-signers", t("landing.nav.signers")],
    ["The law", "/the-law", t("landing.law.heading")],
    ["Guides", "/guides", t("guides.title")],
    ["Pricing", "/pricing", t("landing.nav.pricing")],
    ["Sign in", "/sign-in", t("signin.heading")],
    ["Start free", "/sign-up", t("signup.heading")],
  ] as const;
  for (const [label, href, heading] of targets) {
    await page.goto(href === "/guides" ? "/pricing" : "/guides");
    const header = page.getByRole("banner");
    const trigger = header.getByRole("button", { name: "Menu", exact: true });
    if (phone) await trigger.click();
    else {
      await expect(trigger).toBeHidden();
      await expect(header.getByRole("navigation").getByRole("link", { name: href === "/guides" ? "Pricing" : "Guides" }))
        .toHaveAttribute("aria-current", "page");
    }
    const surface = phone ? page.getByRole("dialog", { name: "Menu" }) : header;
    await expect(surface.getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href);
    await surface.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(href);
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
  }
});

test("pricing displays the configured organization limits from the same source as the landing page", async ({ page }) => {
  const url = new URL("/rest/v1/agreement_limit_defaults?select=daily_limit,monthly_limit&singleton=eq.true",
    assertPinnedSupabaseHost(process.env, "DEV_SUPABASE_HOST", "browser tests"));
  const response = await fetch(url, { headers: { apikey: process.env.SUPABASE_SECRET_KEY! } });
  const body = await response.text();
  expect(response.ok, `limit defaults: HTTP ${response.status} ${body.slice(0, 200)}`).toBe(true);
  const [{ daily_limit: daily, monthly_limit: monthly }] = JSON.parse(body);
  expect(typeof daily).toBe("number");
  expect(typeof monthly).toBe("number");
  const limits = t("landing.pricing.limits", { daily, monthly });
  const counting = "Each agreement you send counts once, however many people sign it. Signing what others send you never counts.";
  const colleagues = "Invite every colleague at no extra cost. No card.";

  await page.goto("/");
  const pricing = page.locator("#pricing");
  await expect(pricing.getByText(limits, { exact: true })).toBeVisible();
  await expect(pricing.getByText("Only a free version exists today. There is no trial that ends.")).toBeVisible();
  await expect(pricing.getByText(counting, { exact: true })).toBeVisible();
  await expect(pricing.getByText(colleagues, { exact: true })).toBeVisible();
  await pricing.getByRole("link", { name: "See pricing details" }).click();
  await expect(page).toHaveURL("/pricing");
  await expect(page.getByRole("main").getByText(limits, { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText(counting, { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText(colleagues, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Contact support" })).toHaveAttribute("href", "/support");
});

test("the landing artwork and theme cookie follow the device and explicit choices", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await page.context().clearCookies();
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    const visibleHero = page.locator("#hero .hb-landing-picture img:visible");
    const visibleProof = page.locator("#proof .hb-landing-picture a:visible");
    await expect(visibleHero).toHaveAttribute("data-picture-theme", scheme);
    await expect(visibleProof).toHaveAttribute("href", new RegExp(`pic-04-certificate-proof-${scheme}@2x\\.webp$`));
    await expect(page.locator("#signer-journey .hb-landing-picture img:visible")).toHaveCount(6);

    const override = scheme === "light" ? "dark" : "light";
    const phone = page.viewportSize()!.width === 390;
    if (phone) await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: `Switch to ${override} theme`, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", override);
    const saved = (await page.context().cookies(page.url())).find(({ name }) => name === "inwitness-theme");
    expect(saved).toMatchObject({ value: override, path: "/", sameSite: "Lax" });
    expect(saved!.expires).toBeGreaterThan(Date.now() / 1000 + 364 * 86400);
    if (phone) await page.getByRole("button", { name: "Close menu" }).click();
    await expect(visibleHero).toHaveAttribute("data-picture-theme", override);
    await expect(visibleProof).toHaveAttribute("href", new RegExp(`pic-04-certificate-proof-${override}@2x\\.webp$`));

    if (phone) await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: `Switch to ${scheme} theme`, exact: true }).click();
    if (phone) await page.getByRole("button", { name: "Close menu" }).click();
    expect(await page.locator("html").getAttribute("data-theme")).toBeNull();
    expect((await page.context().cookies(page.url())).some(({ name }) => name === "inwitness-theme")).toBe(false);
    await page.emulateMedia({ colorScheme: override });
    await expect(visibleHero).toHaveAttribute("data-picture-theme", override);
  }
});

test("the browser keeps its logo context menu without the Popover API", async ({ page }) => {
  await page.goto("/privacy");
  const logo = productLogo(page);
  await logo.click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Brand files" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(logo).toBeFocused();
  await page.evaluate(() => { Reflect.deleteProperty(HTMLElement.prototype, "showPopover"); });
  expect(await logo.evaluate((link) => link.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2,
  })))).toBe(true);
  await expect(page.getByRole("menu", { name: "Brand files" })).toHaveCount(0);
});

test("logo context menu serves the public brand files and keeps home navigation", async ({ page }) => {
  await page.goto("/privacy");
  const logo = productLogo(page);
  await logo.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Brand files" });
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText([
    "Copy logo as SVG", "Download logo (SVG)", "Download logo for dark backgrounds (SVG)", "Download brand kit (.zip)",
  ]);
  for (const [index, type] of [[1, /^image\/svg\+xml\b/], [2, /^image\/svg\+xml\b/], [3, /^application\/zip\b/]] as const) {
    await expect(items.nth(index)).toHaveAttribute("download", "");
    const response = await page.request.get((await items.nth(index).getAttribute("href"))!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(type);
    if (index === 3) {
      const files = unzipSync(await response.body());
      expect(Object.keys(files)).toEqual([
        "inwitness-mark.svg", ...[64, 128, 256, 512, 1024].map((size) => `inwitness-mark-${size}.png`),
        "inwitness-logo.svg", ...[512, 1024, 2048].map((size) => `inwitness-logo-${size}.png`),
        "inwitness-logo-dark.svg", ...[512, 1024, 2048].map((size) => `inwitness-logo-dark-${size}.png`), "README.txt",
      ]);
    }
  }
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(logo).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await expect(items.first()).toBeFocused();
  const logoBounds = await logo.boundingBox();
  const keyboardMenu = await menu.boundingBox();
  expect(keyboardMenu!.y).toBeCloseTo(logoBounds!.y + logoBounds!.height, 0);
  await page.mouse.click(page.viewportSize()!.width - 10, page.viewportSize()!.height - 10);
  await expect(menu).toHaveCount(0);
  await expect(logo).toBeFocused();
  await logo.click();
  await expect(page).toHaveURL("/");
  await captureBrandMenu(page, "public", true);

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await logo.click({ button: "right" });
  await items.first().click();
  await expect(menu.getByRole("status")).toHaveText("Logo copied.");
  const expected = await (await page.request.get("/brand/inwitness-logo.svg")).text();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard.replaceAll("\r\n", "\n")).toBe(expected.replaceAll("\r\n", "\n"));
  await page.goto("/sign-in");
  await logo.press("ContextMenu");
  await expect(items).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(logo).toBeFocused();
  await logo.click();
  await expect(page).toHaveURL("/");
});

test("discovery gets theme colours, a manifest and a bounded component health response", async ({ page }) => {
  const response = await page.goto("/");
  const head = (await response!.text()).split("</head>")[0];
  expect(head).toContain('<link rel="manifest" href="/manifest.webmanifest"');
  const themes = await page.evaluate((source) => {
    const raw = new DOMParser().parseFromString(`${source}</head>`, "text/html");
    return [...raw.querySelectorAll<HTMLMetaElement>('head meta[name="theme-color"]')]
      .map((tag) => [tag.media, tag.content]);
  }, head);
  expect(themes).toEqual([
    ["(prefers-color-scheme: light)", "#2447C2"], ["(prefers-color-scheme: dark)", "#8EA6F4"],
  ]);
  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.status()).toBe(200);
  expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
  const details = await manifest.json();
  expect(details).toMatchObject({ name: "Inwitness", short_name: "Inwitness", start_url: "/", display: "browser", theme_color: "#2447C2", background_color: "#FFFFFF" });
  expect(details.icons.map(({ sizes, purpose }: { sizes: string; purpose: string }) => [sizes, purpose])).toEqual([
    ["any", "any"], ["192x192", "any"], ["512x512", "maskable"],
  ]);
  for (const { src, type } of details.icons) {
    const icon = await page.request.get(src);
    expect(icon.status()).toBe(200);
    expect(icon.headers()["content-type"]).toContain(type);
  }

  const samples = [];
  for (let index = 0; index < 3; index += 1) {
    const start = performance.now();
    const health = await page.request.get("/health");
    const elapsed = Math.round(performance.now() - start);
    expect(health.status()).toBe(503);
    expect(health.headers()["cache-control"]).toContain("no-store");
    const body = await health.json();
    expect(body).toStrictEqual({
      ok: false, database: { ok: true }, email: { ok: true, oldestDueAgeSeconds: body.email.oldestDueAgeSeconds },
      seal: { ok: true }, storage: { ok: true }, conversion: { ok: false },
    });
    expect(elapsed).toBeLessThan(3_000);
    samples.push({ elapsed, body });
  }
  console.log(`Local health (${test.info().project.name}): ${JSON.stringify(samples)}`);
});

test("the footer keeps compact rows under a mouse, 44 px rows on touch, and headings one full row above their links", async ({ browser }) => {
  for (const touch of [false, true]) {
    const context = await browser.newContext(touch
      ? { viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true }
      : { viewport: { width: 1440, height: 900 }, hasTouch: false });
    const page = await context.newPage();
    await page.goto("/");
    expect(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)).toBe(!touch);
    const groups = page.getByRole("navigation", { name: "Site", exact: true }).getByRole("group");
    for (const group of await groups.all()) {
      const boxes = await group.locator(".hb-site-foot-heading, a").evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect()).map(({ top, height }) => ({ centre: top + height / 2, height })));
      const [heading, ...links] = boxes;
      for (const { height } of boxes) {
        if (touch) expect(height).toBeGreaterThanOrEqual(44);
        else {
          expect(height).toBeGreaterThanOrEqual(24);
          expect(height).toBeLessThan(44);
        }
      }
      expect(Math.abs(heading.height - links[0].height)).toBeLessThanOrEqual(1);
      const steps = boxes.slice(1).map(({ centre }, index) => centre - boxes[index].centre);
      for (const step of steps) expect(Math.abs(step - steps[0])).toBeLessThanOrEqual(1);
    }
    await context.close();
  }
});
