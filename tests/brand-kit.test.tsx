import { readFileSync } from "node:fs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { unzipSync } from "fflate";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PublicShell } from "@/components/shell/PublicShell";
import BrandPage from "@/app/brand/page";

const downloads = [
  ["Download logo (SVG)", "inwitness-logo.svg"],
  ["Download logo for dark backgrounds (SVG)", "inwitness-logo-dark.svg"],
  ["Download brand kit (.zip)", "inwitness-brand-kit.zip"],
] as const;

// jsdom has no popover API. Playwright exercises the native opening and dismissal.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "showPopover", {
    configurable: true,
    value(this: HTMLElement) { this.removeAttribute("popover"); },
  });
});
afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
});

function renderHeader() {
  render(<PublicShell><p>Page content</p></PublicShell>);
  return within(screen.getByRole("banner")).getByRole("link", { name: "Inwitness" });
}

it("leaves mouse and keyboard context menus native without showPopover", () => {
  Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
  const logo = renderHeader();
  expect(fireEvent.contextMenu(logo, { button: 2 })).toBe(true);
  expect(fireEvent.keyDown(logo, { key: "F10", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(logo, { key: "ContextMenu" })).toBe(true);
  expect(logo).toHaveAttribute("aria-expanded", "false");
});

it("opens an ordered four-item menu from the product logo with same-origin downloads", () => {
  const logo = renderHeader();
  fireEvent.contextMenu(logo, { button: 2, clientX: 16, clientY: 20 });
  const menu = screen.getByRole("menu", { name: "Brand files" });
  expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Copy logo as SVG", ...downloads.map(([label]) => label),
  ]);
  for (const [label, file] of downloads) {
    const item = within(menu).getByRole("menuitem", { name: label });
    expect(item).toHaveAttribute("href", `/brand/${file}`);
    expect(item).toHaveAttribute("download");
  }
});

it("offers the same files on the brand page and previews each logo on its intended ground", () => {
  render(<BrandPage />);
  const logo = screen.getByRole("link", { name: "Inwitness" });
  fireEvent.contextMenu(logo, { button: 2 });
  const menu = within(screen.getByRole("menu"));
  const main = within(screen.getByRole("main"));
  const menuFiles = menu.getAllByRole("menuitem").filter((item) => item.hasAttribute("download"));
  const pageFiles = main.getAllByRole("link").filter((item) => item.hasAttribute("download"));
  expect(pageFiles.map((item) => item.getAttribute("href"))).toEqual(menuFiles.map((item) => item.getAttribute("href")));
  expect(pageFiles.map((item) => item.textContent)).toEqual([
    "Download logo (SVG)", "Download dark logo (SVG)", "Download brand kit (.zip)",
  ]);
  expect(main.getByRole("heading", { name: "Logo downloads" }).nextElementSibling).toHaveTextContent(/^SVG · /u);
  expect(main.getByRole("heading", { name: "Brand kit" }).nextElementSibling).toHaveTextContent(/^ZIP · /u);
  expect(main.getAllByRole("figure").map((figure) => {
    const img = within(figure).getByRole("img");
    return [img.getAttribute("src"), figure.textContent, img.parentElement?.style.backgroundColor];
  })).toEqual([
    ["/brand/inwitness-logo.svg", "Light background", "rgb(255, 255, 255)"],
    ["/brand/inwitness-logo-dark.svg", "Dark background", "rgb(20, 24, 30)"],
  ]);
});

it("opens from the keyboard, moves focus and restores the home link on Escape", () => {
  const logo = renderHeader();
  logo.focus();
  fireEvent.keyDown(logo, { key: "F10", shiftKey: true });
  const [copy, download] = screen.getAllByRole("menuitem");
  expect(copy).toHaveFocus();
  fireEvent.keyDown(copy, { key: "ArrowDown" });
  expect(download).toHaveFocus();
  fireEvent.keyDown(download, { key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(logo).toHaveFocus();
  expect(logo).toHaveAttribute("href", "/");
});

it("copies the light SVG and announces completion", async () => {
  const text = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(text));
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  try {
    const logo = renderHeader();
    fireEvent.contextMenu(logo, { button: 2 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy logo as SVG" }));
    expect(await screen.findByText("Logo copied.")).toBeVisible();
    expect(fetch).toHaveBeenCalledWith("/brand/inwitness-logo.svg");
    expect(writeText).toHaveBeenCalledWith(text);
  } finally {
    vi.unstubAllGlobals();
    fetch.mockRestore();
  }
});

it("ships the complete brand archive and matching public SVGs", async () => {
  const files = unzipSync(readFileSync("public/brand/inwitness-brand-kit.zip"));
  const sizes = { mark: [64, 128, 256, 512, 1024], logo: [512, 1024, 2048], "logo-dark": [512, 1024, 2048] };
  const expected = Object.entries(sizes).flatMap(([kind, widths]) => [
    `inwitness-${kind}.svg`, ...widths.map((width) => `inwitness-${kind}-${width}.png`),
  ]);
  expect(Object.keys(files)).toEqual([...expected, "README.txt"]);
  for (const [kind, widths] of Object.entries(sizes)) {
    const svg = `inwitness-${kind}.svg`;
    expect(Buffer.from(files[svg])).toEqual(readFileSync(`public/brand/${svg}`));
    for (const width of widths) {
      const png = await sharp(files[`inwitness-${kind}-${width}.png`]).metadata();
      expect(png).toMatchObject({ format: "png", width, hasAlpha: true });
    }
  }
  const usage = Buffer.from(files["README.txt"]).toString();
  expect(usage).toMatch(/#2447C2[\s\S]*don’t recolour or stretch/i);
  expect(usage).toContain("The Inwitness name and logo belong to HURYN Sp. z o.o.");
  expect(usage).toContain("“based on Inwitness”");
  expect(usage).toContain("Give a fork its own name and logo");
});
