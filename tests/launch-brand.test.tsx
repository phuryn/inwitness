import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ComponentProps } from "react";
import { render, screen, within } from "@testing-library/react";
import postcss from "postcss";
import { expect, it, vi } from "vitest";
import { SiteFooter } from "@/components/shell/SiteFooter";
import manifest from "@/app/manifest";
import PrivacyPage from "@/app/privacy/page";
import SupportPage from "@/app/support/page";
import { brandColors } from "@/lib/brand-colors";
import { guidePath, guides } from "@/lib/guides";

vi.mock("next/link", () => ({
  default: ({ href, children, className, target, rel }: ComponentProps<"a">) => (
    <a data-next-link="true" href={href} className={className} target={target} rel={rel}>{children}</a>
  ),
}));

const statusUrl = "https://status.staygreen.io/inwitness";
const githubUrl = "https://github.com/phuryn/inwitness";
const externalDestinations = [statusUrl, githubUrl];
const publicGroups = {
  Product: ["/try", "/how-signing-works", "/guides/connect-chatgpt-or-claude", "/brand"],
  Help: ["/guides", "/support", statusUrl, githubUrl],
  Legal: ["/privacy", "/terms", "/dpa", "/privacy#sub-processors"],
} as const;
const footerLinks = {
  public: Object.values(publicGroups).flat(),
  member: ["/guides", "/support", statusUrl, "/privacy", "/terms"],
  signer: ["/privacy", "/terms"],
  auth: [...publicGroups.Legal, statusUrl],
} as const;
const variants = ["public", "member", "signer", "auth"] as const;

const linksIn = (element: HTMLElement) => within(element).getAllByRole("link");
const hrefsIn = (element: HTMLElement) => linksIn(element).map((link) => link.getAttribute("href"));

it.each(variants)("shows exactly the %s footer destinations in order", (variant) => {
  render(<SiteFooter variant={variant} />);
  const nav = screen.getByRole("navigation", { name: "Site" });
  expect(hrefsIn(nav)).toEqual(footerLinks[variant]);
  expect(screen.getByText("© 2026 HURYN Sp. z o.o.")).toBeVisible();
  for (const link of linksIn(nav)) {
    expect(link).not.toHaveClass("hb-tap-link");
    if (variant === "member") {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  }
  if (variant === "public") {
    expect(screen.getByText("Inwitness")).toBeVisible();
    expect(screen.getByText("Free e-signature for small organizations")).toBeVisible();
    expect(within(nav).getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "/guides/connect-chatgpt-or-claude");
    for (const [label, hrefs] of Object.entries(publicGroups)) {
      const group = within(nav).getByRole("group", { name: label });
      expect(within(group).getByRole("heading", { name: label })).toBeVisible();
      expect(hrefsIn(group)).toEqual(hrefs);
    }
  }
});

it("resolves every footer destination to an app route or an allow-listed external URL", () => {
  const routes = import.meta.glob("/src/app/**/page.tsx");
  const guideRoute = "/src/app/guides/[slug]/page.tsx";
  const registeredGuidePaths = guides.map(({ slug }) => guidePath(slug));
  const { container, unmount } = render(<PrivacyPage />);
  expect(container.querySelector("#sub-processors")).toBeVisible();
  unmount();
  for (const variant of variants) {
    const footer = render(<SiteFooter variant={variant} />);
    for (const link of linksIn(footer.getByRole("navigation", { name: "Site" }))) {
      const href = link.getAttribute("href")!;
      if (href.startsWith("/") && !href.startsWith("//")) {
        const [path, fragment] = href.split("#");
        if (fragment) expect(href).toBe("/privacy#sub-processors");
        const page = path.startsWith("/guides/")
          ? guideRoute
          : `/src/app${path}/page.tsx`;
        if (page === guideRoute) expect(registeredGuidePaths).toContain(path);
        expect(routes, href).toHaveProperty([page]);
      } else {
        expect(externalDestinations).toContain(href);
        expect(link).toHaveAttribute("target", "_blank");
        expect(link).toHaveAttribute("rel", "noopener noreferrer");
      }
    }
    footer.unmount();
  }
});

it("uses full document links on the demo and preserves input with a new tab during signing", () => {
  const { rerender } = render(<SiteFooter variant="signer" />);
  expect(hrefsIn(screen.getByRole("navigation"))).toEqual(footerLinks.signer);
  expect(document.querySelector("a[data-next-link]")).toBeNull();
  rerender(<SiteFooter variant="signer" newTab />);
  for (const link of linksIn(screen.getByRole("navigation"))) {
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).not.toHaveAttribute("data-next-link");
  }
});

it("lists the right support contacts and keeps the security mailbox aligned with the policy", () => {
  render(<SupportPage />);
  expect(document.body).toHaveTextContent("security@inwitness.app as described in our security policy.");
  const main = within(screen.getByRole("main"));
  const contact = main.getByRole("link", { name: "contact@inwitness.app" });
  const security = main.getByRole("link", { name: "security@inwitness.app" });
  expect(contact).toHaveAttribute("href", "mailto:contact@inwitness.app");
  expect(security).toHaveAttribute("href", "mailto:security@inwitness.app");
  expect(readFileSync("SECURITY.md", "utf8")).toContain(`(${security.getAttribute("href")})`);
  expect(main.getByRole("link", { name: "GitHub Issues" })).toHaveAttribute("href", githubUrl + "/issues");
  expect(main.getByRole("link", { name: "security policy" })).toHaveAttribute("href", githubUrl + "/blob/main/SECURITY.md");
  expect(main.getByText("Contact the person who sent it. Only they can correct or change it.")).toBeVisible();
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
