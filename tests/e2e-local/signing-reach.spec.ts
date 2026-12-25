import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { withLocalPreviewApp } from "./local-preview-app";
import { expectPhoneField, simulateSigningKeyboard } from "../e2e/signing-sheet";

const junk = "If a signer can't find the email, ask them to check their junk folder.";
const hint = "Signing link not opened yet. A reminder may land in junk too, so ask Jonas directly.";
const consent = "This doesn't sign anything yet. Next, you can read the whole document.";
const certificate = "The certificate shows who signed, when they signed, and how they were identified.";

test("signer reach and reminder screens at phone and desktop widths in both themes", async ({ browser }, info) => {
  test.setTimeout(600_000);
  await withLocalPreviewApp(browser, info, async ({ origin }) => {
    for (const width of [390, 1280]) {
      for (const colorScheme of ["light", "dark"] as const) {
        const context = await browser.newContext({
          viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme,
          deviceScaleFactor: width === 390 ? 2 : 1, timezoneId: "Europe/Warsaw",
        });
        await context.addCookies([{ name: "__clerk_db_jwt", value: "local-development-browser", url: origin }]);
        await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const page = await context.newPage();
        const screen = (name: string, search = "") => page.goto(`${origin}/sign/reach-fixture?screen=${name}${search}`);
        async function capture(name: string) {
          await page.evaluate(() => document.fonts.ready);
          expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBe(width);
          const fileName = `${name}-${width === 390 ? "phone" : "desktop"}-${colorScheme}.png`;
          const path = process.env.SIGNING_REACH_SHOTS ? join(process.env.SIGNING_REACH_SHOTS, fileName) : info.outputPath(fileName);
          await page.screenshot({ path, fullPage: true, animations: "disabled", style: "nextjs-portal { display: none; }" });
        }
        try {
          await page.clock.setFixedTime(new Date("2026-12-25T09:05:00Z"));
          await screen("post-send", "&justSent=1");
          await expect(page.getByText(junk, { exact: true })).toBeVisible();
          await expect(page.getByText("You can remind Jonas from 26 Dec, 09:53", { exact: true })).toBeVisible();
          await expect(page.getByText("Automatic reminders every 3 days. Next: 28 Dec, 09:53", { exact: true })).toBeVisible();
          await capture("post-send");
          await page.getByRole("button", { name: "Dismiss" }).click();
          await expect(page.getByText(junk, { exact: true })).toHaveCount(0);

          await screen("queued", "&justSent=1");
          await expect(page.getByText("Signing emails are queued", { exact: true })).toBeVisible();
          await expect(page.getByText(junk, { exact: true })).toHaveCount(0);
          await screen("internal", "&justSent=1");
          await expect(page.getByText("Sent to Jonas Weber", { exact: true })).toBeVisible();
          await expect(page.getByText(junk, { exact: true })).toHaveCount(0);

          await page.clock.setFixedTime(new Date("2026-12-26T09:15:00Z"));
          await screen("detail");
          await expect(page.getByText(hint, { exact: true })).toBeVisible();
          await expect(page.getByText("Signing link opened", { exact: true })).toBeVisible();
          await expect(page.locator("time[datetime='2026-12-25T09:21:00Z']")).toHaveText("25 Dec, 10:21 CET");
          await capture("agreement-signers");
          await screen("again");
          await expect(page.getByText("You can remind Jonas again from 27 Dec, 09:53", { exact: true })).toBeVisible();
          await expect(page.getByText(/Next: 28 Dec, 09:53 for Ana Costa/)).toBeVisible();
          await capture("reminder-after-manual");

          await screen("list");
          const list = page.locator(width === 390 ? ".hb-mobile-list" : ".hb-table");
          await expect(list.getByText(/Jonas Weber \(link not opened\), Ana Costa \(link opened\)/)).toBeVisible();
          await expect(list.getByText(/Jonas Weber \(link not opened\) · 1 of 3 signed/)).toBeVisible();
          await expect(page.getByText(/Luca Rossi|Lea Martin \(link/)).toHaveCount(0);
          await capture("agreements-list");

          await screen("consent");
          const checkbox = page.getByRole("checkbox", { name: "I agree" });
          await expect(checkbox).toHaveAccessibleDescription(consent);
          await expect(page.getByText(consent, { exact: true })).toBeVisible();
          await expect(page.getByText("Loading the document before you can sign…", { exact: true })).toHaveCount(0);
          await capture("signer-consent");
          await checkbox.check();
          await page.getByRole("button", { name: "Continue", exact: true }).click();
          const finish = page.getByRole("button", { name: "Finish", exact: true });
          await expect(finish).toBeEnabled();
          await finish.click();
          await expect(page.getByText(certificate, { exact: true })).toBeVisible();
          const buttonGaps = await page.locator(".hb-done-downloads a").evaluateAll((links) => links.slice(1).map((link, index) =>
            link.getBoundingClientRect().top - links[index].getBoundingClientRect().bottom));
          expect(buttonGaps).toEqual([8, 8]);
          const lastDownload = await page.getByRole("link", { name: "Certificate only" }).boundingBox();
          const certificateHelp = await page.getByText(certificate, { exact: true }).boundingBox();
          expect(certificateHelp!.y - (lastDownload!.y + lastDownload!.height)).toBe(12);
          await capture("signer-done");

          await screen("legacy");
          await expect(page.getByRole("link", { name: "Signed PDF", exact: true })).toBeVisible();
          await expect(page.getByText(certificate, { exact: true })).toHaveCount(0);
          await screen("consent", "&member=1");
          await expect(page.getByText(consent, { exact: true })).toBeVisible();
          await page.goto(`${origin}/try`);
          await expect(page.getByRole("heading", { name: "Agree to sign electronically" })).toBeVisible();
          await expect(page.getByText(consent, { exact: true })).toBeVisible();

          await screen("email");
          await expect(page.getByText("Agnieszka Marciniak via Inwitness", { exact: true })).toBeVisible();
          await capture("invitation-preview");

          await page.goto(`${origin}/privacy`);
          await expect(page.getByText(/Inwitness records when the signing page is opened/)).toBeVisible();
          await capture("privacy-signing-visit");
          if (width === 390) {
            await screen("fields");
            const lists = page.locator(".hb-sign-fields-list");
            await expect(lists).toHaveCount(2);
            await lists.first().getByRole("button", { name: "Next field: Company" }).click();
            const dismiss = await simulateSigningKeyboard(page, 315);
            await expectPhoneField(page, "Required · Company");
            await page.keyboard.type("Maple Studio");
            await page.keyboard.press("Enter");
            await expectPhoneField(page, "Required · Job title");
            await expect(page.locator(".hb-sign-page-card").nth(1).locator(".hb-sign-field-preview")).toBeVisible();
            await page.keyboard.type("Owner");
            await page.getByRole("button", { name: "Next · 2 of 3" }).click();
            await dismiss();
            await expect(page.getByRole("dialog", { name: "Adopt your signature" })).toBeVisible();
            await expect(page.locator(".hb-sign-entry-sheet")).toHaveCount(0);
            await expect(lists).toHaveCount(2);
            await page.keyboard.press("Escape");
            await expect(lists.last().getByRole("button", { name: /Tap to sign/ })).toBeInViewport();

            for (const narrow of [320, 360]) {
              await page.setViewportSize({ width: narrow, height: 844 });
              await screen("list");
              await expect(page.locator(".hb-mobile-list").getByText(/Jonas Weber \(link not opened\)/).first()).toBeVisible();
              expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(narrow);
            }
          }
        } finally {
          await context.close();
        }
      }
    }
  }, { fixturePage: "tests/e2e-local/fixtures/signing-reach-page.tsx" });
});
