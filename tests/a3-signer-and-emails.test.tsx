import fs from "node:fs";
import path from "node:path";
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SigningDemo } from "@/app/try/SigningDemo";
import { EmailPreviewWorkbench } from "@/components/email/EmailPreviewWorkbench";
import { AdoptSignatureDialog } from "@/components/signing/AdoptSignatureDialog";
import { SigningExperience } from "@/components/signing/SigningExperience";
import { SigningTurnNotice } from "@/components/signing/SigningTurnNotice";
import { DataProvider } from "@/lib/data";
import { t } from "@/i18n";
import type { SigningRepository } from "@/lib/data/interfaces";
import type { AgreementField, SigningSession } from "@/lib/data/types";
import { createSampleDataStore } from "@/lib/data/sample/store";
import { createSigningDemoStore, demoSigningAccess } from "@/lib/data/signing-demo";
import { buildSampleP1Emails } from "@/lib/email/sample-data";
import { DEFAULT_APP_BASE_URL, toAbsoluteAppUrl } from "@/lib/email/templates";
import { DRAWN_FIELD_VALUE, drawingPath, type DrawingStrokes } from "@/lib/domain/drawn-signature";
import type { PdfStampFontFace } from "@/lib/pdf/fonts";

vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  usePathname: () => "/sign/fixture",
}));
vi.mock("next/link", () => ({
  default: ({ href, children, className, target, rel, download }: ComponentProps<"a">) =>
    <a href={href} className={className} target={target} rel={rel} download={download} data-next-link="true">{children}</a>,
}));

vi.mock("@/lib/pdf/fonts", async (original) => ({
  ...await original<typeof import("@/lib/pdf/fonts")>(),
  loadBrowserPdfPreviewFace: async (face: PdfStampFontFace) =>
    (await (await import("./fixtures/signature-fonts")).loadFixturePreviewFonts())[face]!,
}));

async function confirmTyped(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.click(within(dialog).getByRole("tab", { name: "Type" }));
  const confirm = within(dialog).getByRole("button", { name: "Adopt and sign" });
  await waitFor(() => expect(confirm).toBeEnabled());
  await user.click(confirm);
}

const ROOT_DIR = path.resolve(__dirname, "..");

const { loadPdfDocumentMock, startRenderPdfPageToCanvasMock } = vi.hoisted(
  () => ({
    loadPdfDocumentMock: vi.fn(),
    startRenderPdfPageToCanvasMock: vi.fn(),
  })
);

vi.mock("@/lib/pdf/viewer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pdf/viewer")>();
  return {
    ...actual,
    preparePdfViewer: vi.fn(),
    loadPdfDocument: loadPdfDocumentMock,
    startRenderPdfPageToCanvas: startRenderPdfPageToCanvasMock,
  };
});

function createFakePdfDoc(numPages = 3) {
  return {
    numPages,
    loadingTask: {
      destroy: vi.fn().mockResolvedValue(undefined),
    },
    getPage: vi.fn().mockResolvedValue({
      getViewport: ({ scale }: { scale: number }) => ({
        width: 595.28 * scale,
        height: 841.89 * scale,
      }),
      getTextContent: vi.fn().mockResolvedValue({ items: [] }),
    }),
  };
}

const originalIntersectionObserver = globalThis.IntersectionObserver;

function signerMenuChoices(trigger: HTMLElement) {
  const popover = document.getElementById(trigger.getAttribute("popovertarget")!);
  expect(popover).toHaveAttribute("popover", "auto");
  // jsdom applies the closed style. The browser test exercises the actual invoker.
  popover!.style.display = "block";
  return within(popover!);
}

describe("Stage A3 signer flow (/sign/[token] and /agreements/[id]/sign)", () => {
  it("frames an early signing turn with the agreement, sender and Inwitness footer", () => {
    render(<SigningTurnNotice
      title="Ordered services agreement"
      senderName="Bea Tester"
      organization={{ name: "Bea Tester", logoKind: "monogram" }}
      predecessors={["Sofia Reader"]}
      member
    />);

    const header = within(screen.getByRole("banner"));
    expect(header.getByText("Ordered services agreement")).toBeVisible();
    expect(header.getByText("From Bea Tester")).toBeVisible();
    expect(header.getByRole("button", { name: /Switch to (dark|light) theme/u })).toBeVisible();
    const menu = signerMenuChoices(header.getByRole("button", { name: /^Menu$/ }));
    expect(menu.getByRole("menuitem", { name: "Help: how signing works" })).toBeVisible();
    expect(menu.queryByRole("menuitem", { name: "Download PDF" })).not.toBeInTheDocument();

    const footer = within(screen.getByRole("contentinfo", { name: "Inwitness links" }));
    expect(footer.getByText("Inwitness")).toBeVisible();
    expect(footer.getByRole("link", { name: "Privacy policy" })).toHaveAttribute("href", "/privacy");
    expect(footer.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Back to agreements" })).toHaveAttribute("href", "/agreements");
    expect([...document.querySelectorAll("a[data-next-link]")].map((link) => link.getAttribute("href"))).toEqual([]);
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    loadPdfDocumentMock.mockReset();
    loadPdfDocumentMock.mockImplementation(async () => createFakePdfDoc(3));
    startRenderPdfPageToCanvasMock.mockReset();
    startRenderPdfPageToCanvasMock.mockImplementation(
      (_doc: unknown, pageNumber: number, _canvas: unknown, scale = 1) => ({
        promise: Promise.resolve({
          pageNumber,
          widthPt: 595.28,
          heightPt: 841.89,
          widthPx: 595.28 * scale,
          heightPx: 841.89 * scale,
          scale,
        }),
        cancel: vi.fn(),
      })
    );
  });

  afterEach(() => {
    globalThis.IntersectionObserver = originalIntersectionObserver;
    vi.unstubAllGlobals();
  });

  async function revisionedSigning(types: AgreementField["type"][], optional?: AgreementField["type"], asMember = false) {
    const user = userEvent.setup();
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const token = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const lookup = await store.signing.getSession(token);
    if (lookup.state !== "active") throw new Error("Missing test signing session.");
    const access = asMember ? { kind: "member" as const, agreementId: lookup.session.agreement.id } : token;
    let current: SigningSession = {
      ...lookup.session,
      signer: { ...lookup.session.signer, consentedAt: "2026-12-03T08:00:00Z", adoptedStyle: undefined },
      signerSavedStyle: "script", revision: 1,
      myFields: [...types, ...(optional ? [optional] : [])].map((type, index) => ({
        id: type, type, signerId: lookup.session.signer.id, required: type !== optional,
        label: type === "text" && type === optional ? "Contract note" : undefined,
        rect: { page: 1, x: 30, y: 680 - index * 80, width: 200, height: 40 },
        value: type === "checkbox" ? false : undefined,
      })),
    };
    const save = vi.fn<SigningRepository["saveFieldValue"]>(async (_access, id, value, revision) => {
      if (revision === undefined || revision !== current.revision) throw new Error("Stale signing draft.");
      current = { ...current, revision: revision + 1,
        myFields: current.myFields.map((field) => field.id === id ? { ...field, value } : field) };
      return { fieldId: id, value, revision: current.revision };
    });
    const adopt = vi.fn<SigningRepository["adoptSignature"]>(async (_access, style, revision) => {
      if (revision === undefined || revision !== current.revision) throw new Error("Stale signing draft.");
      current = { ...current, revision: revision + 1,
        signer: { ...current.signer, adoptedStyle: style },
        myFields: current.myFields.map((field) => field.type === "signature" ? { ...field, value: current.signer.name } : field) };
      return current;
    });
    render(<DataProvider store={{ ...store, signing: {
      ...store.signing, getSession: async () => ({ state: "active", session: current }),
      getDocumentBytes: async () => new Uint8Array([0]), saveFieldValue: save, adoptSignature: adopt,
    } }}><SigningExperience access={access} /></DataProvider>);
    const next = await screen.findByRole("button", { name: /^Next ·/ });
    const firstField = document.querySelector(".hb-sign-fields-list button.hb-fbox");
    await waitFor(() => expect(firstField).toBeEnabled());
    return { user, access, next, save, adopt };
  }

  it("renders a previous signer's committed drawing on the document", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const lookup = await store.signing.getSession(access);
    if (lookup.state !== "active") throw new Error("Missing test signing session.");
    const session = lookup.session;
    const peer = session.agreement.signers.find(({ id }) => id !== session.signer.id)!;
    const strokes: DrawingStrokes = [[[20, 30], [450, 275], [850, 115]]];
    render(<DataProvider store={{ ...store, isSampleData: false, signing: {
      ...store.signing, getDocumentBytes: async () => new Uint8Array([0]),
    } }}>
      <SigningExperience access={access} initialSession={{
        ...session,
        signer: { ...session.signer, consentedAt: "2026-12-03T08:00:00Z" },
        otherCommittedFields: [{
          id: "peer-signature", type: "signature", signerId: peer.id, required: true,
          rect: { page: 1, x: 30, y: 680, width: 200, height: 40 },
          value: DRAWN_FIELD_VALUE, filledAt: "2026-12-03T08:00:00Z", committedStrokes: strokes,
        }],
      }} />
    </DataProvider>);
    await waitFor(() => expect(document.querySelector(".hb-pdf-overlay .hb-drawn-stamp-ink"))
      .toHaveAttribute("d", drawingPath(strokes)));
  });

  it.each([
    ["company", "Company"], ["job_title", "Job title"], ["date", "Date"], ["text", "Text"],
  ] as const)("opens a focusable desktop %s input inside its PDF field", async (type, label) => {
    const { user, next } = await revisionedSigning([type]);
    await user.click(next);
    const input = await screen.findByLabelText(`Required · ${label}`, { selector: "input" });
    expect(input.closest(".hb-pdf-overlay")).toBeTruthy();
    expect(input).toHaveFocus();
    expect(input).toBeRequired();
    expect(input).toHaveAttribute("type", type === "date" ? "date" : "text");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses the field label and keeps automatic, checkbox and signature controls outside the text editor", async () => {
    const { user, next } = await revisionedSigning(["full_name", "email", "date_signed", "checkbox", "initials"], "text");
    expect(screen.queryByRole("button", { name: /^Edit on page: (Full name|Email|Date signed|Checkbox|Initials)$/ })).toBeNull();
    await user.click(next);
    expect(screen.getByRole("button", { name: /Tap to check/ })).toHaveFocus();
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard(" ");
    await user.click(screen.getByRole("button", { name: /^Next ·/ }));
    expect(await screen.findByRole("dialog", { name: "Adopt your signature" })).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Edit on page: Contract note" }));
    expect(await screen.findByLabelText("Optional · Contract note", { selector: "input" })).not.toBeRequired();
  });

  it("saves on Enter, advances with the returned revision and restores the saved value on Escape", async () => {
    const { user, access, next, save } = await revisionedSigning(["company", "job_title"]);
    await user.click(next);
    const company = await screen.findByRole("textbox", { name: "Required · Company" });
    await user.type(company, "Fernhill{Enter}");
    const job = await screen.findByRole("textbox", { name: "Required · Job title" });
    expect(job).toHaveFocus();
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "company", "Fernhill", 1);
    await user.type(job, "Owner{Enter}");
    expect(await screen.findByRole("button", { name: "Finish" })).toBeEnabled();
    expect(save).toHaveBeenLastCalledWith(access, "job_title", "Owner", 2);
    const field = screen.getByRole("button", { name: "Edit on page: Job title" });
    await user.click(field);
    const editor = await screen.findByRole("textbox", { name: "Required · Job title" });
    await user.clear(editor);
    await user.type(editor, "Reviewer{Escape}");
    expect(screen.queryByRole("textbox", { name: "Required · Job title" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit on page: Job title" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Edit on page: Job title" })).toHaveTextContent("Owner");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("requires a fresh Enter on Finish after saving the last text field", async () => {
    const { user, next } = await revisionedSigning(["company"]);
    await user.click(next);
    await user.type(await screen.findByRole("textbox"), "Fernhill{Enter}");
    const finish = await screen.findByRole("button", { name: "Finish" });
    expect(finish).toHaveFocus();
    expect(fireEvent.keyDown(finish, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(finish, { key: "Enter", repeat: false })).toBe(true);
  });

  it("keeps typed text and the existing error after a failed commit", async () => {
    const { user, next, save } = await revisionedSigning(["company", "checkbox"]);
    save.mockRejectedValueOnce(new Error("The form changed. Reopen this agreement and try again."));
    await user.click(next);
    const company = await screen.findByRole("textbox", { name: "Required · Company" });
    await user.type(company, "Fernhill{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("The form changed. Reopen this agreement and try again.");
    expect(company).toHaveValue("Fernhill");
    expect(company).toHaveAttribute("aria-invalid", "true");
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps the phone sheet across text fields and closes it on the next checkbox", async () => {
    vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
      media, matches: media === "(max-width: 768px)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const { user, access, next, save } = await revisionedSigning(["company", "job_title", "checkbox"]);
    await user.click(next);
    const sheet = await screen.findByRole("region", { name: "Required · Company" });
    const input = within(sheet).getByRole("textbox", { name: "Required · Company" });
    expect(document.querySelector(".hb-sign-fields-list")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit on page: Company" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit on page: Job title" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Checkbox" })).toHaveAttribute("aria-pressed", "false");
    await user.type(input, "Fernhill");
    await user.click(within(sheet).getByRole("button", { name: "Next · 1 of 3" }));
    const nextSheet = await screen.findByRole("region", { name: "Required · Job title" });
    const job = within(nextSheet).getByRole("textbox", { name: "Required · Job title" });
    expect(nextSheet).toBe(sheet);
    expect(job).toBe(input);
    expect(job).toHaveFocus();
    await user.type(job, "Owner");
    await user.click(within(nextSheet).getByRole("button", { name: "Next · 2 of 3" }));
    await waitFor(() => expect(nextSheet).not.toHaveAttribute("role", "region"));
    expect(screen.getByRole("button", { name: /Tap to check/ })).toHaveFocus();
    expect(save.mock.calls).toEqual([[access, "company", "Fernhill", 1], [access, "job_title", "Owner", 2]]);

    await user.click(screen.getByRole("button", { name: "Edit on page: Company" }));
    const reopened = await screen.findByRole("region", { name: "Required · Company" });
    const savedCompany = within(reopened).getByRole("textbox");
    await user.clear(savedCompany);
    await user.type(savedCompany, "Fernhill Studio");
    await user.click(within(reopened).getByRole("button", { name: "Close field editor" }));
    await waitFor(() => expect(reopened).not.toHaveAttribute("role", "region"));
    expect(save).toHaveBeenLastCalledWith(access, "company", "Fernhill Studio", 3);
    expect(screen.getByRole("button", { name: /Fernhill Studio/ })).toHaveFocus();
  });

  it("keeps the active phone preview on an optional field and returns to its row on Escape", async () => {
    vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
      media, matches: media === "(max-width: 768px)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const { user, save } = await revisionedSigning(["company", "signature"], "text");
    await user.click(screen.getByRole("button", { name: /Contract note \(optional\)/ }));
    await user.keyboard("Draft");
    const preview = document.querySelectorAll(".hb-placed-field-selected");
    expect(preview).toHaveLength(1);
    expect(preview[0]).toHaveTextContent("Draft");
    expect(preview[0]).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("button", { name: "Signature" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: /Contract note \(optional\)/ })).toHaveFocus();
    expect(save).not.toHaveBeenCalled();
  });

  it("requires a date, then saves the native date input in ISO format", async () => {
    const { user, access, next, save } = await revisionedSigning(["date"]);
    await user.click(next);
    const date = await screen.findByLabelText("Required · Date", { selector: "input[type=date]" });
    fireEvent.change(date, { target: { value: "2026-02-30" } });
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a value for Date.");
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(date, { target: { value: "2026-12-03" } });
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "Finish" })).toBeEnabled();
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "date", "2026-12-03", 1);
  });

  it("saves on Tab blur and leaves focus on the next page control", async () => {
    const { user, access, save } = await revisionedSigning(["company", "job_title"]);
    const company = screen.getByRole("button", { name: "Edit on page: Company" });
    company.focus();
    await user.keyboard("{Enter}");
    await user.type(await screen.findByRole("textbox", { name: "Required · Company" }), "Sofia Co");
    await user.tab();
    const job = screen.getByRole("button", { name: "Edit on page: Job title" });
    expect(job).toHaveFocus();
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Required · Company" })).toBeNull());
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "company", "Sofia Co", 1);
    expect(job).toHaveFocus();
  });

  it("uses the same primary action for Next and Finish, with optional fields still empty", async () => {
    const { user, next } = await revisionedSigning(["checkbox"], "text");
    const bar = within(next.closest(".hb-bottombar")! as HTMLElement);
    expect.soft(bar.getAllByRole("button")).toEqual([next]);
    expect.soft(next).toHaveAccessibleName("Next · 1 of 1");
    expect.soft(next).toHaveClass("hb-btn-primary");
    await user.click(next);
    await user.keyboard(" ");

    const finish = await bar.findByRole("button", { name: "Finish" });
    expect.soft(finish).toBe(next);
    expect(finish).toBeEnabled();
    expect(bar.getByRole("status")).toHaveTextContent("Finish");
  });

  it("offers sign-up when an emailed signer finishes and email guidance when everyone finishes", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const lookup = await store.signing.getSession(access);
    if (lookup.state !== "active") throw new Error("Missing test signing session.");
    const base = lookup.session;
    function show(kind: "token" | "member", isOrgMember: boolean,
      state: "signing" | "waiting" | "completed" | "declined" | "voided" | "expired") {
      const session: SigningSession = {
        ...base,
        agreement: { ...base.agreement, status: state === "signing" ? "waiting" : state },
        signer: { ...base.signer, isOrgMember, status: state === "signing" ? "waiting" : "signed" },
        downloadUrl: state === "completed" ? "/download/fixture" : undefined,
        hasCertificate: state === "completed",
      };
      return render(<DataProvider store={{ ...store, isSampleData: false }}>
        <SigningExperience access={kind === "token" ? access : { kind, agreementId: base.agreement.id }}
          initialSession={session} />
      </DataProvider>);
    }

    const promotion = "Send a document free";
    const emailHelp = "Lost this page? Open your completion email for a copy.";
    const completed = show("token", false, "completed");
    expect.soft(screen.queryByRole("link", { name: promotion })).toHaveAttribute("href", "/sign-up?utm_source=signed");
    await screen.findByRole("link", { name: /^Signed PDF$/ });
    expect.soft([...completed.container.querySelectorAll("a[data-next-link]")].map((link) => link.getAttribute("href"))).toEqual([]);
    expect.soft(screen.queryByText(emailHelp)).toBeVisible();
    expect.soft(screen.queryByRole("link", { name: "Send your own documents with Inwitness" })).not.toBeInTheDocument();
    completed.unmount();
    const waiting = show("token", false, "waiting");
    expect.soft(screen.queryByRole("link", { name: promotion })).toHaveAttribute("href", "/sign-up?utm_source=signed");
    expect.soft([...waiting.container.querySelectorAll("a[data-next-link]")].map((link) => link.getAttribute("href"))).toEqual([]);
    expect(screen.queryByText(emailHelp)).not.toBeInTheDocument();
    waiting.unmount();
    for (const [kind, member, state] of [
      ["member", true, "completed"], ["token", true, "completed"],
      ["member", true, "waiting"], ["token", true, "waiting"], ["token", false, "signing"],
      ["token", false, "declined"], ["token", false, "voided"], ["token", false, "expired"],
    ] as const) {
      const view = show(kind, member, state);
      expect(screen.queryByRole("link", { name: promotion })).not.toBeInTheDocument();
      if (state === "completed") expect.soft(screen.queryByText(emailHelp)).toBeVisible();
      else expect(screen.queryByText(emailHelp)).not.toBeInTheDocument();
      expect.soft(screen.queryByRole("link", { name: "Send your own documents with Inwitness" })).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it.each([[["checkbox"], "1 required field left."], [["text", "checkbox"], "2 required fields left."]] as const)(
    "keeps the bottom hint to the remaining count for %j", async (types, message) => {
      const { next } = await revisionedSigning([...types]);
      await waitFor(() => expect(next.closest(".hb-bottombar")?.querySelector(".hb-progress")).toHaveTextContent(message));
      expect(next.closest(".hb-bottombar")?.querySelector(".hb-progress")?.textContent).toBe(message);
    },
  );

  it("only changes a checkbox on an explicit toggle after Next field", async () => {
    const { user, access, next, save } = await revisionedSigning(["checkbox"]);
    await user.click(next);
    expect(save).not.toHaveBeenCalled();
    const checkbox = screen.getByRole("button", { name: /Tap to check/ });
    expect(checkbox).toHaveFocus();
    expect(checkbox).toHaveAttribute("aria-pressed", "false");
    await user.keyboard(" ");
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "checkbox", true, 1);
  });

  it("focuses an unchecked checkbox after the inline Next action and from the field guide", async () => {
    const { user, access, next, save } = await revisionedSigning(["text", "checkbox"]);
    await user.click(next);
    const text = await screen.findByRole("textbox", { name: "Required · Text" });
    await user.type(text, "Approved");
    await user.click(next);
    await waitFor(() => expect(text).not.toBeInTheDocument());
    expect(save.mock.calls).toEqual([[access, "text", "Approved", 1]]);

    const checkbox = screen.getByRole("button", { name: /Tap to check/ });
    expect(checkbox).toHaveFocus();
    expect(checkbox).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Next field: Checkbox" }));
    expect(checkbox).toHaveFocus();
    expect(save).toHaveBeenCalledTimes(1);
    await user.keyboard(" ");
    expect(save).toHaveBeenLastCalledWith(access, "checkbox", true, 2);
    const checked = await screen.findByRole("button", { name: /Checked/ });
    expect(checked).toHaveAttribute("aria-pressed", "true");
    await user.click(checked);
    expect(save).toHaveBeenLastCalledWith(access, "checkbox", false, 3);
  });

  it("adopts a saved style with the revision returned by the inline save", async () => {
    const { user, access, next, save, adopt } = await revisionedSigning(["text", "signature"], undefined, true);
    await user.click(next);
    const text = await screen.findByRole("textbox", { name: "Required · Text" });
    await user.type(text, "Approved{Enter}");
    await confirmTyped(user, await screen.findByRole("dialog", { name: "Adopt your signature" }));
    await waitFor(() => expect(adopt).toHaveBeenCalledWith(access, "script", 2));
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "text", "Approved", 1);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeEnabled();
  });

  it("cancels the repeated Enter click on a guided checkbox but allows the next press", async () => {
    const { user, access, next, save } = await revisionedSigning(["checkbox", "text"]);
    await user.click(next);
    await user.keyboard("{Enter}");
    const checked = screen.getByRole("button", { name: /Checked/ });
    expect(checked).toHaveFocus();
    expect(fireEvent.keyDown(checked, { key: "Enter", repeat: true })).toBe(false);
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "checkbox", true, 1);
    await user.keyboard("{Enter}");
    expect(save).toHaveBeenLastCalledWith(access, "checkbox", false, 2);
  });

  it("keeps keyboard focus on the guided checkbox across two Space presses", async () => {
    const { user, access, next, save } = await revisionedSigning(["checkbox", "text"]);
    await user.click(next);
    const checkbox = screen.getByRole("button", { name: /Tap to check/ });
    expect(checkbox).toHaveFocus();

    await user.keyboard(" ");
    const checked = screen.getByRole("button", { name: /Checked/ });
    expect(checked).toHaveFocus();
    expect(screen.getByRole("button", { name: "Next field: Text" })).toBeVisible();
    await user.keyboard(" ");

    expect(save.mock.calls).toEqual([[access, "checkbox", true, 1], [access, "checkbox", false, 2]]);
    expect(screen.getByRole("button", { name: /Tap to check/ })).toHaveFocus();
  });

  it.each([
    { state: "first signer done", sample: false, signed: true, completed: false, available: false, show: false },
    { state: "final PDF pending", sample: false, signed: true, completed: false, available: true, show: false },
    { state: "before signing", sample: false, signed: false, completed: false, available: false, show: true },
    { state: "final PDF ready", sample: false, signed: true, completed: true, available: true, show: true },
    { state: "sample signer done", sample: true, signed: true, completed: false, available: false, show: true },
  ])("shows the Download PDF menu item only when available ($state)", async ({ sample, signed, completed, available, show }) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const lookup = await store.signing.getSession(access);
    if (lookup.state !== "active") throw new Error("Missing test signing session.");
    const signer: SigningSession["signer"] = {
      ...lookup.session.signer,
      status: signed ? "signed" : "opened",
      signedAt: signed ? "2026-12-03T08:30:00Z" : undefined,
    };
    const session: SigningSession = {
      ...lookup.session,
      agreement: {
        ...lookup.session.agreement,
        status: completed ? "completed" : "waiting",
        signers: lookup.session.agreement.signers.map((peer) => peer.id === signer.id ? signer : peer),
      },
      signer,
      completionPending: available && !completed,
      downloadUrl: available ? "/download/fixture" : undefined,
    };
    render(<DataProvider store={{ ...store, isSampleData: sample, signing: {
      ...store.signing, getSession: async () => ({ state: "active", session }),
      getDocumentBytes: async () => new Uint8Array([0]),
    } }}><SigningExperience access={access} /></DataProvider>);
    if (signed && !available && !sample) {
      expect(await screen.findByRole("heading", { name: "Done. You've signed." })).toBeVisible();
    }

    const menu = signerMenuChoices(await screen.findByRole("button", { name: /^Menu\b/ }));
    expect(menu.getByRole("menuitem", { name: "Help: how signing works" })).toBeVisible();
    const download = menu.queryByRole("menuitem", { name: "Download PDF" });
    if (show) expect(download).toBeVisible();
    else expect(download).not.toBeInTheDocument();
  });

  it("walks Sofia through consent, read-only Full name (finding 7), guided Next field, non-editable Adopt signature, and Finish", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-nordhavn-sofia" }}
        />
      </DataProvider>
    );

    // Step 1: Consent screen with Brightline branding, Sample data tag, and quiet Inwitness footer
    expect(
      await screen.findByRole("heading", { name: "Agree to sign electronically" })
    ).toBeInTheDocument();
    expect(screen.getByText("Sample data")).toBeInTheDocument();
    expect(
      screen.getByText("From Agnieszka Marciniak, Brightline Software")
    ).toBeInTheDocument();
    const help = "Questions about this document? Contact Agnieszka Marciniak. Inwitness never asks for your password.";
    expect(within(screen.getByRole("main")).getByText(help)).toBeVisible();
    const footer = screen.getByRole("contentinfo", { name: "Inwitness links" });
    expect(within(footer).getByText("Inwitness")).toBeInTheDocument();
    expect(
      within(footer).getByRole("link", { name: "Privacy policy" })
    ).toHaveAttribute("href", "/privacy");
    expect(within(footer).getByRole("link", { name: "Terms" })).toHaveAttribute(
      "href",
      "/terms"
    );

    // Wait for document bytes to load and enable Continue
    const continueBtn = screen.getByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueBtn).toBeEnabled());

    // Continuing without checking "I agree" shows an inline error
    await user.click(continueBtn);
    expect(
      screen.getByText(
        "Confirm that you agree to sign electronically before continuing."
      )
    ).toBeInTheDocument();

    // Check "I agree" and continue to Fill and sign
    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);

    // Sofia starts at 1 of 4 done because Full name is auto-filled.
    expect(await screen.findByText("1 of 4 done")).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByText(help)).toBeVisible();
    for (const link of within(screen.getByRole("contentinfo", { name: "Inwitness links" })).getAllByRole("link")) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(screen.queryByRole("button", { name: "Finish" })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Next · 2 of 4" })
    ).toBeInTheDocument();

    // Full name is rendered as a read-only non-button (finding 7).
    const readOnlyBoxes = document.querySelectorAll('[data-readonly="true"]');
    expect(readOnlyBoxes.length).toBeGreaterThanOrEqual(1);
    expect(readOnlyBoxes[0].tagName).toBe("DIV");
    expect(readOnlyBoxes[0]).toHaveTextContent("Sofia Lindqvist");
    await user.click(readOnlyBoxes[0]);
    expect(
      screen.queryByRole("dialog", { name: /Fill Full name/i })
    ).not.toBeInTheDocument();

    // Tap Next field -> opens Adopt your signature with focus on checked Script style and NO name input
    await user.click(
      screen.getByRole("button", { name: "Next · 2 of 4" })
    );
    const adoptDialog = await screen.findByRole("dialog", {
      name: "Adopt your signature",
    });
    expect(within(adoptDialog).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(adoptDialog).getByRole("tab", { name: "Draw" })).toHaveFocus();
    await confirmTyped(user, adoptDialog);

    // Now 2 of 4 done; Next field is 3 of 4 (Job title)
    expect(await screen.findByText("2 of 4 done")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Next · 3 of 4" })
    );
    const titleInput = await screen.findByRole("textbox", { name: "Required · Job title" });
    await user.type(titleInput, "Procurement lead{Enter}");

    const dateInput = await screen.findByLabelText("Required · Date", { selector: "input" });
    fireEvent.change(dateInput, { target: { value: "2026-12-03" } });
    await user.keyboard("{Enter}");

    // All 4 done -> Finish is now enabled
    expect(await screen.findByText("4 of 4 done")).toBeInTheDocument();
    expect(
      screen.getByText("All done. Check the page, then finish.")
    ).toBeInTheDocument();
    const enabledFinish = screen.getByRole("button", { name: "Finish" });
    expect(enabledFinish).toBeEnabled();

    await user.click(enabledFinish);

    // Done screen: Tomasz still needs to sign
    expect(
      await screen.findByRole("heading", { name: "Done. You've signed." })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Tomasz Kowalczyk still needs to sign\./i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download what you signed/i })
    ).toBeInTheDocument();
  });

  it("keeps invitation consent disabled while the first page renders and if rendering fails", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const lookup = await store.signing.getSession(access);
    if (lookup.state !== "active") throw new Error("Missing test signing session.");
    const pending = Promise.withResolvers<never>();
    startRenderPdfPageToCanvasMock.mockReturnValue({ promise: pending.promise, cancel: vi.fn() });
    render(<DataProvider store={store}>
      <SigningExperience access={access} initialSession={lookup.session} />
    </DataProvider>);
    await waitFor(() => expect(startRenderPdfPageToCanvasMock).toHaveBeenCalled());
    const agree = screen.getByRole("checkbox", { name: "I agree" });
    const next = screen.getByRole("button", { name: "Continue" });
    expect(agree).toBeDisabled();
    expect(next).toBeDisabled();
    pending.reject(new Error("Failed drawing stream"));
    expect(await screen.findByText("Document couldn't load")).toBeVisible();
    expect(agree).toBeDisabled();
    expect(next).toBeDisabled();
  });

  it("stops signing when a later page can't be shown in full", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    await store.signing.recordConsent(access);
    const renderPage = startRenderPdfPageToCanvasMock.getMockImplementation()!;
    const lastPage = Promise.withResolvers<never>();
    startRenderPdfPageToCanvasMock.mockImplementation((doc: unknown, pageNumber: number, ...rest: unknown[]) =>
      pageNumber === 3 ? { promise: lastPage.promise, cancel: vi.fn() } : renderPage(doc, pageNumber, ...rest));
    render(<DataProvider store={store}><SigningExperience access={access} /></DataProvider>);
    const next = await screen.findByRole("button", { name: /^Next · / });
    await waitFor(() => expect(next).toBeEnabled());
    lastPage.reject(new Error("Could not render this PDF page."));
    expect((await screen.findAllByText("Document couldn't load")).length).toBeGreaterThan(0);
    expect(next).toBeDisabled();
    expect(screen.getByRole("img", { name: "PDF page 3" })).toHaveAttribute("data-pdf-status", "error");
  });

  it("shows a background failure inside Adopt and keeps Cancel available", async () => {
    const paint = startRenderPdfPageToCanvasMock.getMockImplementation()!;
    const check = Promise.withResolvers<never>();
    startRenderPdfPageToCanvasMock.mockImplementation((...args) =>
      args[1] === 2 ? { promise: check.promise, cancel: vi.fn() } : paint(...args));
    const { user, next } = await revisionedSigning(["signature"]);
    await user.click(next);
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("tab", { name: "Type" }));
    const confirm = dialog.getByRole("button", { name: "Adopt and sign" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await act(async () => check.reject(new Error("Missing font")));
    expect(confirm).toBeDisabled();
    expect(dialog.getByRole("alert")).toHaveTextContent(t("sign.documentLoadFailedBody"));
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("observes just one stage for the signing stack", async () => {
    const observed = new Set<Element>();
    vi.stubGlobal("ResizeObserver", class {
      observe(el: Element) { observed.add(el); }
      disconnect() {}
    });
    await revisionedSigning(["company"]);
    expect(screen.getAllByRole("img", { name: /PDF page/ })).toHaveLength(3);
    expect([...observed].filter(el => el.matches(".hb-pdf-stage"))).toHaveLength(1);
  });

  it("latches a fieldless page failure when scrolled away after paint", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const session = await store.signing.recordConsent(access);
    session.myFields = session.myFields.filter(field => field.rect.page === 1);
    const paint = startRenderPdfPageToCanvasMock.getMockImplementation()!;
    const check = Promise.withResolvers<never>();
    const cancel = vi.fn();
    startRenderPdfPageToCanvasMock.mockImplementation((...args) =>
      args[1] === 2 ? { painted: true, promise: check.promise, cancel } : paint(...args));
    const visibility = new Map<Element, (near: boolean) => void>();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(el: Element) { visibility.set(el, near => this.callback([{ isIntersecting: near }])); }
      disconnect() {}
    });
    render(<DataProvider store={store}><SigningExperience access={access} initialSession={session} /></DataProvider>);
    const finish = screen.getByRole("button", { name: "Finish" });
    await waitFor(() => expect(finish).toBeEnabled());
    const page = screen.getByRole("img", { name: "PDF page 2" });
    await act(async () => visibility.get(page)!(true));
    await act(async () => visibility.get(page)!(false));
    await act(async () => check.reject(new Error("Missing font")));
    expect(finish).toBeDisabled();
    expect(cancel).not.toHaveBeenCalled();
    expect(page).toHaveAttribute("data-pdf-status", "error");
    expect(sessionStorage.getItem("pdf-retry:" + session.agreement.document.id + ":2")).toBe("1");
  });

  it("rechecks an off-screen failed page without fields after reload before allowing Finish", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const access = { kind: "token", token: "tok-nordhavn-sofia" } as const;
    const session = await store.signing.recordConsent(access);
    session.myFields = session.myFields.filter(field => field.rect.page === 1);
    expect(session.myFields.every(field => field.value || !field.required)).toBe(true);
    const paint = startRenderPdfPageToCanvasMock.getMockImplementation()!;
    const check = Promise.withResolvers<void>();
    let failed = false;
    startRenderPdfPageToCanvasMock.mockImplementation((...args) => {
      const job = paint(...args);
      if (args[1] !== 2) return job;
      if (failed) return { ...job, promise: check.promise.then(() => job.promise) };
      failed = true;
      return { ...job, promise: Promise.reject(new Error("Missing image")) };
    });
    const view = <DataProvider store={store}><SigningExperience access={access} initialSession={session} /></DataProvider>;
    const first = render(view);
    await waitFor(() => expect(screen.getByRole("img", { name: "PDF page 2" })).toHaveAttribute("data-pdf-status", "error"));
    first.unmount();
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    render(view);
    await waitFor(() => expect(screen.getByRole("img", { name: "PDF page 1" })).toHaveAttribute("data-pdf-status", "ready"));
    const finish = screen.getByRole("button", { name: "Finish" });
    expect(finish).toBeDisabled();
    expect(screen.getByRole("img", { name: "PDF page 2" })).toHaveAttribute("data-pdf-status", "error");
    await act(async () => check.resolve());
    expect(finish).toBeEnabled();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("blocks consent and signing with a plain error when the PDF cannot be loaded (finding 6)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    vi.spyOn(store.signing, "getDocumentBytes").mockResolvedValue(null);

    // 1. Blocked on Consent screen
    const { unmount } = render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-nordhavn-sofia" }}
        />
      </DataProvider>
    );

    expect(await screen.findByText("Document couldn't load")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "I agree" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    unmount();

    // 2. Also blocked if the signer already consented and reloads without the document
    await store.signing.recordConsent({
      kind: "token",
      token: "tok-nordhavn-sofia",
    });
    render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-nordhavn-sofia" }}
        />
      </DataProvider>
    );

    expect(
      (
        await screen.findAllByText(
          "We couldn't load this PDF, so signing is paused. Reload the page or ask the sender for a fresh copy."
        )
      ).length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Document couldn't load").length).toBeGreaterThanOrEqual(
      1
    );
    for (const btn of screen.getAllByRole("button", { name: /^Next (?:field|·)/i })) {
      expect(btn).toBeDisabled();
    }
    expect(screen.queryByRole("button", { name: "Finish" })).not.toBeInTheDocument();
  });

  it("refuses overlong values and unsupported PDF glyphs in the inline input (finding 8)", async () => {
    const { user, access, next, save } = await revisionedSigning(["job_title"]);
    await user.click(next);
    const input = await screen.findByRole("textbox", { name: "Required · Job title" });

    // Overlong value is stopped with "Too long for this field."
    await user.type(
      input,
      "Senior Executive Vice President of Global Logistics Operations"
    );
    await user.keyboard("{Enter}");
    expect(screen.getByText("Too long for this field.")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    // Unsupported emoji / CJK glyph is stopped with a clear message
    await user.clear(input);
    await user.type(input, "Lead 😀");
    await user.keyboard("{Enter}");
    expect(
      screen.getByText(
        "This value includes characters we can't print on the PDF (😀)."
      )
    ).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    // Valid value fits and saves cleanly
    await user.clear(input);
    await user.type(input, "Procurement lead{Enter}");
    expect(save).toHaveBeenCalledExactlyOnceWith(access, "job_title", "Procurement lead", 1);
  });

  it("handles Julia's first-run signer variant (scr-first-sign-*) where Oliver finishes last", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-first-oliver" }}
        />
      </DataProvider>
    );

    expect(
      await screen.findByText("Website redesign contract — Fernhill Studio")
    ).toBeInTheDocument();
    expect(screen.getByText("From Julia Wrona")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Julia Wrona: no logo yet" })
    ).toBeInTheDocument();

    const continueBtn = screen.getByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueBtn).toBeEnabled());
    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);

    expect(await screen.findByText("0 of 1 done")).toBeInTheDocument();
    expect(
      screen.getByText("Julia Wrona · Signed 1 Dec 2026, 17:23 CET")
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        "1 required field left."
      )
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Next · 1 of 1" })
    );
    const adoptDialog = await screen.findByRole("dialog", {
      name: "Adopt your signature",
    });
    await confirmTyped(user, adoptDialog);

    expect(await screen.findByText("1 of 1 done")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Finish" }));

    expect(
      await screen.findByRole("heading", { name: "Done. Everyone has signed." })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download the signed PDF/i })
    ).toBeInTheDocument();
  });

  it("prepares the public demo copy with only static asset reads and resets when remounted", async () => {
    const user = userEvent.setup();
    const fetchStatic = globalThis.fetch;
    const readAsset = vi.fn((url: string) => fetchStatic(decodeURIComponent(url)));
    vi.stubGlobal("fetch", readAsset);
    const makeUrl = vi.fn(() => "blob:demo-copy");
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = makeUrl;
      static revokeObjectURL = revokeUrl;
    });
    const seed = await createSigningDemoStore().signing.getSession(demoSigningAccess);
    if (seed.state !== "active") throw new Error("Missing demo signing session.");
    const demo = render(<SigningDemo initialSession={seed.session} />);

    const consent = await screen.findByRole("checkbox", { name: "I agree" });
    const sheet = screen.getByRole("region", { name: t("sign.consent.heading") });
    for (const key of ["sign.consent.body", "sign.consent.detailsSummary", "sign.consent.bullet1",
      "sign.consent.bullet2", "sign.consent.bullet3", "sign.consent.beforeContinue", "demo.consentNotice"] as const) {
      expect(within(sheet).getByText(t(key), { exact: true })).toBeInTheDocument();
    }
    expect(consent).toHaveAccessibleDescription(`${t("demo.consentNotice")} ${t("sign.consent.beforeContinue")}`);
    await waitFor(() => expect(consent).toBeEnabled());
    await user.click(consent);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("button", { name: "Next · 1 of 3" }));
    await user.type(await screen.findByRole("textbox", { name: /full name/i }), "Mila Avery{Enter}");
    await user.type(await screen.findByRole("textbox", { name: /company/i }), "Cedar Grove Studio{Enter}");
    await confirmTyped(user, await screen.findByRole("dialog", { name: "Adopt your signature" }));
    await user.click(screen.getByRole("button", { name: "Finish" }));

    expect(await screen.findByRole("heading", { name: "Demo complete" }, { timeout: 8_000 })).toHaveFocus();
    expect(screen.getByText(t("demo.done.sealNote"))).toBeVisible();
    const copy = await screen.findByRole("link", { name: t("demo.done.signed") }, { timeout: 8_000 });
    expect(copy).toHaveAttribute("href", "blob:demo-copy");
    expect(screen.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "/sign-up");
    expect(readAsset.mock.calls[0]).toEqual(["/samples/website-redesign-fernhill-demo.pdf"]);
    expect(readAsset.mock.calls.slice(1).every(([url]) => typeof url === "string" && url.startsWith("/fonts/v1/"))).toBe(true);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    demo.unmount();
    expect(revokeUrl).toHaveBeenCalledWith("blob:demo-copy");
    render(<SigningDemo initialSession={seed.session} />);
    expect(await screen.findByRole("checkbox", { name: "I agree" })).not.toBeChecked();
  });

  it("opens the saved Type style for an org member and persists filled fields across tab reloads", async () => {
    const user = userEvent.setup();
    const firstStore = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });

    const sofiaAccess = { kind: "token" as const, token: "tok-nordhavn-sofia" };
    await firstStore.signing.recordConsent(sofiaAccess);
    await firstStore.signing.saveFieldValue(
      sofiaAccess,
      "fld-nh-sl-title",
      "Procurement lead"
    );

    const reloadedStore = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: true,
    });

    const { unmount } = render(
      <DataProvider store={reloadedStore}>
        <SigningExperience access={sofiaAccess} />
      </DataProvider>
    );

    expect(
      await screen.findByText("We kept what you filled in")
    ).toBeInTheDocument();
    expect(screen.getByText("2 of 4 done")).toBeInTheDocument();
    unmount();

    // Member with saved style signs via member identity (NO raw token!)
    const memberStore = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    render(
      <DataProvider store={memberStore}>
        <SigningExperience
          access={{ kind: "member", agreementId: "agr-nda-fernhill" }}
        />
      </DataProvider>
    );

    const continueBtn = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueBtn).toBeEnabled());
    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);

    await user.click(
      await screen.findByRole("button", { name: "Next · 1 of 1" })
    );
    const adoptDialog = await screen.findByRole("dialog", { name: "Adopt your signature" });
    expect(within(adoptDialog).getByRole("tab", { name: "Type" })).toHaveAttribute("aria-selected", "true");
    await confirmTyped(user, adoptDialog);
    expect(
      await screen.findByText("Signed in your saved style (Script).")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finish" })).toBeEnabled();
  });

  it("shows the dashed Sample ribbon on a self-sample agreement opened via member identity", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    const { agreement } = await store.agreements.createSelfSampleAgreement();

    render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "member", agreementId: agreement.id }}
        />
      </DataProvider>
    );

    expect(
      await screen.findByText(
        "Practice only: this isn't a real agreement, and nobody else gets it."
      )
    ).toBeInTheDocument();
  });

  it("opens a newly sent agreement's own document, people, and fields via its preview token and names only its own people on Done", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    const sampleDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Custom Advisory Contract — Northwind",
      documentId: sampleDoc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      signers: [
        {
          id: "sig-custom-elena",
          name: "Elena Novak",
          email: "elena@northwind.example",
          initials: "EN",
          colorSlot: 1,
          isOrgMember: false,
        },
      ],
      copyRecipients: [],
      fields: [
        {
          id: "fld-custom-sig",
          type: "signature",
          signerId: "sig-custom-elena",
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        },
      ],
    });
    const sent = await store.agreements.sendAgreement(draft.id);
    const previewToken = await store.agreements.getSamplePreviewToken?.(
      sent.id,
      "sig-custom-elena"
    );
    expect(previewToken).toBeTruthy();

    render(
      <DataProvider store={store}>
        <SigningExperience access={{ kind: "token", token: previewToken! }} />
      </DataProvider>
    );

    expect(
      await screen.findByText("Custom Advisory Contract — Northwind")
    ).toBeInTheDocument();
    const continueBtn = screen.getByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueBtn).toBeEnabled());
    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);
    await user.click(
      await screen.findByRole("button", { name: "Next · 1 of 1" })
    );
    const adoptDialog = await screen.findByRole("dialog", {
      name: "Adopt your signature",
    });
    await user.click(within(adoptDialog).getByRole("tab", { name: "Type" }));
    expect(await within(adoptDialog).findByRole("img", { name: /Signature preview for Elena Novak/ })).toBeVisible();
    await confirmTyped(user, adoptDialog);
    await user.click(screen.getByRole("button", { name: "Finish" }));

    expect(
      await screen.findByRole("heading", { name: "Done. Everyone has signed." })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Piotr Nowicki/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Sofia Lindqvist/i)).not.toBeInTheDocument();
  });

  it("allows the finishing signer to download on Done in-session, then locks the completed link with a plain notice on reopen (round 2 finding 5)", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    const { unmount } = render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-first-oliver" }}
        />
      </DataProvider>
    );

    const continueBtn = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueBtn).toBeEnabled());
    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);

    await user.click(
      await screen.findByRole("button", { name: "Next · 1 of 1" })
    );
    const adoptDialog = await screen.findByRole("dialog", {
      name: "Adopt your signature",
    });
    await confirmTyped(user, adoptDialog);
    await user.click(screen.getByRole("button", { name: "Finish" }));

    // In the same browser session, the finishing signer still gets the Done screen + download button.
    expect(
      await screen.findByRole("heading", { name: "Done. Everyone has signed." })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download the signed PDF/i })
    ).toBeEnabled();
    unmount();

    // Reopening the completed signing link returns a plain notice with NO document and NO download.
    render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-first-oliver" }}
        />
      </DataProvider>
    );

    expect(
      await screen.findByRole("heading", { name: "This agreement is complete." })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Check your email for the completed files.")
    ).toBeInTheDocument();
    expect(document.querySelectorAll("[data-pdf-status]")).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: /Download/i })
    ).not.toBeInTheDocument();
  });

  it("checks only the first page before consent and waits for field pages before opening them", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    // Mock IntersectionObserver so off-screen pages stay deferred until intersected or forced.
    class DeferredIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.IntersectionObserver =
      DeferredIntersectionObserver as unknown as typeof IntersectionObserver;

    // Gate page 3's render behind a promise we resolve manually.
    let resolvePage3Render:
      | ((value: {
          pageNumber: number;
          widthPt: number;
          heightPt: number;
          widthPx: number;
          heightPx: number;
          scale: number;
        }) => void)
      | null = null;
    const renderedPages: number[] = [];

    startRenderPdfPageToCanvasMock.mockImplementation(
      (_doc: unknown, pageNumber: number, _canvas: unknown, scale = 1) => {
        renderedPages.push(pageNumber);
        if (pageNumber === 3) {
          return {
            promise: new Promise((resolve) => {
              resolvePage3Render = resolve;
            }),
            cancel: vi.fn(),
          };
        }
        return {
          promise: Promise.resolve({
            pageNumber,
            widthPt: 595.28,
            heightPt: 841.89,
            widthPx: 595.28 * scale,
            heightPx: 841.89 * scale,
            scale,
          }),
          cancel: vi.fn(),
        };
      }
    );

    render(
      <DataProvider store={store}>
        <SigningExperience
          access={{ kind: "token", token: "tok-nordhavn-sofia" }}
        />
      </DataProvider>
    );

    const continueBtn = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(renderedPages).toContain(1));
    expect(renderedPages).toEqual([1]);
    expect(continueBtn).toBeEnabled();
    renderedPages.length = 0;
    expect(loadPdfDocumentMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);

    // Fill and sign has its own canvases and must check them again.
    const page1Canvas = await screen.findByRole("img", { name: "PDF page 1" });
    await waitFor(() =>
      expect(page1Canvas).toHaveAttribute("data-pdf-status", "ready")
    );

    const page3Canvas = screen.getByRole("img", { name: "PDF page 3" });
    await waitFor(() => expect(renderedPages).toContain(3));
    expect(page3Canvas).toHaveAttribute("data-pdf-status", "loading");
    expect(renderedPages).not.toContain(2);

    // Fields on page 3 are disabled until page 3 has rendered.
    const sigFieldBtn = screen.getByRole("button", { name: /Signature/i });
    expect(screen.queryByRole("button", { name: "Edit on page: Job title" })).toBeNull();
    expect(sigFieldBtn).toBeDisabled();

    // Next waits for the pending background check before opening the dialog.
    await user.click(
      screen.getByRole("button", { name: "Next · 2 of 4" })
    );
    await waitFor(() => expect(renderedPages).toContain(3));
    expect(page3Canvas).not.toHaveAttribute("data-pdf-lazy-deferred");
    expect(
      screen.queryByRole("dialog", { name: "Adopt your signature" })
    ).not.toBeInTheDocument();
    expect(sigFieldBtn).toBeDisabled();

    // Once page 3 finishes rendering, its fields become enabled AND the pending Adopt dialog opens.
    await act(async () => {
      resolvePage3Render?.({
        pageNumber: 3,
        widthPt: 595.28,
        heightPt: 841.89,
        widthPx: 595.28,
        heightPx: 841.89,
        scale: 1,
      });
    });

    await waitFor(() =>
      expect(page3Canvas).toHaveAttribute("data-pdf-status", "ready")
    );
    expect(
      await screen.findByRole("dialog", { name: "Adopt your signature" })
    ).toBeInTheDocument();
    expect(sigFieldBtn).toBeEnabled();
    expect(screen.getByRole("button", { name: "Edit on page: Job title" })).toBeEnabled();

    // Strictly ONE PDFDocumentProxy was opened across the entire 3-page session.
    expect(loadPdfDocumentMock).toHaveBeenCalledTimes(1);
  });

  it("blocks Finish on reopen until the off-screen initials page has been checked", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    // Keep off-screen pages deferred forever (never intersecting).
    class DeferredIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.IntersectionObserver =
      DeferredIntersectionObserver as unknown as typeof IntersectionObserver;

    // 3-page agreement: Signature on page 1, required Initials on page 3.
    const doc = await store.agreements.createSampleDocument!("nordhavn");
    const draft = await store.agreements.createDraft({
      title: "Multi-Page Adopt Finish Test",
      documentId: doc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      signers: [
        {
          id: "sig-lazy-fin",
          name: "Elena Novak",
          email: "elena@northwind.example",
          initials: "EN",
          colorSlot: 1,
          isOrgMember: false,
        },
      ],
      fields: [
        {
          id: "fld-lazy-p1-sig",
          type: "signature",
          signerId: "sig-lazy-fin",
          required: true,
          rect: { page: 1, x: 56, y: 185, width: 200, height: 46 },
        },
        {
          id: "fld-lazy-p3-init",
          type: "initials",
          signerId: "sig-lazy-fin",
          required: true,
          rect: { page: 3, x: 56, y: 120, width: 76, height: 34 },
        },
      ],
    });
    const sent = await store.agreements.sendAgreement(draft.id);
    const token = await store.agreements.getSamplePreviewToken!(
      sent.id,
      "sig-lazy-fin"
    );
    expect(token).toBeTruthy();

    // Signer consents and adopts on page 1, filling BOTH page 1 signature and page 3 initials.
    const { unmount } = render(
      <DataProvider store={store}>
        <SigningExperience access={{ kind: "token", token: token! }} />
      </DataProvider>
    );

    const continueBtn = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueBtn).toBeEnabled());
    await user.click(screen.getByRole("checkbox", { name: "I agree" }));
    await user.click(continueBtn);

    const page1Canvas = await screen.findByRole("img", { name: "PDF page 1" });
    await waitFor(() =>
      expect(page1Canvas).toHaveAttribute("data-pdf-status", "ready")
    );
    await user.click(
      screen.getByRole("button", { name: "Next · 1 of 2" })
    );
    const adoptDialog = await screen.findByRole("dialog", {
      name: "Adopt your signature",
    });
    await confirmTyped(user, adoptDialog);
    expect(await screen.findByText("2 of 2 done")).toBeInTheDocument();
    unmount();

    const paint = startRenderPdfPageToCanvasMock.getMockImplementation()!;
    const check = Promise.withResolvers<void>();
    startRenderPdfPageToCanvasMock.mockImplementation((...args) => {
      const job = paint(...args);
      return args[1] === 3 ? { ...job, promise: check.promise.then(() => job.promise) } : job;
    });
    render(
      <DataProvider store={store}>
        <SigningExperience access={{ kind: "token", token: token! }} />
      </DataProvider>
    );

    expect(await screen.findByText("2 of 2 done")).toBeInTheDocument();
    const reopenedPage3 = screen.getByRole("img", { name: "PDF page 3" });
    await waitFor(() => expect(screen.getByRole("img", { name: "PDF page 1" })).toHaveAttribute("data-pdf-status", "ready"));
    await act(async () => {});
    expect(reopenedPage3).toHaveAttribute("data-pdf-status", "loading");
    expect(screen.getByRole("button", { name: "Finish" })).toBeDisabled();
    await act(async () => check.resolve());
    expect(reopenedPage3).toHaveAttribute("data-pdf-status", "ready");

    const finishBtn = screen.getByRole("button", { name: "Finish" });
    await waitFor(() => expect(finishBtn).toBeEnabled());
    await user.click(finishBtn);

    expect(
      await screen.findByRole("heading", { name: "Done. Everyone has signed." })
    ).toBeInTheDocument();
  });

  it("refuses the Type method when the signer name has unprintable PDF characters (round 3 finding 3)", async () => {
    const onConfirm = vi.fn();
    render(
      <AdoptSignatureDialog
        open
        onClose={vi.fn()}
        signerName="山田 太郎"
        signerInitials="山太"
        senderName="Agnieszka Marciniak"
        senderFirstName="Agnieszka"
        senderEmail="agnieszka@brightline.example"
        onConfirm={onConfirm}
      />
    );

    await userEvent.click(screen.getByRole("tab", { name: "Type" }));
    expect(screen.getByText(/Inwitness can't print some characters in this name yet/i)).toBeVisible();
    const confirmBtn = screen.getByRole("button", { name: "Adopt and sign" });
    expect(confirmBtn).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("Stage A3 four P1 emails and development preview workbench", () => {
  it("shows the production From identity in every email preview", () => {
    const { signRequestBrightline, signRequestFirstRun, ...updates } = buildSampleP1Emails();
    expect(signRequestBrightline.fromDisplay).toBe("Agnieszka Marciniak via Inwitness");
    expect(signRequestFirstRun.fromDisplay).toBe("Julia Wrona via Inwitness");
    for (const email of Object.values(updates)) {
      expect(email).toMatchObject({
        fromDisplay: "Inwitness", fromAddress: "notifications@inwitness.app", fromInitials: "I",
      });
      expect(email.text).toContain("From: Inwitness <notifications@inwitness.app>");
    }
  });

  it("preserves the member's Reply-To in the invitation preview", () => {
    const invitation = buildSampleP1Emails().signRequestFirstRun;
    expect(invitation.replyTo).toBe("julia@wronadesign.example");
    expect(invitation.text).toContain("Reply-To: julia@wronadesign.example");
  });

  it("renders the invitation footer links in HTML and plain text", () => {
    const invitation = buildSampleP1Emails("https://app.inwitness.test").signRequestBrightline;
    const links = [...invitation.html.matchAll(/href="([^"]+)"[^>]*>(How signing works|Privacy|Report this email)<\/a>/gu)]
      .map(([, href, label]) => `${label}: ${href}`);
    expect(links).toMatchInlineSnapshot(`
      [
        "How signing works: https://app.inwitness.test/how-signing-works",
        "Privacy: https://app.inwitness.test/privacy",
        "Report this email: mailto:abuse@app.inwitness.test",
      ]
    `);
    expect(invitation.text.split("\n").filter((line) => /^(How signing works|Privacy): /u.test(line))).toMatchInlineSnapshot(`
      [
        "How signing works: https://app.inwitness.test/how-signing-works",
        "Privacy: https://app.inwitness.test/privacy",
      ]
    `);
  });

  it("emits absolute URLs in every email link, links Julia's completed email to her agreement, and attaches real stamped PDFs (finding 9 & round 2 finding 8)", async () => {
    expect(() => toAbsoluteAppUrl("/relative", "/sign/x")).toThrow(
      /Invalid absolute appBaseUrl/i
    );

    const defaultBundle = buildSampleP1Emails();
    expect(defaultBundle.signRequestBrightline.primaryCta?.href).toBe(
      `${DEFAULT_APP_BASE_URL}/sign/tok-nordhavn-sofia`
    );

    const testOrigin = "https://app.inwitness.test";
    const bundle = buildSampleP1Emails(testOrigin);
    const allEmails = Object.values(bundle);
    expect(allEmails).toHaveLength(9);

    for (const email of allEmails) {
      expect(email.subject.length).toBeGreaterThan(5);
      expect(email.html).toContain("<!doctype html>");
      expect(email.text).toContain("Subject:");
      expect(email.html).toContain(`href="${testOrigin}/privacy"`);
      expect(email.text).toContain(`Privacy: ${testOrigin}/privacy`);
      if (email.attachments.length) {
        expect(email.html).toMatch(/Certificate_AGR/i);
        expect(email.text).toMatch(/Certificate_AGR/i);
      }

      // Zero relative links anywhere in HTML, plain text, CTAs, attachments, or footer.
      if (email.howSigningWorksHref) {
        expect(email.howSigningWorksHref).toMatch(
          /^https:\/\/app\.inwitness\.test\//
        );
      }
      if (email.primaryCta) {
        expect(email.primaryCta.href).toMatch(
          /^https:\/\/app\.inwitness\.test\//
        );
      }
      if (email.secondaryCta) {
        expect(email.secondaryCta.href).toMatch(
          /^https:\/\/app\.inwitness\.test\//
        );
      }
      for (const att of email.attachments) {
        expect(att.href).toMatch(/^https:\/\/app\.inwitness\.test\//);
      }
      const htmlHrefs: string[] = [];
      const hrefPattern = /href="([^"]+)"/g;
      let match = hrefPattern.exec(email.html);
      while (match) {
        htmlHrefs.push(match[1]);
        match = hrefPattern.exec(email.html);
      }
      expect(htmlHrefs.length).toBeGreaterThan(0);
      for (const href of htmlHrefs) {
        expect(href).toMatch(/^(?:https:\/\/app\.inwitness\.test\/|mailto:)/);
      }
      expect(email.html).not.toMatch(/href="\//);
      expect(email.text).not.toMatch(/(?:^|\s)\/(?:sign|agreements|samples|help)\//);
      if (email.primaryCta || email.secondaryCta || email.howSigningWorksHref) {
        expect(email.text).toContain(`${testOrigin}/`);
      }
    }

    expect(bundle.signRequestBrightline.primaryCta?.href).toBe(
      `${testOrigin}/sign/tok-nordhavn-sofia`
    );
    expect(bundle.signRequestBrightline.howSigningWorksHref).toBe(
      `${testOrigin}/how-signing-works`
    );
    expect(bundle.signRequestFirstRun.primaryCta?.href).toBe(
      `${testOrigin}/sign/tok-first-oliver`
    );
    expect(bundle.signRequestFirstRun.howSigningWorksHref).toBe(
      `${testOrigin}/how-signing-works`
    );

    // Julia's completed email links to a COMPLETED agreement matching its attachment (round 3 finding 5).
    expect(bundle.completedSenderFirstRun.primaryCta?.href).toBe(
      `${testOrigin}/agreements/agr-first-fernhill-completed`
    );
    expect(bundle.completedSenderFirstRunLargeFile.primaryCta?.href).toBe(
      `${testOrigin}/agreements/agr-first-fernhill-completed`
    );

    // That completed fixture opens cleanly in Julia's workspace as completed with both signatures,
    // while Oliver's live waiting scenario (agr-first-fernhill) and Julia's empty list stay untouched.
    const juliaStore = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    expect(
      (await juliaStore.agreements.listAgreements({ view: "all" })).length
    ).toBe(0);
    const juliaCompletedAgreement = await juliaStore.agreements.getAgreement(
      "agr-first-fernhill-completed"
    );
    expect(juliaCompletedAgreement?.title).toBe(
      "Website redesign contract — Fernhill Studio"
    );
    expect(juliaCompletedAgreement?.status).toBe("completed");
    expect(juliaCompletedAgreement?.completedAt).toBe("2026-12-04T17:05:00Z");
    expect(
      juliaCompletedAgreement?.signers.every((s) => s.status === "signed")
    ).toBe(true);
    expect(
      juliaCompletedAgreement?.fields.filter((f) => f.type === "signature").map((f) => f.value)
    ).toEqual(["Oliver Grant", "Julia Wrona"]);

    const oliverLive =
      await juliaStore.agreements.getAgreement("agr-first-fernhill");
    expect(oliverLive?.status).toBe("waiting");

    // Both completion templates share attachment-or-large-file-link delivery
    expect(bundle.completedSenderBrightline.attachments).toHaveLength(2);
    expect(bundle.completedSenderBrightlineLargeFile.attachments).toHaveLength(
      0
    );
    expect(
      bundle.completedSenderBrightlineLargeFile.downloadLinks?.[0].label
    ).toBe("Download the signed PDF");
    expect(
      bundle.completedSenderBrightlineLargeFile.downloadLinks?.[0].href
    ).toBe(`${testOrigin}/samples/completed/office-lease-addendum-signed.pdf`);
    expect(bundle.completedSenderBrightlineLargeFile.expiryLine).toContain(
      "26 Feb 2027"
    );
    expect(
      bundle.completedSenderBrightlineLargeFile.primaryCta?.label
    ).toBe("Open the agreement");

    expect(bundle.completionCopyLargeFile.attachments).toHaveLength(0);
    expect(bundle.completionCopyLargeFile.downloadLinks?.map(({ label }) => label)).toEqual([
      "Download the signed PDF", "Download the certificate",
    ]);
    expect(bundle.completionCopyLargeFile.expiryLine).toContain("4 Mar 2027");

    // Verify every completed email attachment/link opens a genuinely STAMPED PDF
    const stampedChecks = [
      {
        href: bundle.completedSenderBrightline.attachments[0].href,
        expectedNames: ["Agnieszka Marciniak", "Marek Kowalski"],
      },
      {
        href: bundle.completedSenderFirstRun.attachments[0].href,
        expectedNames: ["Julia Wrona", "Oliver Grant"],
      },
      {
        href: bundle.completionCopyAttached.attachments[0].href,
        expectedNames: ["Sofia Lindqvist", "Tomasz Kowalczyk"],
      },
    ];

    for (const check of stampedChecks) {
      const pathname = new URL(check.href).pathname;
      expect(pathname).toMatch(/^\/samples\/completed\/.+-signed\.pdf$/);
      const diskPath = path.join(ROOT_DIR, "public", pathname.slice(1));
      expect(fs.existsSync(diskPath), `missing stamped PDF ${diskPath}`).toBe(
        true
      );
      const doc = await pdfjs.getDocument({
        data: new Uint8Array(fs.readFileSync(diskPath)),
        enableXfa: false,
        useWasm: false,
        disableWorkerRendering: true,
      }).promise;
      try {
        const lastPage = await doc.getPage(doc.numPages);
        const tc = await lastPage.getTextContent();
        const text = tc.items.map((i) => ("str" in i ? i.str : "")).join("");
        expect(text).toContain("Signed with Inwitness");
        for (const name of check.expectedNames) {
          expect(text).toContain(name);
        }
      } finally {
        await doc.loadingTask.destroy();
      }
    }
  });

  it("switches between all four P1 email tabs, sender & copy Download link modes, and HTML/text views in EmailPreviewWorkbench", async () => {
    const user = userEvent.setup();
    render(<EmailPreviewWorkbench />);

    expect(
      screen.getByRole("heading", {
        name: "To sign: Services agreement — Nordhavn Logistics",
      })
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Julia (first-run)" }));
    expect(
      screen.getByRole("heading", {
        name: "To sign: Website redesign contract — Fernhill Studio",
      })
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Someone signed" }));
    expect(
      screen.getByRole("heading", {
        name: "Sofia Lindqvist signed “Services agreement — Nordhavn Logistics”",
      })
    ).toBeInTheDocument();

    // Tab 3: Completed to sender supports BOTH PDF attached and Download link
    await user.click(screen.getByRole("button", { name: "Completed" }));
    expect(
      screen.getByRole("heading", {
        name: "Completed: Website redesign contract — Fernhill Studio",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Fernhill_Website_Redesign_Contract_signed.pdf")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open the agreement" })
    ).toHaveAttribute(
      "href",
      "/agreements/agr-first-fernhill-completed?workspace=first-run"
    );

    await user.click(screen.getByRole("button", { name: "Download links" }));
    expect(
      screen.getByText("Link works until 4 Mar 2027.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Download the signed PDF" })
    ).toHaveAttribute(
      "href",
      "/samples/completed/website-redesign-fernhill-signed.pdf"
    );

    expect(screen.getByRole("link", { name: "Download the certificate" }))
      .toHaveAttribute("href", "/dev/emails/certificate?reference=AGR-JW2K-684A");

    // Tab 4: Completion copy
    await user.click(screen.getByRole("button", { name: "Copy email" }));
    expect(
      screen.getByText("Link works until 4 Mar 2027.")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Files attached" }));
    expect(
      screen.getByText("Services_agreement_Nordhavn_signed.pdf")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "HTML" }));
    await waitFor(() => {
      expect(screen.getByText(/<!doctype html>/i)).toBeInTheDocument();
    });
  });

  it("removes any production override on /dev/emails (finding 13)", () => {
    const devRoutePath = path.join(
      ROOT_DIR,
      "src",
      "app",
      "dev",
      "emails",
      "page.tsx"
    );
    const source = fs.readFileSync(devRoutePath, "utf8");
    expect(source).not.toContain("INWITNESS_ENABLE_DEV_ROUTES");
    expect(source).toMatch(/NODE_ENV\s*!==\s*["']development["']/);
    expect(source).toContain("notFound()");
  });
});
