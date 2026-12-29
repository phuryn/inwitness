import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import DataProcessingAgreement from "@/app/dpa/page";
import PrivacyPage from "@/app/privacy/page";
import SubProcessorsPage from "@/app/sub-processors/page";
import { Landing } from "@/app/Landing";
import { landingPictures } from "@/app/landing-pictures";
import TermsPage from "@/app/terms/page";
import { AgreementsList } from "@/components/agreements/AgreementsList";
import { AgreementsWorkspace } from "@/components/agreements/AgreementsWorkspace";
import { DeleteAgreementButton } from "@/components/agreements/DeleteAgreementButton";
import { FirstRunHome } from "@/components/agreements/FirstRunHome";
import { AuthChrome } from "@/components/auth/AuthChrome";
import { AppShell } from "@/components/shell/AppShell";
import { LibraryWorkspace } from "@/components/library/LibraryWorkspace";
import { MemberHomeButton } from "@/components/shell/MemberHomeButton";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { t } from "@/i18n";
import { DataProvider } from "@/lib/data";
import { getMemberCapabilities } from "@/lib/auth/permissions";
import { createAgreementsRepository } from "@/lib/data/real/agreements-client";
import { uploadLibraryFile } from "@/lib/data/real/upload-client";
import { createSampleDataStore } from "@/lib/data/sample/store";
import { providers } from "@/lib/legal/providers";

const pushMock = vi.fn();
const replaceMock = vi.fn();
const refreshMock = vi.fn();
let currentSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: pushMock,
    replace: replaceMock,
    refresh: refreshMock,
  }),
  usePathname: () => "/",
  useSearchParams: () => currentSearchParams,
}));

describe("Stage A1 screens", () => {
  it("searches the loaded agreements without reloading the list or counts", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await store.member.getCurrentMember();
    const [first, second] = await store.agreements.listAgreements({ view: "all" });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (path) =>
      Response.json(path === "/api/agreements?view=counts"
        ? { all: 2, waiting: 0, "needs-signature": 0, completed: 0, drafts: 0 } : [first, second]));
    const workspace = { ...store, agreements: createAgreementsRepository(member, vi.fn()) };
    const screenTree = () => <DataProvider store={workspace}>
      <AgreementsWorkspace setup={null} folders={[]} />
    </DataProvider>;
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");
    const originalUrl = window.location.href;
    try {
      const { rerender } = render(screenTree());
      expect((await screen.findAllByRole("link", { name: first.title })).length).toBeGreaterThan(0);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/agreements?view=counts", "/api/agreements"]);
      fetch.mockClear();
      const user = userEvent.setup();
      await user.type(screen.getByRole("searchbox", { name: "Search agreements" }), first.title);
      expect(screen.queryByRole("link", { name: second.title })).not.toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();
      expect(pushState).not.toHaveBeenCalled();
      expect(replaceState).not.toHaveBeenCalled();
      expect(pushMock).not.toHaveBeenCalled();

      await user.click(screen.getByRole("checkbox", { name: "Deadline within 7 days" }));
      expect(window.location.pathname).toBe(new URL(originalUrl).pathname);
      expect(new URLSearchParams(window.location.search).get("deadline")).toBe("week");
      expect(pushMock).not.toHaveBeenCalled();

      await user.clear(screen.getByRole("searchbox", { name: "Search agreements" }));
      currentSearchParams = new URLSearchParams({ sender: first.senderId });
      rerender(screenTree());
      expect(screen.getByRole("combobox", { name: "Sender" })).toHaveValue(first.senderId);
      expect(screen.queryByRole("link", { name: second.title })).not.toBeInTheDocument();
      // A sender with no loaded agreement (a stale or pasted id) falls back to every sender.
      currentSearchParams = new URLSearchParams({ sender: "member-with-no-agreements" });
      rerender(screenTree());
      expect(screen.getByRole("combobox", { name: "Sender" })).toHaveValue("");
      expect(screen.getAllByRole("link", { name: second.title })).toHaveLength(2);
      expect(fetch).not.toHaveBeenCalled();

      currentSearchParams = new URLSearchParams("view=drafts");
      rerender(screenTree());
      await screen.findByRole("heading", { name: /^Drafts$/ });
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/agreements", "/api/agreements?view=counts"]);
    } finally {
      currentSearchParams = new URLSearchParams();
      fetch.mockRestore();
      pushState.mockRestore();
      replaceState.mockRestore();
      window.history.replaceState(null, "", originalUrl);
    }
  });

  it.each(["wizard", "library"])("retries a busy %s PDF with the same bytes and ticket", async (entry) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await store.member.getCurrentMember();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ contentType: "application/pdf", ticket: "ticket" }))
      .mockResolvedValueOnce(Response.json({ error: "Try again.", code: "upload_busy" }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ id: "document" }));
    try {
      const file = new File(["PDF"], "agreement.pdf", { type: "application/pdf" });
      const result = await (entry === "wizard"
        ? createAgreementsRepository(member, vi.fn()).uploadDocument({ file, fileName: file.name })
        : uploadLibraryFile(member.orgId, file, { operation: "upload", folderId: null }));
      expect(result.id).toBe("document");
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(new Headers(fetch.mock.calls[0][1]?.headers).get("x-inwitness-posts-pdf")).toBe("1");
      for (const [url, init] of fetch.mock.calls.slice(1)) {
        expect(url).toBe(entry === "wizard" ? "/api/documents/finalize" : "/api/library");
        expect(init?.body).toBe(file);
        expect(new Headers(init?.headers).get("x-inwitness-ticket")).toBe("ticket");
      }
    } finally { fetch.mockRestore(); }
  });

  it.each(["wizard", "library"])("retries a busy %s Word finalize with the original ticket", async (entry) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await store.member.getCurrentMember();
    const finalizePath = entry === "wizard" ? "/api/documents/finalize" : "/api/library";
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ uploadUrl: "https://storage.example.test/upload", contentType: "application/msword", ticket: "ticket" }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ error: "Try again.", code: "upload_busy" }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ id: "document" }));
    try {
      const file = new File(["Word"], "agreement.doc", { type: "application/msword" });
      const result = await (entry === "wizard"
        ? createAgreementsRepository(member, vi.fn()).uploadDocument({ file, fileName: file.name })
        : uploadLibraryFile(member.orgId, file, { operation: "upload", folderId: null }));
      expect(result.id).toBe("document");
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        entry === "wizard" ? "/api/documents" : "/api/library", "https://storage.example.test/upload", finalizePath, finalizePath,
      ]);
      for (const [, init] of fetch.mock.calls.slice(2)) expect(init?.body).toBe(JSON.stringify({ ticket: "ticket" }));
    } finally {
      fetch.mockRestore();
    }
  });

  it("offers Everyone in the admin rail and fetches its own server-authorized list", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await store.member.getCurrentMember();
    const [agreement] = await store.agreements.listAgreements({ view: "waiting" });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (path) =>
      Response.json(path === "/api/agreements?view=everyone" ? [agreement]
        : { all: 0, waiting: 0, "needs-signature": 0, completed: 0, drafts: 0 }));
    try {
      const repository = createAgreementsRepository(member, vi.fn());
      await expect(repository.listAgreements({ view: "everyone" })).resolves.toEqual([agreement]);
      await expect(repository.getViewCounts()).resolves.toMatchObject({ all: 0 });
      const shell = (role: string) => <DataProvider store={store} capabilities={getMemberCapabilities(role)}>
        <AppShell><p>Agreements</p></AppShell>
      </DataProvider>;
      const { rerender } = render(shell("org:admin"));
      expect(within(document.querySelector(".hb-rail")!).getByRole("link", { name: "Everyone" }))
        .toHaveAttribute("href", "/agreements?view=everyone");
      rerender(shell("org:member"));
      expect(screen.queryByRole("link", { name: "Everyone" })).not.toBeInTheDocument();
    } finally { fetch.mockRestore(); }
  });

  it("finds the unsent draft in Drafts and opens the same draft on desktop and phone", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member, organization } = await store.member.getCurrentMember();
    const base = (await store.agreements.listAgreements({ view: "all" }))[0];
    const draft = await store.agreements.createDraft({ title: "Unsent copy", documentId: base.document.id });
    const draftCounts = { all: 1, waiting: 0, "needs-signature": 0, completed: 0, drafts: 1 };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (path) =>
      Response.json(path === "/api/agreements?view=counts" ? draftCounts : [draft]));
    const repo = createAgreementsRepository(member, vi.fn());
    const [counts, rows, waiting] = await Promise.all([
      repo.getViewCounts(), repo.listAgreements({ view: "drafts" }), repo.listAgreements({ view: "waiting" }),
    ]).finally(() => fetch.mockRestore());
    render(
      <DataProvider store={store}>
        <AgreementsList member={member} organization={organization} view="drafts" counts={counts}
          onSelectView={vi.fn()} query="" onQueryChange={vi.fn()} agreements={rows} />
      </DataProvider>
    );
    expect(counts).toEqual({ all: 1, waiting: 0, "needs-signature": 0, completed: 0, drafts: 1 });
    expect(waiting).toEqual([]);
    expect(screen.getAllByText("Draft")).toHaveLength(2);
    expect(screen.getByText("Not sent yet")).toBeInTheDocument();
    expect(screen.queryByText(/of \d+ signed/)).not.toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: "Unsent copy" });
    expect(links).toHaveLength(2);
    expect(screen.queryAllByRole("link", { name: "Open" })).toHaveLength(0);
    expect(document.querySelectorAll(".hb-row-target [data-icon=chevronRight]")).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute("href", `/agreements/new?draft=${draft.id}`);
  });

  it("renders the free limit settings, themed illustrations and public links", () => {
    document.cookie = "__client_uat=; path=/; max-age=0";
    render(<Landing daily={42} monthly={487} upload={{ megabytes: 18, pages: 500 }} />);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Inwitness: free e-signature for small organizations",
      })
    ).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getAllByRole("heading", { level: 2 }).map((node) => node.textContent)).toEqual([
      "Watch Inwitness in action", "What your signer sees", "How sending works", "Send from Claude",
      "Proof you can check", "Electronic signatures and the law",
      "Free for your whole organization", "EU document storage and preparation",
      "Frequently asked questions", "Send your first agreement",
    ]);
    expect(screen.queryByText("Sample data")).not.toBeInTheDocument();

    const startLinks = screen.getAllByRole("link", { name: "Start free" });
    expect(startLinks).toHaveLength(5);
    for (const link of startLinks) expect(link).toHaveAttribute("href", "/sign-up");

    const signInLinks = screen.getAllByRole("link", { name: /^Sign in$/i });
    expect(signInLinks).toHaveLength(1);
    for (const link of signInLinks) {
      expect(link).toHaveAttribute("href", "/sign-in");
    }

    const hero = within(screen.getByRole("region", { name: /free e-signature/ }));
    const pricing = within(screen.getByRole("region", { name: "Free for your whole organization" }));
    const allowance = hero.getByText("Free for your whole organization: 487 agreements a month, 42 a day by default. No credit card.");
    const google = hero.getByText("Inwitness uses your Google account only to let you sign in.");
    const assistants = within(screen.getByRole("region", { name: "Send from Claude" }));
    expect(assistants.getByRole("link", { name: "Add Inwitness to Claude" })).toHaveAttribute("href", "https://claude.ai/directory/connectors/inwitness");
    const lead = hero.getByText(/Send PDFs and Word documents for signature/);
    const start = hero.getByRole("link", { name: "Start free" });
    expect(hero.getByRole("link", { name: "Try signing a sample" })).toHaveAttribute("href", "/try");
    const help = hero.getByRole("link", { name: "Help for signers" });
    expect(help).toHaveAttribute("href", "/for-signers");
    expect(help.closest("p")).toHaveTextContent(`Got an agreement to sign? Open the invitation email and select “${t("emails.signRequest.cta")}”. You don’t need an account if you’re an outside signer.`);
    expect(screen.getByText("Upload a PDF or Word file and add who signs. You don’t have to sign it yourself. Everyone else signs from an email link; people outside your workspace need no account. Set a signing order if needed.")).toBeVisible();
    const privacy = within(screen.getByRole("region", { name: "EU document storage and preparation" }));
    expect(privacy.getByRole("link", { name: "Data processing agreement" })).toHaveAttribute("href", "/dpa");
    expect(pricing.getByText("487 agreements a month, 42 a day by default")).toBeInTheDocument();
    expect(pricing.getByText("Only a free version exists today. There is no trial that ends.")).toBeVisible();
    expect(pricing.getByText("Each agreement you send counts once, however many people sign it. Signing what others send you never counts.")).toHaveClass("hb-meta");
    expect(pricing.getByText("Invite every colleague at no extra cost. No card.")).toBeVisible();
    expect(allowance).toHaveClass("hb-strong");
    expect(google).toHaveClass("hb-meta");
    expect(lead.compareDocumentPosition(allowance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(allowance.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start.compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const picture = landingPictures.hero!;
    const heroImages = hero.getAllByRole("img", { name: t(picture.alt) });
    expect(heroImages).toHaveLength(2);
    for (const [index, image] of heroImages.entries()) {
      const variant = index === 0 ? picture.light : picture.dark;
      expect(image).toHaveAttribute("src", variant.oneX);
      expect(image).toHaveAttribute("srcset", `${variant.oneX} 1x, ${variant.twoX} 2x`);
      expect(image).toHaveAttribute("width", String(picture.width));
      expect(image).toHaveAttribute("height", String(picture.height));
      expect(image).toHaveAttribute("loading", "eager");
    }

    const signerJourney = screen.getByRole("region", { name: "What your signer sees" });
    const panels = ["email", "consent", "fields", "signature", "finish", "delivery"] as const;
    expect([...signerJourney.querySelectorAll('img[data-picture-theme="light"]')].map((image) => image.getAttribute("src")))
      .toEqual(panels.map((id) => landingPictures[id]?.light.oneX));
    for (const image of within(signerJourney).getAllByRole("img")) expect(image).toHaveAttribute("loading", "lazy");
    expect(screen.getAllByRole("link", { name: "Open the full-size sample certificate" }).map((link) => link.getAttribute("href")))
      .toEqual([landingPictures.certificate?.light.twoX, landingPictures.certificate?.dark.twoX]);
    expect(within(screen.getByRole("contentinfo")).getByRole("link", { name: "Sub-processors" }))
      .toHaveAttribute("href", "/sub-processors");
    expect(pricing.getByRole("link", { name: "See pricing details" })).toHaveAttribute("href", "/pricing");
    expect(screen.getAllByRole("link", { name: "How signing works" }).every((link) =>
      link.getAttribute("href") === "/how-signing-works")).toBe(true);
  });

  it("renders the self-hosted film and links it from the landing schema", () => {
    const { container } = render(<Landing upload={{ megabytes: 18, pages: 500 }} />);
    const film = screen.getByRole("region", { name: "Watch Inwitness in action" });
    const player = film.querySelector("video");
    expect(player).toHaveAccessibleName("Watch Inwitness in action");
    expect(player).toHaveAttribute("controls");
    expect(player).toHaveAttribute("preload", "none");
    expect(player).toHaveAttribute("playsinline");
    const posterPath = "/films/inwitness-demo-poster.jpg";
    const videoPath = "/films/inwitness-demo.mp4";
    expect(player).toHaveAttribute("poster", posterPath);
    expect(player?.querySelector('source[type="video/mp4"]')).toHaveAttribute("src", videoPath);
    expect(player?.querySelector('track[kind="captions"][srclang="en"]'))
      .toHaveAttribute("src", "/films/inwitness-demo.en.vtt");

    const { "@graph": graph } = JSON.parse(container.querySelector('main > script[type="application/ld+json"]')!.textContent!);
    const video = { "@id": "https://inwitness.app/#demo-film" };
    expect(graph).toContainEqual({
      ...video, "@type": "VideoObject", name: "Inwitness: free e-signature for small organizations",
      description: t("landing.film.description"), thumbnailUrl: "https://inwitness.app" + posterPath,
      contentUrl: "https://inwitness.app" + videoPath, uploadDate: "2026-12-26", duration: "PT1M20S",
      inLanguage: "en", publisher: { "@id": "https://inwitness.app/#organization" },
    });
    expect(graph).toContainEqual(expect.objectContaining({ "@type": "WebPage", url: "https://inwitness.app/", video }));
  });

  it("uses the hero allowance fallback when the limit settings are incomplete", () => {
    render(<Landing daily={42} upload={{ megabytes: 18, pages: 500 }} />);
    const hero = within(screen.getByRole("region", { name: /free e-signature/ }));
    expect(hero.getByText("Free for your whole organization. No credit card.")).toBeInTheDocument();
  });

  it("uses the same nine questions and answers in the landing disclosures and FAQPage schema", async () => {
    const { container } = render(<Landing daily={42} monthly={487} upload={{ megabytes: 18, pages: 500 }} />);
    const schema = JSON.parse(container.querySelector('#faq script[type="application/ld+json"]')!.textContent!);
    expect(schema["@type"]).toBe("FAQPage");
    const faq = screen.getByRole("region", { name: "Frequently asked questions" });
    const disclosures = [...faq.querySelectorAll("details")];
    expect(disclosures).toHaveLength(9);
    const entries = [];
    for (const details of disclosures) {
      expect(details.open).toBe(false);
      await userEvent.click(details.querySelector("summary")!);
      expect(details.open).toBe(true);
      const question = details.querySelector("h3")!.textContent;
      const answer = details.querySelector(".hb-details-body")!;
      expect(answer).toBeVisible();
      const text = answer.matches("p") ? answer.textContent
        : [...answer.querySelectorAll("p, li")].map((line) => line.textContent).join(" ");
      entries.push({
        "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text },
      });
    }
    expect(schema.mainEntity).toEqual(entries);
    expect(entries[0].acceptedAnswer.text).toBe("Yes, whether you work alone or with colleagues. Your organization shares 487 agreements per calendar month and 42 per day by default. Each agreement you send counts once, however many people sign it. The daily count resets at midnight in your workspace’s time zone, and the monthly count on the 1st. Drafts, practice samples, reminders and signer corrections don’t count toward it. New sends and signer corrections share a default of 250 distinct external addresses per UTC day. You can request 20 copies of completed agreements per UTC day by default.");
    expect(entries[5].acceptedAnswer.text).toBe("Yes. By default, all other signers get their invitations at once. If you’re signing too, sign in Inwitness. With signing order on, the next person’s invitation goes out when the one before finishes. Copy recipients don’t sign: they get the signed PDF and certificate when everyone finishes. Completion emails use attachments when the files fit, with download links available for larger files.");
  });

  it("publishes the company facts and backup period with the canonical legal links", () => {
    const { unmount } = render(<PrivacyPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Privacy policy" })
    ).toBeInTheDocument();
    expect(screen.getByText(/Supabase Pro daily backups for up to 7 days/)).toBeInTheDocument();
    expect(screen.getByText(t("privacy.signupCounts"))).toBeVisible();
    expect(screen.getByText("Last updated 26 Dec 2026")).toBeVisible();
    expect(screen.getByText(/The home page and legal pages have no analytics or advertising tags and write nothing to localStorage, sessionStorage or IndexedDB/)).toBeVisible();
    expect(within(screen.getByRole("contentinfo")).getAllByRole("link").map((link) => link.getAttribute("href")))
      .toEqual(["/try", "/how-signing-works", "/pricing", "/guides/connect-chatgpt-or-claude", "/brand", "/guides", "/support",
        "https://status.staygreen.io/inwitness", "https://github.com/phuryn/inwitness",
        "/privacy", "/terms", "/dpa", "/sub-processors"]);
    unmount();

    render(<TermsPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Terms of service" })
    ).toBeInTheDocument();
    expect(screen.getByText(/KRS 0000893173/)).toBeInTheDocument();
  });

  it("identifies which providers are sub-processors and explains optional Google sign-in", () => {
    render(<PrivacyPage />);
    expect(screen.getByRole("heading", { name: "Sub-processors" })).toHaveAttribute("id", "sub-processors");
    const table = within(screen.getByRole("table", { name: "Sub-processors" }));
    const others = within(screen.getByRole("list", { name: "Other service providers" }));
    expect(table.getAllByRole("row")).toHaveLength(providers.filter(({ role }) => role === "processor").length + 1);
    for (const provider of providers) {
      if (provider.role !== "processor") {
        expect(others.getByText(t(provider.detail))).toBeVisible();
        expect(table.queryByRole("cell", { name: provider.name })).not.toBeInTheDocument();
        continue;
      }
      const row = table.getByRole("cell", { name: provider.name }).closest("tr")!;
      expect(within(row).getByRole("cell", { name: t(provider.detail) })).toBeVisible();
    }

    expect(screen.getByText(t("legal.mailRetention"))).toBeVisible();
    expect(screen.getByRole("heading", { name: "Sign in with Google" })).toBeVisible();
    expect(screen.getByText(/openid, email, profile.*calls no other Google API/)).toBeVisible();
    expect(screen.getByText(/Google API Services User Data Policy.*Limited Use/)).toBeVisible();
    expect(screen.getByText(/never uses AI to generate, edit or analyze images/)).toBeVisible();
    expect(within(screen.getByRole("main")).getByRole("link", { name: "Data processing agreement" }))
      .toHaveAttribute("href", "/dpa");
  });

  it("links the standalone sub-processors page to the privacy sections its rows refer to", () => {
    render(<SubProcessorsPage />);
    const main = within(screen.getByRole("main"));
    expect(main.getByRole("link", { name: t("privacy.keepHeading") })).toHaveAttribute("href", "/privacy#retention");
    expect(main.getByRole("link", { name: t("privacy.transfersHeading") })).toHaveAttribute("href", "/privacy#transfers");
    render(<PrivacyPage />);
    expect(screen.getByRole("heading", { name: t("privacy.keepHeading") })).toHaveAttribute("id", "retention");
    expect(screen.getByRole("heading", { name: t("privacy.transfersHeading") })).toHaveAttribute("id", "transfers");
  });

  it("links to the sub-processors page from the data processing agreement", () => {
    render(<DataProcessingAgreement />);
    expect(within(screen.getByRole("main")).getByRole("link", { name: "Sub-processors" }))
      .toHaveAttribute("href", "/sub-processors");
    expect(screen.getByText(t("legal.mailRetention"))).toBeVisible();
  });

  it.each([
    ["privacy policy", PrivacyPage, [
      "Who is responsible", "If you are a member or administrator", "Sign in with Google",
      "If you are invited to sign from outside an organization", "If you receive a copy",
      "If you report a signing email", "If you visit the site or contact us",
      "Purposes and legal bases", "Information you need to provide", "Automated decision-making",
      "Emails and delivery records", "Files and signing evidence", "Cookies and browser storage",
      "Sub-processors", "Other service providers", "International transfers", "How long we keep it", "Security",
      "Your rights", "Complaints to a supervisory authority", "Children", "Changes to this policy", "Contact",
    ]],
    ["terms of service", TermsPage, [
      "Who provides Inwitness", "The service", "Free allowance and sending limits",
      "Accounts, organizations and roles", "The sender's responsibilities",
      "Simple electronic signatures and legal effect", "Acceptable use and prohibited content",
      "Abuse reports and sending suspensions", "Your content", "Personal data and the DPA",
      "Availability", "Liability", "Deleting agreements and closing an organization",
      "Changes to these terms", "Governing law", "Contact",
    ]],
    ["data processing agreement", DataProcessingAgreement, [
      "Subject matter, purpose and duration", "Personal data and people covered",
      "The organization's rights and obligations", "Documented instructions", "Confidentiality",
      "Security measures under Article 32", "Sub-processors and transfers",
      "Assistance with individual rights", "Assistance under Articles 32 to 36",
      "Return and deletion", "Compliance information and audits", "Contact and instructions",
    ]],
  ] as const)("renders the required sections in the %s", (_page, Page, headings) => {
    render(<Page />);
    const main = within(screen.getByRole("main"));
    for (const name of headings) expect(main.getByRole("heading", { name, level: 2 })).toBeVisible();
    expect(main.queryByText(/\{\{[^}]+\}\}/u)).not.toBeInTheDocument();
  });

  it("renders a transfer disclosure for each provider with a confirmed published safeguard", () => {
    render(<PrivacyPage />);
    const disclosures = within(screen.getByRole("list", { name: "International transfers" }));
    for (const provider of providers) {
      if ("transfer" in provider) {
        const detail = disclosures.getByText(t(provider.transfer));
        expect(detail).toBeVisible();
        expect(within(detail.closest("li")!).getByText(`${provider.name}.`)).toBeVisible();
      }
    }
  });

  it("labels the front-door member home button from __client_uat cookie and wraps auth screens in quiet chrome", () => {
    document.cookie = "__client_uat=; path=/; max-age=0";
    const { unmount } = render(<MemberHomeButton />);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/agreements"
    );
    unmount();

    document.cookie = "__client_uat=1733190000; path=/";
    const { unmount: unmountSignedIn } = render(<MemberHomeButton />);
    expect(
      screen.getByRole("link", { name: "Go to agreements" })
    ).toHaveAttribute("href", "/agreements");
    unmountSignedIn();
    document.cookie = "__client_uat=; path=/; max-age=0";

    render(
      <AuthChrome heading="Sign in to Inwitness" subtitle="Continue to your agreements.">
        <div data-testid="auth-slot" />
      </AuthChrome>
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Sign in to Inwitness" })
    ).toBeInTheDocument();
    expect(screen.getByTestId("auth-slot")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Terms" })).toHaveAttribute(
      "href",
      "/terms"
    );
    expect(screen.getByRole("link", { name: "Privacy policy" })).toHaveAttribute(
      "href",
      "/privacy"
    );
  });

  it("renders Julia's first-run home and creates a practice sample on click", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    const { member, organization } = await store.member.getCurrentMember();

    render(
      <DataProvider store={store}>
        <FirstRunHome member={member} organization={organization} />
      </DataProvider>
    );

    expect(
      screen.getByRole("heading", { level: 1, name: "Welcome, Julia" })
    ).toBeInTheDocument();
    expect(screen.getByText("Nothing sent yet")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Send a sample to yourself/i })
    );
    expect(
      await screen.findByText("Sample sent to julia@wronadesign.example")
    ).toBeInTheDocument();
  });

  it("shows the chosen rail view's empty state on a first-run workspace and shows a banner after sending a sample to self", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    // Picking ?view=needs-signature on a 0-agreement workspace shows that view's empty state
    currentSearchParams = new URLSearchParams(
      "workspace=first-run&view=needs-signature"
    );
    const { unmount } = render(
      <DataProvider store={store}>
        <AgreementsWorkspace />
      </DataProvider>
    );
    expect(await screen.findByText("Nothing waits for you")).toBeInTheDocument();
    unmount();

    // On default first-run home, clicking "Send a sample to yourself" transitions to the list WITH a confirmation banner
    currentSearchParams = new URLSearchParams("workspace=first-run");
    render(
      <DataProvider store={store}>
        <AgreementsWorkspace />
      </DataProvider>
    );
    await user.click(
      await screen.findByRole("button", { name: /Send a sample to yourself/i })
    );
    expect(
      await screen.findByText("Sample sent to julia@wronadesign.example")
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Sign now/i }).length).toBeGreaterThanOrEqual(1);
    currentSearchParams = new URLSearchParams();
  });

  it("renders Brightline agreements with separate Sign links and distinct New agreement choices", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const { member, organization } = await store.member.getCurrentMember();
    const agreements = await store.agreements.listAgreements({ view: "all" });
    const counts = await store.agreements.getViewCounts();

    render(
      <DataProvider store={store}>
        <AgreementsList
          member={member}
          organization={organization}
          view="all"
          onSelectView={vi.fn()}
          query=""
          onQueryChange={vi.fn()}
          agreements={agreements}
          counts={counts}
        />
      </DataProvider>
    );

    expect(
      screen.getByRole("heading", { level: 1, name: "All agreements" })
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("Services agreement — Nordhavn Logistics").length
    ).toBeGreaterThan(0);

    const signLinks = screen.getAllByRole("link", { name: "Sign" });
    expect(signLinks.length).toBeGreaterThan(0);
    for (const sign of signLinks) {
      const row = sign.closest(".hb-row-target")!;
      const titleLink = row.querySelector(".hb-row-link")!;
      expect(sign).toHaveClass("hb-row-control");
      expect(sign).toHaveAttribute("href", titleLink.getAttribute("href") + "/sign");
      expect(titleLink).not.toContainElement(sign);
    }

    const trigger = screen.getByRole("button", { name: /New agreement/i });
    const popover = document.getElementById(trigger.getAttribute("popovertarget")!)!;
    const items = within(popover).getAllByRole("menuitem", { hidden: true });
    expect(items).toHaveLength(2);
    const iconNames = items.map((item) =>
      item.querySelector("svg")?.getAttribute("data-icon")
    );
    expect(new Set(iconNames).size).toBe(iconNames.length);
  });

  it.each(["agreements", "templates", "documents", "all"])("shows a Library upload from the %s filter", async (kind) => {
    const user = userEvent.setup();
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member, organization } = await store.member.getCurrentMember();
    const originalUrl = window.location.href;
    const path = "/library/client?source=test";
    const file = new File(["PDF"], "offer.pdf", { type: "application/pdf" });
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ contentType: file.type, ticket: "ticket" }))
      .mockResolvedValueOnce(Response.json({ id: "document" }));
    refreshMock.mockClear();
    try {
      window.history.replaceState(null, "", kind === "all" ? path : `${path}&kind=${kind}`);
      function library(uploaded: boolean) {
        currentSearchParams = new URLSearchParams(window.location.search);
        return <DataProvider store={store}>
          <LibraryWorkspace member={member} organization={organization} folders={[]} folderId="client"
            documents={uploaded ? [{ id: "document", name: file.name, extension: "pdf", page_count: 1, updated_at: "2026-12-02" }] : []}
            agreements={[]} sentCopies={[]} templates={[]} />
        </DataProvider>;
      }
      const { rerender } = render(library(false));
      const toolbar = screen.getByRole("group", { name: "Library contents" }).parentElement!;
      if (kind === "documents") {
        expect(toolbar.children).toHaveLength(1);
        expect(screen.getByRole("button", { name: "Upload" })).toBeVisible();
      } else {
        const template = kind === "templates";
        expect(within(toolbar).getByRole("link", { name: template ? "New template" : "New agreement" }))
          .toHaveAttribute("href", template ? "/templates/new?folder=client" : "/agreements/new?folder=client");
      }
      if (kind === "templates") {
        expect(screen.getByText("Only templates in this folder are shown.")).toBeVisible();
        expect(screen.getByRole("link", { name: "View templates in all folders" })).toHaveAttribute("href", "/templates");
      }
      if (kind === "all") {
        expect(screen.getByText(/Upload a PDF or Word file to keep here without sending it/)).toBeVisible();
      }
      await user.upload(screen.getByLabelText("PDF or Word file"), file);
      await waitFor(() => expect(refreshMock).toHaveBeenCalledOnce());
      rerender(library(true));
      expect(window.location.pathname + window.location.search).toBe(kind === "documents" ? path + "&kind=documents" : path);
      expect(screen.getByRole("link", { name: file.name })).toBeVisible();
      expect(screen.getByText(/“Save as template” in its menu keeps signer roles, field positions and spaces for details you fill in each time/)).toBeVisible();
      if (kind === "documents") {
        expect(toolbar.children).toHaveLength(1);
        expect(screen.getByRole("button", { name: "Send for signature" })).toBeVisible();
        await user.click(screen.getByRole("button", { name: "Actions for offer.pdf" }));
        expect(screen.getByRole("link", { name: "Save as template" })).toHaveAttribute("href", "/templates/new?document=document");
      }
    } finally {
      fetch.mockRestore();
      currentSearchParams = new URLSearchParams();
      window.history.replaceState(null, "", originalUrl);
    }
  });

  it("returns focus on Keep editing and Escape and deletes a draft only after confirmation", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const erase = vi.fn().mockResolvedValue(true);
    store.agreements.deleteAgreement = erase;
    replaceMock.mockClear();
    render(<DataProvider store={store}>
      <DeleteAgreementButton agreement={{ id: "draft", title: "Offer", status: "draft" }} returnHref="/agreements?view=drafts" />
    </DataProvider>);
    const trigger = screen.getByRole("button", { name: "Delete draft" });
    for (const dismiss of ["Keep editing", "Escape"]) {
      await user.click(trigger);
      const dialog = screen.getByRole("dialog", { name: "Delete this draft?" });
      expect(dialog).toHaveAccessibleDescription(/file and .*fields.*restored/);
      const keep = within(dialog).getByRole("button", { name: "Keep editing" });
      expect(keep).toHaveFocus();
      if (dismiss === "Escape") await user.keyboard("{Escape}");
      else await user.click(keep);
      expect(dialog).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
      expect(erase).not.toHaveBeenCalled();
      expect(replaceMock).not.toHaveBeenCalled();
    }
    await user.click(trigger);
    const confirm = within(screen.getByRole("dialog")).getByRole("button", { name: "Delete draft" });
    expect(confirm).toHaveClass("hb-btn-danger");
    expect(erase).not.toHaveBeenCalled();
    await user.click(confirm);
    expect(erase).toHaveBeenCalledExactlyOnceWith("draft", false);
    expect(replaceMock).toHaveBeenCalledExactlyOnceWith("/agreements?view=drafts");
  });

  it("keeps Library row menus outside the title link and opens them by pointer and keyboard", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member, organization } = await store.member.getCurrentMember();
    const folders = [{ id: "client-folder", name: "Client work", parentId: null, updatedAt: "2026-12-02T10:00:00Z" }];
    render(<DataProvider store={store}>
      <LibraryWorkspace member={member} organization={organization} folders={folders} folderId={null} documents={[]}
        agreements={[]} sentCopies={[]} templates={[]} />
    </DataProvider>);
    const row = screen.getByRole("row", { name: /Client work/ });
    expect(screen.getByRole("link", { name: "All templates" })).toHaveAttribute("href", "/templates");
    const link = within(row).getByRole("link", { name: "Client work" });
    const trigger = within(row).getByRole("button", { name: "Actions for Client work" });
    const originalUrl = window.location.href;
    expect(link).toHaveClass("hb-row-link");
    expect(trigger).toHaveClass("hb-row-control");
    expect(link).not.toContainElement(trigger);
    await user.click(trigger);
    await user.click(within(screen.getByRole("dialog", { name: "Client work" })).getByRole("button", { name: "Close" }));
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(within(screen.getByRole("dialog", { name: "Client work" })).getByRole("button", { name: "Rename" })).toBeVisible();
    expect(window.location.href).toBe(originalUrl);
  });

  it("renders both sun and moon icons in ThemeToggle and flips from device dark preference", async () => {
    const user = userEvent.setup();
    document.documentElement.removeAttribute("data-theme");
    document.cookie = "inwitness-theme=; path=/; max-age=0";

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("dark"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const { container } = render(<ThemeToggle />);
      expect(container.querySelector('[data-icon="sun"]')).toBeInTheDocument();
      expect(container.querySelector('[data-icon="moon"]')).toBeInTheDocument();

      const toggle = screen.getByRole("button");
      await user.click(toggle);
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");

      await user.click(toggle);
      expect(document.documentElement).not.toHaveAttribute("data-theme");
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
