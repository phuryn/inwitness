import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PDFDocument } from "pdf-lib";
import { parse } from "postcss";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateSenderValuesAction, replacementPagesAction, sendAgreementAction, startMarkdownTemplateDraftAction, startTemplateDraftAction } from "@/app/actions/agreements";
import { CorrectSignerDialog } from "@/components/agreements/CorrectSignerDialog";
import { AgreementDetailView } from "@/components/agreements/AgreementDetailView";
import { TemplateFieldEditor } from "@/components/templates/TemplateFieldEditor";
import { UseTemplateForm } from "@/components/templates/UseTemplateForm";
import { DocumentsAndPeopleStep } from "@/components/wizard/DocumentsAndPeopleStep";
import { FieldEditorStep } from "@/components/wizard/FieldEditorStep";
import { ReviewAndSendStep } from "@/components/wizard/ReviewAndSendStep";
import { ActionError } from "@/lib/actions/client";
import { DataProvider } from "@/lib/data";
import { createAgreementsRepository } from "@/lib/data/real/agreements-client";
import { createSampleDataStore } from "@/lib/data/sample/store";
import type { AgreementField } from "@/lib/data/types";
import { DRAWN_FIELD_VALUE, drawingPath, type DrawingStrokes } from "@/lib/domain/drawn-signature";

const pushMock = vi.fn();
const replaceMock = vi.fn();
let currentSearchParams = new URLSearchParams();

vi.mock("@/app/actions/agreements", async (original) => ({
  ...await original<typeof import("@/app/actions/agreements")>(),
  updateSenderValuesAction: vi.fn(), replacementPagesAction: vi.fn(), sendAgreementAction: vi.fn(),
  startMarkdownTemplateDraftAction: vi.fn(), startTemplateDraftAction: vi.fn(),
}));

vi.mock("@/components/shell/ClerkShellControls", () => ({
  ClerkDesktopOrgControls: () => null,
  ClerkDrawerOrgControls: () => null,
  ClerkTopbarUserControl: () => null,
}));

const kit = parse(readFileSync("design/kit.css", "utf8"));

function kitRule(selector: string) {
  const declarations = new Map<string, string>();
  kit.walkRules(selector, (rule) => {
    rule.walkDecls((declaration) => { declarations.set(declaration.prop, declaration.value); });
  });
  return declarations;
}

const { loadPdfDocumentMock, startRenderPdfPageToCanvasMock } = vi.hoisted(
  () => ({
    loadPdfDocumentMock: vi.fn(),
    startRenderPdfPageToCanvasMock: vi.fn(),
  })
);

vi.mock("next/navigation", () => ({
  usePathname: () => "/agreements/new",
  useRouter: () => ({
    push: pushMock,
    replace: replaceMock,
  }),
  useSearchParams: () => currentSearchParams,
}));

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

describe("Stage A2 sender flow", () => {
  beforeEach(() => {
    pushMock.mockReset();
    replaceMock.mockReset();
    currentSearchParams = new URLSearchParams();
    loadPdfDocumentMock.mockReset();
    loadPdfDocumentMock.mockImplementation(async (bytes: Uint8Array) => {
      const loaded = await PDFDocument.load(bytes);
      return createFakePdfDoc(loaded.getPageCount());
    });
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

  it("shows a template role's default email below its name before it is changed", () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const person = { name: "Oliver Client", email: "oliver@example.test" };
    render(<DataProvider store={store}>
      <UseTemplateForm workspace="brightline" folders={[]} template={{
        id: "nda", name: "Mutual NDA", revision: 0, folderId: null, fileName: "nda.pdf",
        definition: {
          roles: [{ id: "constructor", label: "Client", kind: "signer", defaultPerson: person }],
          fields: [], values: [], signInOrder: false,
        },
      }} />
    </DataProvider>);
    const role = within(screen.getByRole("group", { name: "Client" }));
    expect(role.getByText(person.name).nextElementSibling).toHaveTextContent(person.email);
  });

  it("submits a Markdown role and variable named constructor and keeps the optional default as shown", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const start = vi.mocked(startMarkdownTemplateDraftAction).mockResolvedValue({ ok: true, data: { issues: [
      { variableId: "constructor", message: "Value for {{constructor}} is required. Supply nonblank text." },
    ] } });
    render(<DataProvider store={store}>
      <UseTemplateForm workspace="brightline" folders={[]} template={{
        id: "contract", name: "Construction contract", revision: 1, folderId: null,
        markdown: {
          roles: [{ id: "constructor", label: "Constructor", kind: "signer" }],
          variables: [
            { id: "constructor", label: "Company", multiline: false, required: true, default: "Fernhill Studio" },
            { id: "scope", label: "Scope", multiline: true, required: false, default: "Design\nDelivery" },
            { id: "notes", label: "Notes", multiline: false, required: false },
          ],
        },
      }} />
    </DataProvider>);
    const role = within(screen.getByRole("group", { name: "Constructor" }));
    const name = role.getByRole("textbox", { name: "Name" });
    const company = screen.getByRole("textbox", { name: "Company" });
    const scope = screen.getByRole("textbox", { name: "Scope" });
    expect(name).toHaveValue("");
    expect(company).toHaveValue("Fernhill Studio");
    expect(scope).toHaveValue("Design\nDelivery");
    fireEvent.change(name, { target: { value: "Jamie Lee" } });
    fireEvent.change(role.getByRole("textbox", { name: "Email" }), { target: { value: "jamie@example.test" } });
    fireEvent.change(company, { target: { value: "" } });
    // Submit deliberately bypasses browser constraints to exercise the action's field refusal.
    fireEvent.submit(company.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Value for {{constructor}} is required");
    expect(company).toHaveAttribute("aria-invalid", "true");
    expect(start).toHaveBeenCalledExactlyOnceWith("brightline", "contract", {
      revision: 1, folderId: undefined, people: { constructor: { name: "Jamie Lee", email: "jamie@example.test" } },
      values: { constructor: "", scope: "Design\nDelivery", notes: "" },
    });
  });

  it("checks and submits a PDF template value named constructor", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const start = vi.mocked(startTemplateDraftAction).mockResolvedValue({ ok: false, error: "Expected fixture refusal" });
    render(<DataProvider store={store}>
      <UseTemplateForm workspace="brightline" folders={[]} template={{
        id: "contract", name: "Construction contract", revision: 1, folderId: null, fileName: "contract.pdf",
        definition: {
          roles: [{ id: "constructor", label: "Constructor", kind: "signer",
            defaultPerson: { name: "Jamie Lee", email: "jamie@example.test" } }],
          fields: [], signInOrder: false,
          values: [{ id: "constructor", label: "Company", rect: { page: 1, x: 50, y: 80, width: 120, height: 24 } }],
        },
      }} />
    </DataProvider>);
    const company = screen.getByRole("textbox", { name: "Company" });
    expect(company).toHaveValue("");
    fireEvent.submit(company.closest("form")!);
    expect(screen.getByRole("alert")).toHaveTextContent("Company");
    expect(start).not.toHaveBeenCalled();
    fireEvent.change(company, { target: { value: "Fernhill Studio" } });
    fireEvent.submit(company.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Expected fixture refusal");
    expect(start).toHaveBeenCalledExactlyOnceWith("brightline", "contract", expect.objectContaining({
      values: { constructor: "Fernhill Studio" },
    }));
  });

  it.each([false, true])("shows the template steps through Review with replacement=%s", async (replaceFile) => {
    const sample = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await sample.agreements.createSampleDocument!("fernhill");
    const draft = { ...(await sample.agreements.createDraft({ title: "Test draft", documentId: document.id })),
      sourceTemplateId: "template" };
    const signature: AgreementField = { id: "sign", signerId: draft.signers[0].id, type: "signature", required: true,
      rect: { page: 2, x: 25, y: 25, width: 140, height: 30 } };
    let activeDraft = { ...draft, fields: replaceFile ? [] : [signature] };
    const store = { ...sample, agreements: { ...sample.agreements,
      uploadDocument: vi.fn().mockResolvedValue(document), getAgreement: async () => activeDraft,
    } };
    vi.mocked(startTemplateDraftAction).mockResolvedValue({ ok: true, data: activeDraft });
    vi.mocked(replacementPagesAction).mockResolvedValue({ ok: true, data: [{ width: 595, height: 842 }] });
    const view = render(<DataProvider store={store}>
      <UseTemplateForm workspace="brightline" folders={[]} template={{
        id: "template", revision: 1, name: "Template", fileName: "template.pdf", folderId: null,
        definition: { signInOrder: false, values: [], fields: [signature],
          roles: [{ id: signature.signerId, label: "Signer", kind: "signer",
            defaultPerson: { name: "Alex Reader", email: "reader@example.test" } }] },
      }} />
    </DataProvider>);
    const steps = () => screen.getByRole("navigation", { name: "Steps" });
    const current = () => steps().querySelector('[aria-current="step"]');
    expect(current()).toHaveTextContent("1People and values");
    expect(steps()).not.toHaveTextContent("Fields");
    expect(screen.getByRole("link", { name: "Inwitness" })).toHaveAttribute("target", "_blank");
    if (replaceFile) {
      fireEvent.change(screen.getByLabelText("Swap the file for this agreement only"), {
        target: { files: [new File(["pdf"], "replacement.pdf", { type: "application/pdf" })] },
      });
      await screen.findByRole("button", { name: "Continue to place fields" });
      expect(steps()).toHaveTextContent("2Fields");
      expect(steps()).toHaveTextContent("3Review and send");
    }
    await userEvent.click(screen.getByRole("button", { name: replaceFile ? "Continue to place fields" : "Continue to review" }));
    const templateSteps = replaceFile ? "template-fields" : "template";
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith(
      `/agreements/new/${replaceFile ? "fields" : "review"}?draft=${draft.id}&steps=${templateSteps}`,
    ));
    view.unmount();
    currentSearchParams = new URLSearchParams({ draft: draft.id, steps: templateSteps });
    if (replaceFile) {
      const fieldView = render(<DataProvider store={store}><FieldEditorStep /></DataProvider>);
      await waitFor(() => expect(steps()).toHaveTextContent("People and values"));
      expect(current()).toHaveTextContent("2Fields");
      fieldView.unmount();
      activeDraft = { ...activeDraft, fields: [{ ...signature, rect: { ...signature.rect, page: 1 } }] };
    }
    render(<DataProvider store={store}><ReviewAndSendStep /></DataProvider>);
    await screen.findByRole("region", { name: "Who gets what" });
    expect(steps().querySelector(".hb-step-done")).toHaveTextContent("People and values");
    expect(current()).toHaveTextContent(replaceFile ? "3Review and send" : "2Review and send");
    expect(steps().querySelectorAll(".hb-step")).toHaveLength(replaceFile ? 3 : 2);
  });

  it("keeps a template checkbox label ahead of its role chip at the minimum field width", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = await pdf.save();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => bytes }));
    try {
      render(<TemplateFieldEditor workspace="brightline" document={{ name: "Template.pdf", url: "/template.pdf" }}
        definition={{ signInOrder: false, values: [], roles: [{ id: "client", label: "Client", kind: "signer" }],
          fields: [{ id: "checkbox", type: "checkbox", label: "A", signerId: "client", required: true,
            rect: { page: 1, x: 50, y: 80, width: 26, height: 26 } }],
        }} disabled={false} onChange={vi.fn()} />);

      const chip = await screen.findByTitle("Client");
      expect(screen.getByText("Fields sit on top of the page and never replace the PDF’s text. Leave a blank space in the file for anything that varies by client, such as the company name.")).toBeVisible();
      expect(screen.getByText(/Select a field to check its label or signer role/)).toBeVisible();
      const field = chip.closest("button")!;
      expect(field).toHaveStyle({ width: "26px" });
      const label = within(field).getByText("A");
      expect(label.parentElement).toHaveClass("hb-placed-field-content");
      expect(label.parentElement).toBe(chip.parentElement);
      fireEvent.click(field);
      expect(field).toHaveAttribute("aria-pressed", "true");
      expect(kitRule(".hb-placed-field-content").get("overflow")).toBe("hidden");
      expect(kitRule(".hb-placed-field-content>.hb-fbox-label").get("flex-shrink")).toBe("0");
      expect(kitRule(".hb-placed-field-content>.hb-fbox-chip").get("min-inline-size")).toBe("0");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clips the selected send checkbox content and keeps its resize handle outside that clip", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Adjacent checkboxes", documentId: document.id });
    await store.agreements.updateDraft(draft.id, { fields: [50, 79].map((x, index) => ({
      id: `checkbox-${index}`, type: "checkbox", signerId: draft.signers[0].id, required: true,
      rect: { page: document.pageCount, x, y: 80, width: 26, height: 26 },
    })) });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);
    render(<DataProvider store={store}><FieldEditorStep /></DataProvider>);

    const [left, right] = await screen.findAllByRole("button", { name: `Checkbox — ${draft.signers[0].name}` });
    fireEvent.click(left);
    const content = within(left).getByText(draft.signers[0].initials).closest(".hb-fbox-chip")?.parentElement;
    const handle = left.querySelector(".hb-resize-handle");
    expect(content).toHaveClass("hb-placed-field-content");
    expect(content?.parentElement).toBe(left);
    expect(handle?.parentElement).toBe(left);
    expect(kitRule(".hb-placed-field-content").get("overflow")).toBe("hidden");
    expect(kitRule(".hb-placed-field:has(>.hb-resize-handle)").get("overflow")).toBe("visible");
    fireEvent.click(right);
    expect(left).not.toHaveClass("hb-placed-field-selected");
    expect(right).toHaveClass("hb-placed-field-selected");
  });

  it("shows every signer's and copy recipient's email in an ordinary draft's Review", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Test draft", documentId: document.id });
    const signer = {
      id: "external", name: "Outside Signer", email: "signer@example.test", initials: "OS", colorSlot: 2 as const, isOrgMember: false,
    };
    const copy = { id: "copy", name: "Copy Recipient", email: "copy@example.test", initials: "CR" };
    const unnamed = { id: "unnamed", email: "unnamed@example.test", initials: "U" };
    await store.agreements.updateDraft(draft.id, {
      signers: [...draft.signers, signer], copyRecipients: [copy, unnamed],
    });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);
    render(<DataProvider store={store}><ReviewAndSendStep /></DataProvider>);
    const people = within(await screen.findByRole("region", { name: "Who gets what" }));
    const rows = people.getAllByRole("listitem");
    for (const [index, person] of [...draft.signers, signer, copy].entries()) {
      expect(within(rows[index]).getByText(new RegExp(person.name)).nextElementSibling).toHaveTextContent(person.email);
    }
    expect(within(rows.at(-1)!).getByText(unnamed.email, { exact: true })).toBeVisible();
  });

  it("saves both arrow nudges dispatched before React renders again", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Test draft", documentId: document.id });
    await store.agreements.updateDraft(draft.id, {
      fields: [{
        id: "moving-signature", type: "signature", signerId: draft.signers[0].id, required: true,
        rect: { page: document.pageCount, x: 56, y: 80, width: 196, height: 40 },
      }],
    });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);
    const { unmount } = render(<DataProvider store={store}><FieldEditorStep /></DataProvider>);
    const field = await screen.findByRole("button", { name: `Signature — ${draft.signers[0].name}` });

    act(() => {
      fireEvent.keyDown(field, { key: "ArrowRight" });
      fireEvent.keyDown(field, { key: "ArrowRight" });
    });
    unmount();

    await waitFor(async () => {
      expect((await store.agreements.getAgreement(draft.id))?.fields[0].rect.x).toBe(64);
    });
  });

  it.each([false, true])("coalesces drags and saves the final position (unmount: %s)", async (unmountDuringSave) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Test draft", documentId: document.id });
    await store.agreements.updateDraft(draft.id, {
      fields: [{
        id: "moving-signature", type: "signature", signerId: draft.signers[0].id, required: true,
        rect: { page: document.pageCount, x: 50, y: 80, width: 196, height: 40 },
      }],
    });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);
    const firstSave = Promise.withResolvers<void>();
    let active = 0;
    let maxActive = 0;
    const save = store.agreements.updateDraft.bind(store.agreements);
    const update = vi.spyOn(store.agreements, "updateDraft").mockImplementation(async (...args) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (update.mock.calls.length === 1) await firstSave.promise;
        return await save(...args);
      } finally {
        active -= 1;
      }
    });
    const { container, unmount } = render(<DataProvider store={store}><FieldEditorStep /></DataProvider>);
    const field = await waitFor(() => {
      const element = container.querySelector("[data-field-id=moving-signature]");
      expect(element).not.toBeNull();
      return element!;
    });
    function drag(dx: number) {
      fireEvent.pointerDown(field, { clientX: 100, clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(field, { clientX: 100 + dx, clientY: 100, pointerId: 1 });
      fireEvent.pointerUp(field, { pointerId: 1 });
    }

    vi.useFakeTimers();
    try {
      drag(10);
      await act(() => vi.advanceTimersByTimeAsync(399));
      expect(update).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(update).toHaveBeenCalledTimes(1);
      drag(15);
      drag(25);
      if (unmountDuringSave) unmount();
      else await act(() => vi.advanceTimersByTimeAsync(400));
      expect(update).toHaveBeenCalledTimes(1);
      await act(async () => firstSave.resolve());
      expect(update).toHaveBeenCalledTimes(2);
      expect(maxActive).toBe(1);
      expect((await store.agreements.getAgreement(draft.id))?.fields[0].rect.x).toBeCloseTo(100);
      if (!unmountDuringSave) {
        expect(container.querySelector(".hb-foot-end")).toHaveAttribute("aria-busy", "false");
      }
    } finally {
      firstSave.resolve();
      vi.useRealTimers();
    }
  });

  it("opens Documents and people with You first, prevents duplicating a signer as a copy recipient, and advances to Fields", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    render(
      <DataProvider store={store}>
        <DocumentsAndPeopleStep />
      </DataProvider>
    );

    const main = screen.getByRole("main");
    expect(await within(main).findByText("(you)")).toBeInTheDocument();
    expect(within(main).getByText(/Julia Wrona/)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Website redesign — Fernhill/i })
    );

    await user.type(screen.getByLabelText("Signer name"), "Oliver Grant");
    await user.type(
      screen.getByLabelText("Signer email"),
      "o.grant@fernhill.example"
    );
    await user.click(screen.getByRole("button", { name: /Add signer/i }));
    expect(screen.getByText("Oliver Grant")).toBeInTheDocument();

    const copyInput = screen.getByLabelText("Email (required)");
    await user.type(copyInput, "not-an-email");
    await user.click(screen.getByRole("button", { name: /Add copy/i }));
    expect(copyInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Enter a valid email address.")).toBeInTheDocument();

    await user.clear(copyInput);
    await user.type(copyInput, "O.GRANT@fernhill.example");
    await user.click(screen.getByRole("button", { name: /Add copy/i }));
    expect(copyInput).not.toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByText(
        "Oliver Grant signs this agreement, so they get a copy anyway."
      )
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Email (required)"));
    await user.type(
      screen.getByLabelText("Email (required)"),
      "piotr@nowicki-ksiegowosc.example"
    );
    await user.type(screen.getByLabelText("Name (optional)"), "Piotr Nowicki");
    await user.click(screen.getByRole("button", { name: /Add copy/i }));
    expect(screen.getByText("Piotr Nowicki")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Next: place fields/i })
    );
    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith(
        expect.stringMatching(/^\/agreements\/new\/fields\?draft=/)
      );
    });
  });

  it("clears placed fields and notifies the sender when replacing the document on an existing draft (finding 10)", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const initialDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Website redesign contract",
      documentId: initialDoc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      fields: [
        {
          id: "fld-old-sig",
          type: "signature",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-old-date",
          type: "date_signed",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 96, width: 150, height: 28 },
        },
      ],
    });

    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <DocumentsAndPeopleStep />
      </DataProvider>
    );

    expect(
      await screen.findByText("Fernhill_Website_Redesign_Contract.pdf")
    ).toBeInTheDocument();

    // Replace the document with a different contract
    await user.click(
      screen.getByRole("button", { name: /Services agreement — Nordhavn/i })
    );

    expect(
      await screen.findByText("Fields cleared: the document changed.")
    ).toBeInTheDocument();

    await waitFor(async () => {
      const updated = await store.agreements.getAgreement(draft.id);
      expect(updated?.document.id).not.toBe(initialDoc.id);
      expect(updated?.document.fileName).toBe(
        "Nordhavn_Services_Agreement_2027.pdf"
      );
      expect(updated?.fields).toEqual([]);
    });
  });

  it("clears the wizard when switching workspace mid-wizard so drafts and documents never cross workspaces (finding 11)", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    const { unmount } = render(
      <DataProvider store={store}>
        <DocumentsAndPeopleStep />
      </DataProvider>
    );

    // Pick Brightline's document and verify it's loaded
    await user.click(
      await screen.findByRole("button", {
        name: /Services agreement — Nordhavn/i,
      })
    );
    expect(
      screen.getByText("Nordhavn_Services_Agreement_2027.pdf")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue(
      "Services agreement — Nordhavn Logistics"
    );

    // Switch workspace from Brightline to Julia Wrona via header org menu
    await user.click(
      screen.getByRole("button", {
        name: /Switch organization: Brightline Software/i,
      })
    );
    await user.click(
      screen.getByRole("menuitemradio", { name: /Julia Wrona/i })
    );

    // Wizard clears Brightline's document and title, and loads Julia Wrona as signer
    await waitFor(() => {
      expect(
        screen.queryByText("Nordhavn_Services_Agreement_2027.pdf")
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText("Title")).toHaveValue("");
    });
    const main = screen.getByRole("main");
    expect(within(main).getByText(/Julia Wrona/)).toBeInTheDocument();

    // Clicking Continue now blocks instead of creating a draft in Julia's workspace with Brightline's document
    await user.click(
      screen.getByRole("button", { name: /Next: place fields/i })
    );
    expect(screen.getByText("Enter an agreement title.")).toBeInTheDocument();
    expect(
      screen.getByText("Upload a PDF or choose a sample contract first.")
    ).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
    unmount();

    // Also verify switching workspace inside Step 2 (FieldEditorStep) resets and routes to /agreements/new
    const store2 = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const draft = await store2.agreements.createDraft({
      title: "Brightline Only Draft",
    });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store2}>
        <FieldEditorStep />
      </DataProvider>
    );
    await screen.findByText(/Placing for:/i);
    await user.click(
      screen.getByRole("button", {
        name: /Switch organization: Brightline Software/i,
      })
    );
    await user.click(
      screen.getByRole("menuitemradio", { name: /Julia Wrona/i })
    );
    expect(replaceMock).toHaveBeenCalledWith("/agreements/new");
  });

  it("blocks Next while any signer lacks a signature, disallows toggling Required off on signature fields (finding 1), and unblocks after Place it", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    const sampleDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Website redesign contract",
      documentId: sampleDoc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      signers: [
        {
          id: draft.signers[0].id,
          name: draft.signers[0].name,
          email: draft.signers[0].email,
          initials: draft.signers[0].initials,
          colorSlot: draft.signers[0].colorSlot,
          isOrgMember: draft.signers[0].isOrgMember,
        },
        {
          id: "sig-oliver",
          name: "Oliver Grant",
          email: "o.grant@fernhill.example",
          initials: "OG",
          colorSlot: 2,
          isOrgMember: false,
        },
      ],
      fields: [
        {
          id: "fld-julia-sig",
          type: "signature",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 180, width: 196, height: 44 },
        },
      ],
    });

    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <FieldEditorStep />
      </DataProvider>
    );

    expect(
      await screen.findByText("Oliver Grant has no signature field")
    ).toBeInTheDocument();
    const nextButton = screen.getByRole("button", { name: /Next: review/i });
    expect(nextButton).toBeDisabled();

    // Signature field inspector has NO Required toggle (always required)
    expect(
      screen.queryByRole("switch", { name: /Required/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Always required for signature fields.")
    ).toBeInTheDocument();

    const desktopPalette = document.querySelector(".hb-palette-desktop");
    expect(desktopPalette).not.toBeNull();
    for (const label of [
      "Signature",
      "Initials",
      "Full name",
      "Email",
      "Company",
      "Job title",
      "Date signed",
      "Date",
      "Text",
      "Checkbox",
    ]) {
      expect(
        within(desktopPalette as HTMLElement).getByRole("button", {
          name: label,
        })
      ).toBeInTheDocument();
    }

    expect(screen.queryByText(/bottom-left origin/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Copy initials to every page/i })
    ).not.toBeInTheDocument();

    await waitFor(() => expect(screen.getByRole("img", { name: "PDF page 2" })).toHaveAttribute("data-pdf-status", "ready"));
    const fieldInitials = document.querySelector(
      ".hb-placed-field .hb-fbox-chip"
    );
    expect(fieldInitials).toHaveTextContent("JW");

    await user.click(screen.getByRole("button", { name: "Place it" }));

    expect(
      await screen.findByText("Every signer has a signature field.")
    ).toBeInTheDocument();
    expect(nextButton).toBeEnabled();

    // Place an Initials field -> non-signature field DOES have Required toggle and "Copy initials to every page"
    await user.click(
      within(desktopPalette as HTMLElement).getByRole("button", {
        name: "Initials",
      })
    );
    expect(
      await screen.findByRole("switch", { name: /Required/i })
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", {
        name: /Copy initials to every page/i,
      })
    );
    await waitFor(async () => {
      const updated = await store.agreements.getAgreement(draft.id);
      const initialsFields =
        updated?.fields.filter((f) => f.type === "initials") ?? [];
      expect(initialsFields.map((f) => f.rect.page).sort()).toEqual([1, 2]);
    });

    // Shared PDF.js document instance is opened strictly ONCE across page flips & Place it (round 2 finding 6).
    await user.click(screen.getByRole("button", { name: /^1 ·/ }));
    await waitFor(() => expect(loadPdfDocumentMock).toHaveBeenCalledTimes(1));
  });

  async function renderPlacementDraft(names: string[], fields: AgreementField[]) {
    const store = createSampleDataStore({ initialWorkspace: "first-run", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Signature placement", documentId: document.id });
    await store.agreements.updateDraft(draft.id, {
      signers: names.map((name, index) => ({
        id: `signer-${index}`, name, email: `signer-${index}@example.test`,
        initials: "S", colorSlot: 1, isOrgMember: false,
      })),
      fields,
    });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);
    render(<DataProvider store={store}><FieldEditorStep /></DataProvider>);
    await waitFor(() => expect(screen.getByRole("img", { name: "PDF page 2" })).toHaveAttribute("data-pdf-status", "ready"));
    return () => store.agreements.getAgreement(draft.id);
  }

  it("rejects drops during zoom and saves the next drop at the new scale", async () => {
    const read = await renderPlacementDraft(["Signer"], []);
    const paint = startRenderPdfPageToCanvasMock.getMockImplementation()!;
    const check = Promise.withResolvers<void>();
    startRenderPdfPageToCanvasMock.mockImplementationOnce((...args) => {
      const job = paint(...args);
      return { ...job, promise: check.promise.then(() => job.promise) };
    });
    const drop = () => {
      const event = new MouseEvent("drop", { bubbles: true, clientX: 250, clientY: 250 });
      Object.defineProperty(event, "dataTransfer", { value: { getData: () => "checkbox" } });
      fireEvent(document.querySelector(".hb-pdf-overlay")!, event);
    };
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Zoom in" })); });
    expect(screen.getByText("125%")).toBeVisible();
    drop();
    expect(document.querySelectorAll("[data-field-id]")).toHaveLength(0);
    await act(async () => check.resolve());
    drop();
    await waitFor(async () => {
      const fields = (await read())!.fields;
      expect(fields).toHaveLength(1);
      expect(fields[0].rect.x + fields[0].rect.width / 2).toBeCloseTo(200);
    });
  });

  it("disables template placement while a resized page is being checked", async () => {
    let resize = () => {};
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(650);
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    try {
      render(<TemplateFieldEditor workspace="brightline" document={{ name: "Template.pdf", url: "/samples/website-redesign-fernhill-demo.pdf" }}
        definition={{ signInOrder: false, values: [], fields: [], roles: [{ id: "client", label: "Client", kind: "signer" }] }}
        disabled={false} onChange={vi.fn()} />);
      const add = screen.getByRole("button", { name: /Add field/i });
      await waitFor(() => expect(add).toBeEnabled());
      const paint = startRenderPdfPageToCanvasMock.getMockImplementation()!;
      const check = Promise.withResolvers<void>();
      startRenderPdfPageToCanvasMock.mockImplementationOnce((...args) => {
        const job = paint(...args);
        return { ...job, promise: check.promise.then(() => job.promise) };
      });
      width.mockReturnValue(350);
      await act(async () => resize());
      expect(add).toBeDisabled();
      expect(document.querySelector(".hb-pdf-overlay")).toBeNull();
      await act(async () => check.resolve());
      expect(add).toBeEnabled();
    } finally {
      width.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each([2, 3])("places %i unanchored signatures in free boxes on the last page", async (count) => {
    const user = userEvent.setup();
    const names = ["Sam Carter", "Lee Benton", "Pat Grey"].slice(0, count);
    const blocker: AgreementField = {
      id: "text", signerId: "signer-0", type: "text", required: false,
      rect: { page: 2, x: 56, y: 128, width: 196, height: 44 },
    };
    const readDraft = await renderPlacementDraft(names, [blocker]);

    for (const name of names) {
      await user.click(screen.getByRole("button", { name: "Place it" }));
      await screen.findByRole("button", { name: `Signature — ${name}` });
      expect(screen.getByText(`Drag it onto ${name}'s line.`)).toBeVisible();
    }

    await waitFor(async () => {
      const fields = (await readDraft())!.fields;
      const signatures = fields.filter(({ type }) => type === "signature");
      expect(signatures.map(({ rect }) => rect.page)).toEqual(Array(count).fill(2));
      expect(fields.find(({ id }) => id === blocker.id)?.rect).toEqual(blocker.rect);
      const overlaps = signatures.flatMap(({ id, rect }, index) =>
        [blocker, ...signatures.slice(0, index)].filter(({ rect: other }) =>
          rect.x < other.x + other.width && other.x < rect.x + rect.width &&
          rect.y < other.y + other.height && other.y < rect.y + rect.height
        ).map((other) => [id, other.id]));
      expect(overlaps).toEqual([]);
    });
  });

  it("keeps the matched signature anchor in its original position", async () => {
    const user = userEvent.setup();
    const pdf = createFakePdfDoc(2);
    const page = await pdf.getPage();
    pdf.getPage.mockImplementation(async (pageNumber: number) => ({
      ...page,
      getTextContent: async () => ({
        items: pageNumber === 1 ? [{ str: "Anchor Signer", transform: [1, 0, 0, 1, 190, 200], width: 100 }] : [],
      }),
    }));
    loadPdfDocumentMock.mockResolvedValueOnce(pdf);
    const anchor = { page: 1, x: 190, y: 216, width: 196, height: 44 };
    const readDraft = await renderPlacementDraft(["Anchor Signer"], [
      { id: "text", signerId: "signer-0", type: "text", required: false, rect: anchor },
    ]);

    await user.click(screen.getByRole("button", { name: "Place it" }));
    await screen.findByRole("button", { name: "Signature — Anchor Signer" });
    expect(screen.queryByText("Drag it onto Anchor Signer's line.")).toBeNull();
    await waitFor(async () => {
      expect((await readDraft())?.fields.find(({ type }) => type === "signature")?.rect).toEqual(anchor);
    });
  });

  it("says 'You have no signature field' when the sender themselves lacks a signature", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    const sampleDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Website redesign contract",
      documentId: sampleDoc.id,
    });
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <FieldEditorStep />
      </DataProvider>
    );

    expect(
      await screen.findByText("You have no signature field")
    ).toBeInTheDocument();
    expect(screen.getByText("Place your signature first")).toBeInTheDocument();
  });

  it("routes self-only Sign now to member identity signing (/agreements/[id]/sign) after Your signature dialog (finding 2)", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });
    const sampleDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Coworking house rules",
      selfOnly: true,
      documentId: sampleDoc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      fields: [
        {
          id: "fld-self-sig",
          type: "signature",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 180, width: 196, height: 44 },
        },
      ],
      copyRecipients: [
        {
          id: "copy-cowork",
          name: "Kopalnia Coworking",
          email: "hello@kopalnia-cowork.example",
          initials: "KC",
        },
      ],
    });

    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <ReviewAndSendStep />
      </DataProvider>
    );

    expect(await screen.findByText("After you sign, you and the copy recipients below get the signed PDF.")).toBeInTheDocument();
    expect(screen.getAllByText("No invitation email goes out.")).toHaveLength(1);
    const signNowBtn = screen.getByRole("button", { name: /Sign now/i });
    expect(signNowBtn).toBeEnabled();

    await user.click(signNowBtn);
    expect(
      await screen.findByRole("heading", { name: "Your signature" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Script/i)).toHaveFocus();
    expect(
      screen.getByText("Julia Wrona, the name on your account")
    ).toBeInTheDocument();

    await user.click(screen.getByLabelText(/Serif italic/i));
    await user.click(
      screen.getByRole("button", { name: /Use this style and sign/i })
    );

    await waitFor(async () => {
      const { member } = await store.member.getCurrentMember();
      expect(member.savedSignatureStyle).toBe("serif");
      expect(pushMock).toHaveBeenCalledWith(
        `/agreements/${encodeURIComponent(draft.id)}/sign`
      );
    });
  });

  it("includes the sender in the Review delivery sentence when they sign with someone else", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const sampleDoc = await store.agreements.createSampleDocument!("nordhavn");
    const draft = await store.agreements.createDraft({
      title: "Services agreement — Nordhavn Logistics",
      documentId: sampleDoc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      signers: [
        {
          id: draft.signers[0].id,
          name: draft.signers[0].name,
          email: draft.signers[0].email,
          initials: draft.signers[0].initials,
          colorSlot: draft.signers[0].colorSlot,
          isOrgMember: draft.signers[0].isOrgMember,
        },
        {
          id: "sig-sofia",
          name: "Sofia Lindqvist",
          email: "sofia@nordhavn.example",
          initials: "SL",
          colorSlot: 2,
          isOrgMember: false,
        },
      ],
      fields: [
        {
          id: "fld-a",
          type: "signature",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 3, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-b",
          type: "signature",
          signerId: "sig-sofia",
          required: true,
          rect: { page: 3, x: 320, y: 185, width: 210, height: 46 },
        },
      ],
    });

    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <ReviewAndSendStep />
      </DataProvider>
    );

    expect(
      await screen.findByText(
        "When everyone has signed, everyone below gets the signed PDF."
      )
    ).toBeInTheDocument();
    const sendBtn = screen.getByRole("button", {
      name: /Send to Sofia Lindqvist/i,
    });
    expect(sendBtn).toBeEnabled();

    const sent = await store.agreements.sendAgreement(draft.id);
    const sentEvent = sent.events.find((e) => e.kind === "sent");
    expect(sentEvent?.detail).toBe("Sent to Sofia Lindqvist");
  });

  it("keeps the resolved colleague on Review after Change values saves a plain draft", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Test", documentId: document.id });
    const signer = { id: "reader", name: "Reader", email: "reader@example.test", initials: "R", colorSlot: 2 as const, status: "waiting" as const };
    const field = { id: "rate", label: "Rate", rect: { page: 1, x: 10, y: 10, width: 100, height: 20 } };
    currentSearchParams = new URLSearchParams({ draft: draft.id });
    vi.spyOn(store.agreements, "getAgreement").mockResolvedValue({
      ...draft, revision: 1, signers: [{ ...signer, isOrgMember: true }], senderValues: [{ ...field, value: "100" }],
    });
    vi.mocked(updateSenderValuesAction).mockResolvedValueOnce({ ok: true, data: {
      ...draft, revision: 2, signers: [{ ...signer, isOrgMember: false }], senderValues: [{ ...field, value: "200" }],
    } });
    render(<DataProvider store={store}><ReviewAndSendStep /></DataProvider>);
    expect(await screen.findByText("Signs with a workspace account")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Change values" }));
    const dialog = within(screen.getByRole("dialog", { name: "Change values" }));
    fireEvent.change(dialog.getByLabelText("Rate"), { target: { value: "200" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("200")).toBeVisible();
    expect(screen.getByText("Signs with a workspace account")).toBeVisible();
  });

  it("explains phone signing when only a workspace colleague is invited", async () => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Supplier contract", documentId: document.id });
    await store.agreements.updateDraft(draft.id, {
      signers: [{ id: "director", name: "Director", email: "director@example.test", initials: "D", colorSlot: 2, isOrgMember: true }],
    });
    currentSearchParams = new URLSearchParams({ draft: draft.id });
    const read = vi.spyOn(store.agreements, "getAgreement");
    render(<DataProvider store={store}><ReviewAndSendStep /></DataProvider>);
    const people = within(await screen.findByRole("region", { name: "Who gets what" }));
    expect(read).toHaveBeenCalledWith(draft.id, "review");
    expect(people.getByText("Signs with a workspace account")).toBeVisible();
    expect(people.getByText("Each invited signer can sign from their email link on a phone or computer. Workspace members sign in.")).toBeVisible();
  });

  it.each([
    { self: false, ordered: false, copies: false, summary: "When everyone has signed, everyone below gets the signed PDF, and so do you." },
    { self: false, ordered: true, copies: true, summary: "When everyone has signed, everyone below gets the signed PDF, and so do you." },
    { self: true, ordered: true, copies: false, summary: "After you sign, you get the signed PDF." },
    { self: true, ordered: false, copies: false, summary: "After you sign, you get the signed PDF." },
  ])("explains final delivery with self=$self, order=$ordered and copies=$copies", async ({ self, ordered, copies, summary }) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const document = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({ title: "Test draft", documentId: document.id });
    const outside = { id: "reader", name: "Outside Reader", email: "reader@example.test", initials: "OR", colorSlot: 2 as const, isOrgMember: false };
    const colleague = { id: "colleague", name: "Colleague", email: "colleague@example.test", initials: "C", colorSlot: 3 as const, isOrgMember: true };
    const copy = { id: "copy", name: "Copy Recipient", email: "copy@example.test", initials: "CR" };
    const updated = await store.agreements.updateDraft(draft.id, {
      signers: self ? draft.signers : ordered ? [outside, colleague] : [outside],
      copyRecipients: copies ? [copy] : [],
    });
    currentSearchParams = new URLSearchParams({ draft: draft.id });
    render(<DataProvider store={{ ...store, agreements: { ...store.agreements,
      getAgreement: async () => ({ ...updated, signInOrder: ordered }),
    } }}><ReviewAndSendStep /></DataProvider>);
    const people = within(await screen.findByRole("region", { name: "Who gets what" }));
    expect(people.getByText(summary)).toBeVisible();
    const phoneLine = self && !ordered ? null
      : self ? "Each invited signer can sign from their email link on a phone or computer. Workspace members sign in."
      : ordered ? "Each invited signer can sign from their email link on a phone or computer. Workspace members sign in. Outside signers need no account."
      : "Each invited signer can sign from their email link on a phone or computer. Outside signers need no account.";
    expect(people.queryAllByText(/sign from their email link on a phone or computer/)).toHaveLength(phoneLine ? 1 : 0);
    if (phoneLine) expect(people.getByText(phoneLine)).toBeVisible();
    expect(people.queryAllByText(/No invitation email goes out/)).toHaveLength(self && !ordered ? 1 : 0);
    expect(people.queryAllByText("Gets the first signing email")).toHaveLength(ordered ? 1 : 0);
    if (!self) {
      expect(people.getAllByText(outside.name)).toHaveLength(1);
      expect(people.getByText("Opens the signing email")).toBeVisible();
    }
    if (copies) {
      expect(people.getAllByText(copy.name)).toHaveLength(1);
      expect(people.getByText("Signs with a workspace account")).toBeVisible();
    }
  });

  it.each([
    { code: "daily_agreement_limit", message: "Your organization reached its daily sending limit. It resets 27 Dec 2026, 00:00 CET." },
    { code: "workspace_sending_paused", message: "Sending is paused for your organization. Contact contact@inwitness.app." },
    { code: undefined, message: "Something went wrong. Please try again." },
  ])("handles the Send response $code next to the correct control", async ({ code, message }) => {
    const sample = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await sample.member.getCurrentMember();
    const document = await sample.agreements.createSampleDocument!("fernhill");
    const draft = await sample.agreements.createDraft({ title: "Test draft", documentId: document.id });
    const signer = { id: "reader", name: "Outside Reader", email: "reader@example.test", initials: "OR", colorSlot: 1 as const, isOrgMember: false };
    await sample.agreements.updateDraft(draft.id, {
      signers: [signer], fields: [{ id: "signature", signerId: signer.id, type: "signature", required: true,
        rect: { page: 1, x: 25, y: 25, width: 140, height: 30 } }],
    });
    const { sendAgreement } = createAgreementsRepository(member, vi.fn());
    const send = vi.mocked(sendAgreementAction).mockReset();
    if (code) send.mockResolvedValueOnce({ ok: false, error: message, code });
    else send.mockResolvedValueOnce({ ok: false, error: message }).mockResolvedValueOnce({ ok: true, data: draft });
    const store = { ...sample, agreements: { ...sample.agreements, sendAgreement } };
    currentSearchParams = new URLSearchParams({ draft: draft.id });
    render(<DataProvider store={store}><ReviewAndSendStep /></DataProvider>);
    const button = await screen.findByRole("button", { name: "Send to Outside Reader" });
    expect(button).toBeEnabled();
    await userEvent.click(button);
    const notice = await screen.findByText(message);
    expect(screen.getAllByText(message)).toHaveLength(1);
    if (code) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(message);
      expect(button.parentElement).toContainElement(notice);
    } else {
      expect(button).toBeEnabled();
      expect(notice.closest(".hb-banner")).toHaveAttribute("data-state", "bad");
      await userEvent.click(button);
      await waitFor(() => expect(pushMock).toHaveBeenCalledWith(`/agreements/${draft.id}?justSent=1`));
    }
  });

  it.each([
    ["correct_name_fit", "Name", "Email", "The name needs a larger field."],
    ["correct_email_fit", "Email", "Name", "The email needs a larger field."],
  ])("marks only the input affected by %s and clears its message when edited", async (code, affected, other, message) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const agreement = (await store.agreements.getAgreement("agr-nordhavn"))!;
    const signer = agreement.signers[0];
    render(<CorrectSignerDialog signer={signer} onClose={vi.fn()} onSave={vi.fn().mockRejectedValue(new ActionError(message, code))} />);
    const input = screen.getByRole("textbox", { name: affected });
    const value = affected === "Name" ? "Alex Reader" : "reader@example.test";
    fireEvent.change(input, { target: { value } });
    await userEvent.click(screen.getByRole("button", { name: "Save and resend" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(message);
    expect(screen.getByRole("textbox", { name: other })).not.toHaveAttribute("aria-invalid");
    fireEvent.change(input, { target: { value: `a${value}` } });
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["waiting", "declined", "voided", "expired"] as const)("shows the signing schedule only while open (%s)", async (status) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await store.member.getCurrentMember();
    const expiresAt = status === "expired" ? "2026-01-02T11:00:00Z" : "2100-01-02T11:00:00Z";
    const agreement = { ...(await store.agreements.getAgreement("agr-nordhavn"))!, status, expiresAt, senderId: member.id };
    render(<DataProvider store={store}><AgreementDetailView agreementId={agreement.id}
      initial={{ agreement, member, timezone: "UTC" }} /></DataProvider>);
    expect(screen.getByRole("heading", { name: agreement.title })).toBeVisible();
    expect(screen.queryAllByRole("region", { name: "Reminders and deadline" })).toHaveLength(status === "waiting" ? 1 : 0);
    if (status === "expired") expect(screen.getByText(/This agreement expired on 2 Jan 2026, 11:00/)).toBeVisible();
  });

  it("shows a waiting member's route and an empty Activity card", async () => {
    const sample = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member } = await sample.member.getCurrentMember();
    const existing = (await sample.agreements.getAgreement("agr-nordhavn"))!;
    const agreement = { ...existing, senderId: member.id, status: "waiting" as const, events: [],
      signers: existing.signers.map((signer) => ({ ...signer, status: "waiting" as const })) };
    const store = { ...sample, agreements: { ...sample.agreements, getAgreement: async () => agreement } };
    render(<DataProvider store={store}><AgreementDetailView agreementId={agreement.id} initial={{ agreement, member, timezone: "UTC" }} /></DataProvider>);
    const signers = within(screen.getByRole("region", { name: "Signers" }));
    expect(signers.getByText("Workspace account")).toBeVisible();
    expect(signers.getByText("Email link")).toBeVisible();
    expect(signers.queryByText("Signed in as a member")).not.toBeInTheDocument();
    const activity = within(screen.getByRole("region", { name: "Activity" }));
    expect(activity.getByText("Nothing has happened yet.")).toBeVisible();
    expect(activity.queryByRole("list")).not.toBeInTheDocument();
    expect(activity.queryByText(/All times/)).not.toBeInTheDocument();
  });

  it("loads the current committed drawing when the sender opens Preview", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const agreement = (await store.agreements.getAgreement("agr-nordhavn"))!;
    const strokes: DrawingStrokes = [[[20, 30], [450, 275], [850, 115]]];
    const otherStrokes: DrawingStrokes = [[[80, 60], [700, 300]]];
    const marks = agreement.signers.slice(0, 2).map((signer, index) => ({
      id: signer.id, signerId: signer.id, type: "signature" as const, required: true,
      rect: { page: 1, x: 30, y: 610 + 55 * index, width: 200, height: 40 },
      value: DRAWN_FIELD_VALUE, filledAt: index ? undefined : "2026-12-03T08:00:00Z",
      committedStrokes: index ? otherStrokes : strokes,
    }));
    const getAgreement = vi.fn().mockResolvedValueOnce({ ...agreement, fields: [] })
      .mockResolvedValue({ ...agreement, fields: marks });
    render(<DataProvider store={{ ...store, agreements: {
      ...store.agreements, getAgreement,
    } }}><AgreementDetailView agreementId={agreement.id} /></DataProvider>);
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(Array.from(dialog.querySelectorAll(".hb-drawn-stamp-ink"), (path) =>
      path.getAttribute("d"))).toEqual([drawingPath(strokes)]));
  });

  it.each(["sent", "still queued", "banner dismissed", "reopened"])("refreshes invitation handover on the just-sent page when %s", async (state) => {
    const store = createSampleDataStore({ initialWorkspace: "brightline", persist: false });
    const { member, organization } = await store.member.getCurrentMember();
    const sample = (await store.agreements.getAgreement("agr-nordhavn"))!;
    const signer = { ...sample.signers.find(({ email }) => email !== member.email)!, name: "Ada Reader", status: "waiting" as const };
    const agreement = {
      ...sample, senderId: member.id, status: "waiting" as const, signInOrder: false, signers: [signer],
      evidence: {
        agreementId: sample.id, title: sample.title, reference: sample.code, organization, sender: member,
        createdAt: sample.createdAt, sentAt: sample.sentAt ?? null, completedAt: null, events: [], copyRecipients: [],
        files: { original: { ...sample.document, sha256: "fixture" }, signed: null },
        signers: [{ ...signer, ip: null, device: "", identification: "email_link" as const }],
      },
    };
    const delivered = {
      ...agreement, evidence: { ...agreement.evidence, signers: [{ ...agreement.evidence.signers[0], sentAt: sample.sentAt ?? sample.createdAt }] },
    };
    const getAgreement = vi.fn().mockResolvedValue(state === "sent" ? delivered : agreement);
    if (state !== "reopened") currentSearchParams = new URLSearchParams("justSent=1");
    vi.useFakeTimers();
    try {
      render(<DataProvider store={{ ...store, isSampleData: false, agreements: { ...store.agreements, getAgreement } }}>
        <AgreementDetailView agreementId={agreement.id} initial={{ agreement, member, timezone: "UTC" }} />
      </DataProvider>);
      if (state !== "reopened") expect(screen.getAllByText("Signing emails are queued").length).toBeGreaterThan(0);
      if (state === "banner dismissed") fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      for (let elapsed = 0; elapsed < 9_000; elapsed += 1_500) {
        await act(() => vi.advanceTimersByTimeAsync(1_500));
      }
      expect(getAgreement).toHaveBeenCalledTimes(state === "sent" ? 1 : state === "reopened" ? 0 : 4);
      if (state === "sent") expect(screen.getAllByText("Sent to Ada Reader").length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders agreement detail with identity Sign now link, single Download signed PDF, and sample Preview as shortcut", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });

    const { unmount } = render(
      <DataProvider store={store}>
        <AgreementDetailView agreementId="agr-nordhavn" />
      </DataProvider>
    );

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Services agreement — Nordhavn Logistics",
      })
    ).toBeInTheDocument();
    expect(screen.getByText("Sofia Lindqvist")).toBeInTheDocument();
    expect(screen.getByText("Piotr Nowicki")).toBeInTheDocument();
    expect(
      screen.getByText("Opened 3 Dec, 12:05 CET, not signed")
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("link", { name: /Preview as Sofia Lindqvist/i })
    ).toHaveAttribute("href", "/sign/tok-nordhavn-sofia");
    unmount();

    // Post-send banner on an agreement where sender signs: Sign now uses member identity route
    currentSearchParams = new URLSearchParams("justSent=1");
    const { unmount: unmountJustSent } = render(
      <DataProvider store={store}>
        <AgreementDetailView agreementId="agr-nda-fernhill" />
      </DataProvider>
    );
    expect(
      await screen.findByRole("button", { name: "Later" })
    ).toBeInTheDocument();
    const primarySignButtons = Array.from(
      document.querySelectorAll("a.hb-btn-primary")
    );
    expect(primarySignButtons).toHaveLength(1);
    expect(primarySignButtons[0]).toHaveAttribute(
      "href",
      "/agreements/agr-nda-fernhill/sign"
    );
    unmountJustSent();
    currentSearchParams = new URLSearchParams();

    // Completed agreement has strictly ONE "Download signed PDF" button and no certificate options
    render(
      <DataProvider store={store}>
        <AgreementDetailView agreementId="agr-office-lease" />
      </DataProvider>
    );

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Office lease addendum",
      })
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /Download signed PDF/i })
    ).toHaveLength(1);
    expect(screen.queryByText(/Certificate only/i)).not.toBeInTheDocument();
  });

  it("refuses rendering a draft PDF when repository authorization denies document bytes (round 2 finding 3)", async () => {
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const sampleDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Unauthorized Document Test",
      documentId: sampleDoc.id,
    });
    vi.spyOn(store.agreements, "getDocumentBytes").mockResolvedValue(null);
    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <FieldEditorStep />
      </DataProvider>
    );

    expect(
      await screen.findByText("Could not render this PDF page.")
    ).toBeInTheDocument();
    expect(loadPdfDocumentMock).not.toHaveBeenCalled();
  });

  it("treats reselecting the already-attached sample PDF as a no-op without deleting placed fields (round 3 finding 2)", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "brightline",
      persist: false,
    });
    const initialDoc = await store.agreements.createSampleDocument!("fernhill");
    const draft = await store.agreements.createDraft({
      title: "Website redesign contract",
      documentId: initialDoc.id,
    });
    await store.agreements.updateDraft(draft.id, {
      fields: [
        {
          id: "fld-keep-sig",
          type: "signature",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 185, width: 210, height: 46 },
        },
        {
          id: "fld-keep-date",
          type: "date_signed",
          signerId: draft.signers[0].id,
          required: true,
          rect: { page: 2, x: 56, y: 96, width: 150, height: 28 },
        },
      ],
    });

    currentSearchParams = new URLSearchParams(`draft=${draft.id}`);

    render(
      <DataProvider store={store}>
        <DocumentsAndPeopleStep />
      </DataProvider>
    );

    const fernhillBtn = await screen.findByRole("button", {
      name: /Website redesign — Fernhill/i,
    });
    expect(fernhillBtn).toHaveAttribute("aria-pressed", "true");

    // Clicking the still-selected Fernhill button must be a no-op.
    await user.click(fernhillBtn);
    expect(
      screen.queryByText("Fields cleared: the document changed.")
    ).not.toBeInTheDocument();

    const unchanged = await store.agreements.getAgreement(draft.id);
    expect(unchanged?.document.id).toBe(initialDoc.id);
    expect(unchanged?.fields.map((f) => f.id)).toEqual([
      "fld-keep-sig",
      "fld-keep-date",
    ]);
  });

  it("refuses adding a signer whose name has characters the bundled PDF fonts cannot draw (round 3 finding 3)", async () => {
    const user = userEvent.setup();
    const store = createSampleDataStore({
      initialWorkspace: "first-run",
      persist: false,
    });

    render(
      <DataProvider store={store}>
        <DocumentsAndPeopleStep />
      </DataProvider>
    );

    await screen.findByLabelText("Signer name");
    await user.type(screen.getByLabelText("Signer name"), "山田 太郎");
    await user.type(screen.getByLabelText("Signer email"), "taro@example.com");
    await user.click(screen.getByRole("button", { name: /Add signer/i }));

    expect(
      screen.getByText("Inwitness can't print some characters in this name yet.")
    ).toBeInTheDocument();
    expect(screen.queryByText("taro@example.com")).not.toBeInTheDocument();
  });
});
