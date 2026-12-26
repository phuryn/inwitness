import { fireEvent, render, within } from "@testing-library/react";
import { NextRequest } from "next/server";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import RootLayout from "@/app/layout";
import DownloadPage from "@/app/download/[token]/files/page";
import ReportEmailPage from "@/app/report/[token]/page";
import { PublicShell } from "@/components/shell/PublicShell";
import { SiteFooter } from "@/components/shell/SiteFooter";
import { publicNavigation } from "@/components/shell/public-destinations";
import { t } from "@/i18n";

const { requestCookies, usePathname } = vi.hoisted(() => ({
  requestCookies: vi.fn(),
  usePathname: vi.fn(() => "/pricing"),
}));
vi.mock("next/headers", () => ({ cookies: requestCookies, headers: async () => new Headers() }));
vi.mock("@/app/fonts", () => ({ fontVariableClasses: "" }));
vi.mock("next/navigation", () => ({ usePathname }));
vi.mock("next/link", () => ({
  default: ({ href, children, className, download, "aria-current": current }: ComponentProps<"a">) =>
    <a href={href} className={className} download={download} aria-current={current} data-next-link="true">{children}</a>,
}));
vi.mock("@/lib/data/real/abuse", () => ({ resolveReportLink: async () => "agreement" }));
vi.mock("@/lib/data/real/download-grant", () => ({
  resolveDownloadGrant: async () => ({ row: { title: "Agreement", certificate_required: true } }),
}));

const expectedPaths = ["/try", "/how-signing-works", "/for-signers", "/the-law", "/guides", "/pricing"];
const expectedLabels = ["Try it", "How it works", "For signers", "The law", "Guides", "Pricing"];

it.each([
  { cookie: "", accountHrefs: ["/sign-in", "/sign-up"] },
  { cookie: "__client_uat=0", accountHrefs: ["/sign-in", "/sign-up"] },
  { cookie: "__client_uat=1733190000", accountHrefs: ["/agreements"] },
  { cookie: "__client_uat_fixture=1733190000", accountHrefs: ["/agreements"] },
])("renders the server header snapshot from the request cookie '$cookie'", async ({ cookie, accountHrefs }) => {
  const request = new NextRequest("https://example.test/pricing", { headers: { cookie } });
  requestCookies.mockResolvedValue(request.cookies);
  const html = renderToStaticMarkup(await RootLayout({
    params: Promise.resolve({}), children: <PublicShell><h1>Pricing</h1></PublicShell>,
  }));
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const selector of [".hb-site-actions a", ".hb-site-menu-account a"]) {
    expect([...doc.querySelectorAll(selector)].map((link) => link.getAttribute("href"))).toEqual(accountHrefs);
  }
});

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

it.each([
  ["/download/fixture/files", DownloadPage],
  ["/report/fixture", ReportEmailPage],
] as const)("loads a new document from links on %s", async (pathname, Page) => {
  usePathname.mockReturnValue(pathname);
  try {
    for (const [activity, accountHrefs] of [["0", ["/sign-in", "/sign-up"]], ["1", ["/agreements"]]] as const) {
      document.cookie = `__client_uat=${activity}; path=/`;
      const { container, unmount } = render(await Page({ params: Promise.resolve({ token: "fixture" }) }));
      const header = container.querySelector("header")!;
      for (const selector of [".hb-site-actions", ".hb-site-menu-account"]) {
        const links = header.querySelectorAll(`${selector} a`);
        expect([...links].map((link) => link.getAttribute("href"))).toEqual(accountHrefs);
      }
      expect(container.querySelector("footer a[href='/privacy']")).toBeInTheDocument();
      expect([...container.querySelectorAll("a[data-next-link]")].map((link) => link.getAttribute("href"))).toEqual([]);
      unmount();
    }
  } finally {
    document.cookie = "__client_uat=; max-age=0; path=/";
    usePathname.mockReturnValue("/pricing");
  }
});
