// Screenshots for visual checks: each route at phone and desktop width, light and dark.
//   node scripts/screens.mjs <outDir> <baseUrl> <route> [<route> ...]
// Writes <outDir>/<slug>-<width>-<theme>.png and prints any horizontal overflow and console errors.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const [outDir, base, ...routes] = process.argv.slice(2);
if (!outDir || !base || routes.length === 0) {
  console.error("usage: node scripts/screens.mjs <outDir> <baseUrl> <route> [...]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const sizes = [{ w: 390, h: 844 }, { w: 1280, h: 900 }];
const browser = await chromium.launch();
for (const theme of ["light", "dark"]) {
  for (const { w, h } of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, deviceScaleFactor: 1 });
    for (const route of routes) {
      const page = await ctx.newPage();
      const errors = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(base + route, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const slug = route.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home";
      await page.screenshot({ path: `${outDir}/${slug}-${w}-${theme}.png`, fullPage: true });
      console.log(`${slug} ${w} ${theme}: overflow ${overflow}px${errors.length ? "; errors: " + errors.join(" | ") : ""}`);
      await page.close();
    }
    await ctx.close();
  }
}
await browser.close();
