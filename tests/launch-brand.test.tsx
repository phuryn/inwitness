import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import postcss from "postcss";
import { expect, it, vi } from "vitest";
import { LegalLinks } from "@/components/shell/LegalLinks";
import manifest from "@/app/manifest";
import { brandColors } from "@/lib/brand-colors";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: ComponentProps<"a">) => (
    <a data-next-link="true" href={href} {...props}>{children}</a>
  ),
}));

const statusUrl = "https://status.staygreen.io/inwitness";

it("links to the public status page from the shared footer", () => {
  render(<LegalLinks />);
  expect(screen.getByRole("link", { name: /^Status$/ })).toHaveAttribute("href", statusUrl);
});

it("opens Status in the same window and sends no referrer", () => {
  render(<LegalLinks />);
  expect(document.querySelector(`a[href="${statusUrl}"][rel="noopener noreferrer"]:not([target])`)).toBeInTheDocument();
});

it("keeps the repository link and mark out of the public footer", () => {
  render(<LegalLinks />);
  expect(screen.queryByRole("link", { name: /GitHub/i })).not.toBeInTheDocument();
  expect(screen.getByRole("navigation").querySelector("svg")).toBeNull();
});

it("names the shared footer navigation Site", () => {
  render(<LegalLinks />);
  expect(screen.getByRole("navigation", { name: /^Site$/ })).toBeInTheDocument();
});

it("renders plain document links for legal pages when fullPage is set", () => {
  const { rerender } = render(<LegalLinks />);
  expect(document.querySelectorAll("a[data-next-link='true']")).toHaveLength(4);
  rerender(<LegalLinks fullPage />);
  expect(document.querySelectorAll("a[data-next-link='true']")).toHaveLength(0);
  expect([...document.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"))).toEqual([
    "/privacy", "/terms", "/dpa", "/privacy#sub-processors", statusUrl,
  ]);
});

it("replaces the scaffold favicon", () => {
  const hash = createHash("sha256").update(readFileSync("src/app/favicon.ico")).digest("hex");
  expect(hash).not.toBe("c28fdd2a4f31e2dc64f653962286da5c82a4cdfc518b242d32812c624e9a19a4");
});

const light = ":root";
const dark = ":root[data-theme=dark]";
const automaticDark = ":root:not([data-theme])";
const markColors = [[light, "--hb-color-accent"], [light, "--hb-color-on-accent"]] as const;
const assets = [
  { path: "design/logo/mark.svg", colors: markColors },
  { path: "design/logo/logo.svg", colors: [...markColors, [light, "--hb-color-ink"]] },
  { path: "design/logo/logo-dark.svg", colors: [[dark, "--hb-color-accent-fill"], [dark, "--hb-color-on-accent"], [dark, "--hb-color-ink"]] },
  { path: "src/app/icon.svg", colors: markColors },
] as const;

const tokens = new Map<string, string>();
postcss.parse(readFileSync("design/tokens.css", "utf8")).walkRules((rule) => {
  rule.walkDecls((declaration) => { tokens.set(`${rule.selector} ${declaration.prop}`, declaration.value); });
});

it("keeps the full product lockup visible in phone headers with a 28 px mark", () => {
  const kit = postcss.parse(readFileSync("design/kit.css", "utf8"));
  const hiddenNames: string[] = [];
  kit.walkRules(/hb-product-name/u, (rule) => {
    rule.walkDecls(/^(clip-path|display|visibility)$/u, (declaration) => {
      if (["inset(50%)", "none", "hidden"].includes(declaration.value)) hiddenNames.push(rule.selector);
    });
  });
  expect.soft(hiddenNames).toEqual([]);
  expect.soft(tokens.get(":root --hb-product-mark")).toBe("28px");
  expect(kit.toString()).toMatch(/\.hb-product-lockup>\.hb-icon\{[^}]*width:var\(--hb-product-mark\);height:var\(--hb-product-mark\)/u);
});

it("keeps manifest and browser theme colours in sync with the kit", () => {
  expect(brandColors).toStrictEqual({
    lightAccent: tokens.get(`${light} --hb-color-accent`),
    darkAccent: tokens.get(`${dark} --hb-color-accent`),
    lightBackground: tokens.get(`${light} --hb-color-bg`),
  });
  expect(brandColors.darkAccent).toBe(tokens.get(`${automaticDark} --hb-color-accent`));
  expect(manifest()).toMatchObject({ theme_color: brandColors.lightAccent, background_color: brandColors.lightBackground });
});

it.each(assets)("parses $path as standalone SVG with outlined lettering", ({ path }) => {
  const svg = new DOMParser().parseFromString(readFileSync(path, "utf8"), "image/svg+xml");
  expect(svg.querySelector("parsererror")).toBeNull();
  expect(svg.documentElement.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect(svg.documentElement.localName).toBe("svg");
  expect(svg.documentElement.getAttribute("viewBox")).toMatch(/^0 0 [\d.]+ [\d.]+$/);
  for (const element of svg.querySelectorAll("*")) {
    expect(["svg", "title", "rect", "path", "g"]).toContain(element.localName);
    for (const { name, value } of element.attributes) {
      expect(name).not.toMatch(/href$|^on|^style$|^src$/i);
      if (name !== "xmlns") expect(value).not.toMatch(/url\s*\(|https?:|^\/\//i);
    }
  }
});

it.each(assets)("matches $path colour literals to the design tokens", ({ path, colors }) => {
  const svg = readFileSync(path, "utf8");
  const expected = colors.map(([theme, name]) => {
    const color = tokens.get(`${theme} ${name}`);
    expect(color).toMatch(/^#[\da-f]{6}$/i);
    if (theme === dark) expect(tokens.get(`${automaticDark} ${name}`)).toBe(color);
    return color;
  });
  expect(new Set(svg.match(/#[\da-f]{6}\b/gi))).toEqual(new Set(expected));
});
