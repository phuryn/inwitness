// Manual browser click-through of the sender flow on sample data. Not part of the gate.
import { chromium } from "@playwright/test";
const out = process.argv[2], base = process.argv[3] || "http://localhost:3100";
const b = await chromium.launch();
for (const [w, h, theme] of [[1280, 900, "light"], [390, 844, "dark"]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  const shot = async (n) => p.screenshot({ path: `${out}/flow-${n}-${w}-${theme}.png`, fullPage: true });
  await p.goto(base + "/agreements/new", { waitUntil: "networkidle" });
  await p.getByRole("button", { name: /Services agreement — Nordhavn/ }).click();
  await p.getByPlaceholder("e.g. Oliver Grant").fill("Sofia Lindqvist");
  await p.getByPlaceholder("e.g. o.grant@example.com").fill("sofia@nordhavn.example");
  await p.getByRole("button", { name: "Add signer" }).click();
  await p.getByPlaceholder("e.g. bookkeeper@example.com").fill("sofia@nordhavn.example");
  await p.getByRole("button", { name: "Add copy" }).click();
  await p.waitForTimeout(300); await shot("1-people-dup");
  await p.getByPlaceholder("e.g. bookkeeper@example.com").fill("books@brightline.example");
  await p.getByRole("button", { name: "Add copy" }).click();
  await p.getByRole("button", { name: /Next: place fields/ }).click();
  await p.waitForLoadState("networkidle"); await p.waitForTimeout(1500);
  const canvases = await p.evaluate(() => [...document.querySelectorAll("canvas")].map((c) => { const x = c.getContext("2d"); if (!x || !c.width) return 0; const d = x.getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 200) ink++; return ink; }));
  console.log(`${w} ${theme}: fields page canvases ${canvases.length}, inked samples ${canvases.join(",")}`);
  await shot("2-fields");
  const next = p.getByRole("button", { name: /Next: review/ });
  console.log(`${w} ${theme}: Next: review enabled before placing = ${await next.isEnabled().catch(() => "n/a")}`);
  console.log(`${w} ${theme}: errors: ${errs.length ? errs.join(" | ") : "none"}`);
  await ctx.close();
}
await b.close();
