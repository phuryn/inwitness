import { fireEvent, render, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PublicShell } from "@/components/shell/PublicShell";
import { SiteFooter } from "@/components/shell/SiteFooter";
import { publicNavigation } from "@/components/shell/public-destinations";
import { t } from "@/i18n";

vi.mock("next/navigation", () => ({ usePathname: () => "/pricing" }));

const expectedPaths = ["/try", "/how-signing-works", "/for-signers", "/the-law", "/guides", "/pricing"];
const expectedLabels = ["Try it", "How it works", "For signers", "The law", "Guides", "Pricing"];

it("pins the shared navigation order, active page and fragment-free header and footer links", () => {
  expect(publicNavigation.map(({ href }) => href)).toEqual(expectedPaths);
  expect(publicNavigation.map(({ label }) => t(label))).toEqual(expectedLabels);
  const { container } = render(<>
    <PublicShell><h1>Pricing</h1></PublicShell>
    <SiteFooter variant="auth" />
    <SiteFooter variant="member" />
    <SiteFooter variant="signer" />
  </>);

  for (const nav of container.querySelectorAll("header nav")) {
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual(expectedPaths);
    expect(links.map((link) => link.textContent)).toEqual(expectedLabels);
    expect(links.filter((link) => link.hasAttribute("aria-current"))).toEqual([links.at(-1)]);
    expect(links.at(-1)).toHaveAttribute("aria-current", "page");
  }
  expect(container.querySelectorAll("header nav")).toHaveLength(2);
  expect(container.querySelector("header a[href*='#'], footer a[href*='#']")).toBeNull();
});

it("uses the activity cookie to render one primary member link per surface", () => {
  document.cookie = "__client_uat=1; path=/";

  try {
    const { container } = render(<PublicShell><h1>Pricing</h1></PublicShell>);
    const header = container.querySelector(".hb-site-head-inner")!;
    const dialog = container.querySelector("dialog")!;
    dialog.showModal = () => dialog.setAttribute("open", "");
    fireEvent.click(within(header as HTMLElement).getByRole("button", { name: "Menu" }));

    for (const [surface, label] of [[header, "Agreements"], [dialog, "Go to agreements"]] as const) {
      expect(surface.querySelectorAll("a.hb-btn-primary")).toHaveLength(1);
      expect(within(surface as HTMLElement).getByRole("link", { name: label })).toHaveAttribute("href", "/agreements");
      expect(surface.querySelector('a[href="/sign-in"], a[href="/sign-up"]')).toBeNull();
    }
  } finally {
    document.cookie = "__client_uat=; max-age=0; path=/";
  }
});
