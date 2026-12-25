import { expect, type Page } from "@playwright/test";

export async function expectPhoneField(page: Page, label: string) {
  const sheet = page.getByRole("region", { name: label, exact: true });
  await expect(sheet.getByRole("textbox", { name: label, exact: true })).toBeFocused();
  await expect(page.locator(".hb-sign-fields-list:visible")).toHaveCount(0);
  const preview = page.locator(".hb-pdf-overlay .hb-placed-field-selected");
  await expect(preview).toHaveAttribute("aria-hidden", "true");
  await expect.poll(() => preview.evaluate((element) => {
    const field = element.getBoundingClientRect();
    const bar = document.querySelector(".hb-sign-entry-sheet")!.getBoundingClientRect();
    const viewport = window.visualViewport!;
    return field.top >= viewport.offsetTop && field.bottom <= bar.top &&
      field.left >= viewport.offsetLeft && field.right <= viewport.offsetLeft + viewport.width &&
      Math.abs(bar.bottom - viewport.offsetTop - viewport.height) < 1;
  })).toBe(true);
}

export async function simulateSigningKeyboard(page: Page, inset: number) {
  await page.evaluate((height) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, value: viewport.height - height });
    const keyboard = document.createElement("div");
    keyboard.id = "signing-keyboard-fixture";
    keyboard.setAttribute("aria-hidden", "true");
    keyboard.style.cssText = `position:fixed;inset:auto 0 0;height:${height}px;z-index:var(--hb-z-dialog);display:grid;align-content:space-evenly;padding:var(--hb-space-2);background:var(--hb-color-desk);border-top:var(--hb-border) solid var(--hb-color-line);pointer-events:none`;
    for (const keys of [[..."qwertyuiop"], [..."asdfghjkl"], [..."zxcvbnm"], ["123", "space", "return"]]) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;justify-content:center;gap:var(--hb-space-1)";
      for (const key of keys) {
        const label = document.createElement("span");
        label.textContent = key;
        label.style.cssText = "display:grid;place-items:center;min-width:var(--hb-space-6);height:var(--hb-control-h);padding-inline:var(--hb-space-1);background:var(--hb-color-raised);color:var(--hb-color-ink);border:var(--hb-border) solid var(--hb-color-line);border-radius:var(--hb-radius-btn)";
        if (key === "space") label.style.width = "40%";
        row.appendChild(label);
      }
      keyboard.appendChild(row);
    }
    document.body.appendChild(keyboard);
    viewport.dispatchEvent(new Event("resize"));
  }, inset);
  return () => page.evaluate(() => {
    document.getElementById("signing-keyboard-fixture")?.remove();
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
}
