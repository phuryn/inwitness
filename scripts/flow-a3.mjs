// Manual browser click-through of the signer's flow on sample data. Not part of the gate.
//   node scripts/flow-a3.mjs <outDir> [baseUrl]
import { chromium } from "@playwright/test";
const out = process.argv[2], base = process.argv[3] || "http://localhost:3100";
const b = await chromium.launch();
for (const [w, h, theme] of [[390, 844, "light"], [390, 844, "dark"], [1280, 900, "light"]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  const shot = async (n, full = false) => p.screenshot({ path: `${out}/sign-${n}-${w}-${theme}.png`, fullPage: full });
  const log = (s) => console.log(`${w} ${theme}: ${s}`);
  await p.goto(base + "/sign/tok-nordhavn-sofia", { waitUntil: "networkidle" });
  await p.getByLabel("I agree").check(); await p.getByRole("button", { name: "Continue" }).click(); await p.waitForTimeout(1200);
  await shot("1-fields");
  const nextBtn = () => p.getByRole("button", { name: /Next field/ });
  log(`next-field bar: ${await nextBtn().count() ? await nextBtn().first().innerText() : "none"}`);
  let steps = 0;
  for (; steps < 12; steps++) {
    if (await p.getByRole("button", { name: "Adopt and sign" }).count()) { await shot("2-adopt"); await p.getByRole("button", { name: "Adopt and sign" }).click(); await p.waitForTimeout(500); continue; }
    const dlg = p.locator("dialog[open]");
    if (await dlg.count()) {
      const inp = dlg.locator("input:not([type=checkbox]):not([type=radio])");
      if (await inp.count()) { const t = (await inp.first().getAttribute("type")) || "text"; await inp.first().fill(t === "email" ? "sofia@nordhavn.example" : t === "date" ? "2026-12-03" : "Procurement lead"); }
      const save = dlg.getByRole("button", { name: /Save/ }); if (await save.count()) { await save.last().click(); await p.waitForTimeout(400); continue; }
    }
    if (steps === 1) { await p.reload({ waitUntil: "networkidle" }); await p.waitForTimeout(1000); log(`after reload, restored notice: ${await p.getByText("We kept what you filled in").count()}`); await shot("3-restored"); }
    const fin = p.getByRole("button", { name: "Finish" });
    if (await fin.count() && await fin.first().isEnabled()) { await fin.first().click(); await p.waitForTimeout(1200); break; }
    if (!(await nextBtn().count())) { log("no Next field button and Finish not enabled"); break; }
    await nextBtn().first().click(); await p.waitForTimeout(500);
  }
  await shot("4-done", true);
  log(`steps ${steps}; done title: ${await p.getByText(/Done\./).first().innerText().catch(() => "none")}`);
  const dl = p.getByRole("button", { name: /Download/ }).or(p.getByRole("link", { name: /Download/ }));
  if (await dl.count()) {
    const [d] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }).catch(() => null), dl.first().click()]);
    if (d) { const f = `${out}/signed-${w}-${theme}.pdf`; await d.saveAs(f); log(`downloaded ${d.suggestedFilename()}`); } else log("download click gave no file");
  }
  log(`errors: ${errs.length ? errs.join(" | ") : "none"}`);
  await ctx.close();
}
await b.close();
