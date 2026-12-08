import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

export const brandArtifacts = process.env.E2E_CAPTURE_DIR
  ? join(process.env.E2E_CAPTURE_DIR, "brand-menu")
  : "test-results/captures/brand-menu";

export function productLogo(page: Page) {
  return page.getByRole("banner").getByRole("link", { name: "Inwitness", exact: true });
}

export async function captureBrandMenu(page: Page, header: "public" | "app" | "sign-in" | "sign-up", landing = false) {
  const stageDirectory = process.env.S1A_CAPTURE_DIR;
  const directory = stageDirectory ?? brandArtifacts;
  await mkdir(directory, { recursive: true });
  const width = page.viewportSize()!.width;
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  try {
    for (const mode of ["light", "dark"] as const) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), mode);
      const logo = productLogo(page);
      const name = logo.getByText("Inwitness", { exact: true });
      await expect(name).toHaveCSS("clip-path", "none");
      await expect(name).toHaveCSS("font-size", "18px");
      await expect(logo.locator("svg")).toHaveCSS("width", "28px");
      await expect(logo.locator("svg")).toHaveCSS("height", "28px");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (stageDirectory) {
        await page.evaluate(() => document.fonts.ready);
        await logo.evaluate((link) => (link as HTMLElement).blur());
        await page.getByRole("banner").screenshot({
          path: join(directory, `header-${header}-${width}-${mode}.png`), animations: "disabled",
        });
      }
      if (landing) {
        const preview = page.locator(`#hero img[data-picture-theme="${mode}"]`);
        await expect(preview).toBeVisible();
        await preview.evaluate((image: HTMLImageElement) => image.decode());
        await page.screenshot({ path: join(directory, `landing-after-${width}-${mode}.png`), animations: "disabled", fullPage: true });
      }
      const bounds = await logo.boundingBox();
      await logo.click({ button: "right", position: { x: 10, y: 10 } });
      const menu = page.getByRole("menu", { name: "Brand files" });
      await expect(menu.getByRole("menuitem")).toHaveCount(4);
      const position = await menu.boundingBox();
      // Input events use integer client coordinates even when the logo starts between pixels.
      expect(Math.abs(position!.x - bounds!.x - 10)).toBeLessThanOrEqual(1);
      expect(Math.abs(position!.y - bounds!.y - 10)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: join(directory, `brand-menu-${header}-${width}-${mode}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(logo).toBeFocused();
    }
  } finally {
    await page.evaluate((previous) => {
      if (previous === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", previous);
    }, theme);
  }
}
