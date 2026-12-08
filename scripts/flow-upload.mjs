// Manual check: an uploaded PDF survives a reload and opens in a new tab's signing page. Not part of the gate.
import { chromium } from "@playwright/test";
const [out, base = "http://localhost:3100", pdf] = process.argv.slice(2);
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }); const p = await ctx.newPage();
const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
const ink = () => p.evaluate(() => [...document.querySelectorAll("canvas")].map((c) => { const x = c.getContext("2d"); if (!x || !c.width) return 0; const d = x.getImageData(0, 0, c.width, c.height).data; let k = 0; for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 200) k++; return k; }));
await p.goto(base + "/agreements/new?workspace=brightline", { waitUntil: "networkidle" });
await p.locator("input[type=file]").first().setInputFiles(pdf); await p.waitForTimeout(1500);
await p.getByPlaceholder("e.g. Oliver Grant").fill("Sofia Lindqvist"); await p.getByPlaceholder("e.g. o.grant@example.com").fill("sofia@nordhavn.example");
await p.getByRole("button", { name: "Add signer" }).click();
await p.getByRole("button", { name: /Next: place fields/ }).click(); await p.waitForTimeout(1500);
console.log("fields canvas ink before reload:", (await ink()).join(","));
await p.reload({ waitUntil: "networkidle" }); await p.waitForTimeout(2000);
console.log("fields canvas ink after reload:", (await ink()).join(","));
for (let i = 0; i < 3; i++) { const pl = p.getByRole("button", { name: "Place it" }); if (!(await pl.count())) break; await pl.first().click(); await p.waitForTimeout(400); }
const dr = p.getByText(/Drag it onto/); console.log("drag hint shown:", await dr.count());
await p.getByRole("button", { name: /Next: review/ }).click(); await p.waitForTimeout(800);
await p.getByRole("button", { name: /^Send/ }).first().click(); await p.waitForTimeout(1200);
const link = p.getByRole("link", { name: /Preview as Sofia/ }); const href = await link.first().getAttribute("href").catch(() => null);
console.log("preview link:", href);
if (href) { const p2 = await ctx.newPage(); await p2.goto(base + href, { waitUntil: "networkidle" }); await p2.getByLabel("I agree").check(); await p2.getByRole("button", { name: "Continue" }).click(); await p2.waitForTimeout(2000);
  const k = await p2.evaluate(() => [...document.querySelectorAll("canvas")].map((c) => c.width).join(",")); console.log("new tab signer canvases:", k);
  await p2.screenshot({ path: `${out}/upload-signer.png` }); }
console.log("errors:", errs.length ? errs.join(" | ") : "none"); await b.close();
