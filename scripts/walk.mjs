// Ordered browser crawl of the sample journeys for design walkthroughs. Not part of the gate.
//   node scripts/walk.mjs <outDir> <appUrl> <devUrl-for-/dev/emails> <width> <theme>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const [out, app, dev, wArg, theme] = process.argv.slice(2);
const w = Number(wArg), h = w < 600 ? 844 : 900;
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
const p = await ctx.newPage(); const errs = [];
p.on("pageerror", (e) => errs.push(String(e)));
let n = 0;
const shot = async (name, full = true) => { n++; await p.waitForTimeout(500); await p.screenshot({ path: `${out}/${String(n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
const go = async (url) => { await p.goto(url, { waitUntil: "networkidle" }); await p.waitForTimeout(600); };
const click = async (role, name) => { const l = p.getByRole(role, { name }); if (!(await l.count())) { console.log(`missing ${role} ${name}`); return false; } await l.first().click(); await p.waitForTimeout(700); return true; };
try {
  // Front door
  await go(app + "/"); await shot("landing");
  await go(app + "/sign-up"); await shot("sign-up");
  await go(app + "/privacy"); await shot("privacy");
  // Julia's first run: send to a client
  await go(app + "/agreements?workspace=first-run"); await shot("first-run-home");
  if (!(await click("link", /Send a document/))) await click("button", /Send a document/); await shot("first-new-agreement");
  await click("button", /Website redesign — Fernhill/);
  await p.getByPlaceholder("e.g. Oliver Grant").fill("Oliver Grant");
  await p.getByPlaceholder("e.g. o.grant@example.com").fill("oliver@fernhill.example");
  await click("button", "Add signer"); await shot("first-people-filled");
  await click("button", /Next: place fields/); await p.waitForTimeout(1200); await shot("first-fields-empty");
  for (let i = 0; i < 3; i++) { if (!(await click("button", "Place it"))) break; }
  await shot("first-fields-placed");
  await click("button", /Next: review/); await shot("first-review");
  await click("button", /^Send/); await shot("first-my-signature-dialog", false);
  await click("button", /Use this style/); await p.waitForTimeout(1000); await shot("first-after-send");
  // Julia: send a sample to yourself
  { const c2 = await b.newContext({ viewport: { width: w, height: h }, colorScheme: theme }); const p2 = await c2.newPage();
    await p2.goto(app + "/agreements?workspace=first-run", { waitUntil: "networkidle" }); await p2.waitForTimeout(600);
    const s2 = p2.getByRole("link", { name: /Send a sample to yourself/ }).or(p2.getByRole("button", { name: /Send a sample to yourself/ }));
    if (await s2.count()) { await s2.first().click(); await p2.waitForTimeout(1500); n++; await p2.screenshot({ path: `${out}/${String(n).padStart(2, "0")}-self-sample.png`, fullPage: true }); } else console.log("missing self-sample");
    await c2.close(); }
  // Brightline: list and agreement pages
  await go(app + "/agreements?workspace=brightline"); await shot("brightline-list");
  if (!(await click("link", /Needs (my )?signature/)) && !(await click("button", /Needs (my )?signature/))) await click("tab", /Needs (my )?signature/); await shot("brightline-needs-my-signature");
  await go(app + "/agreements/agr-nordhavn"); await shot("detail-in-progress");
  await go(app + "/agreements/agr-office-lease"); await shot("detail-completed");
  // Signer (Oliver, first-run sender) from the email
  await go(dev + "/dev/emails"); await click("button", /Julia \(first-run\)/); await shot("email-signing-request");
  await go(app + "/sign/tok-first-oliver"); await shot("signer-consent");
  await p.getByLabel("I agree").check(); await click("button", "Continue"); await p.waitForTimeout(1000); await shot("signer-fields", false);
  for (let i = 0; i < 8; i++) {
    if (await p.getByRole("button", { name: "Adopt and sign" }).count()) { await shot("signer-adopt", false); await click("button", "Adopt and sign"); continue; }
    const fin = p.getByRole("button", { name: "Finish" });
    if (await fin.count() && await fin.first().isEnabled()) { await shot("signer-ready-to-finish", false); await fin.first().click(); await p.waitForTimeout(1200); break; }
    if (!(await click("button", /Next field|Tap to sign/))) { await click("button", /Sign/); }
  }
  await shot("signer-done");
  // The other three emails
  for (const tab of ["Someone signed", "Completed", "Copy email"]) { await go(dev + "/dev/emails"); await click("button", tab); await shot(`email-${tab.toLowerCase().replace(/ /g, "-")}`); }
} catch (e) { console.log("stopped: " + String(e).split("\n")[0]); }
console.log(`${w} ${theme}: ${n} shots; errors: ${errs.length ? errs.join(" | ") : "none"}`);
await b.close();
