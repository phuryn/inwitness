import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AdoptSignatureDialog, type AdoptSignatureDialogProps } from "@/components/signing/AdoptSignatureDialog";
import type { PdfStampFontFace } from "@/lib/pdf/fonts";

vi.mock("@/lib/pdf/fonts", async (original) => ({
  ...await original<typeof import("@/lib/pdf/fonts")>(),
  loadBrowserPdfPreviewFace: async (face: PdfStampFontFace) =>
    (await (await import("./fixtures/signature-fonts")).loadFixturePreviewFonts())[face]!,
}));

function show(overrides: Partial<AdoptSignatureDialogProps> = {}) {
  return render(<AdoptSignatureDialog open onClose={vi.fn()} onConfirm={vi.fn()} onDrawnConfirm={vi.fn()}
    signerName="Zofia Łęcka-Źróbek" signerInitials="ZŁ" senderName="Ada Example"
    senderFirstName="Ada" senderEmail="ada@example.test" {...overrides} />);
}

it("opens on Draw and switches to Type with the arrow key", async () => {
  show();
  const tabs = screen.getByRole("tablist");
  const draw = within(tabs).getByRole("tab", { name: "Draw" });
  expect(draw).toHaveAttribute("aria-selected", "true");
  expect(draw).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  expect(within(tabs).getByRole("tab", { name: "Type" })).toHaveFocus();
  expect(within(tabs).getByRole("tab", { name: "Type" })).toHaveAttribute("aria-selected", "true");
});

it("opens Type on a signed-in member's saved typed style", async () => {
  show({ initialStyle: "caveat", preferType: true, loadStyles: async () => ["allura", "caveat"] });
  expect(screen.getByRole("tab", { name: "Type" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("Caveat · 2 of 2")).toBeVisible();
});

it("only enables adoption after a valid drawing and disables it again on Clear", async () => {
  const onDrawnConfirm = vi.fn();
  show({ onDrawnConfirm });
  const pad = screen.getByRole("img", { name: "Signature drawing pad" });
  vi.spyOn(pad, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 180));
  const adopt = screen.getByRole("button", { name: "Adopt and sign" });
  expect(adopt).toBeDisabled();
  const point = (clientX: number, clientY: number) => ({ clientX, clientY, pointerId: 1, pointerType: "mouse", button: 0 });
  fireEvent.pointerDown(pad, point(20, 20));
  fireEvent.pointerUp(pad, point(20, 20));
  expect(adopt).toBeDisabled();
  fireEvent.pointerDown(pad, point(60, 40));
  for (let index = 0; index < 480; index++) {
    fireEvent.pointerMove(pad, point(60 + index * 0.5, 80 + Math.sin(index / 10) * 32));
  }
  fireEvent.pointerUp(pad, point(240, 120));
  expect(adopt).toBeEnabled();
  await userEvent.click(adopt);
  const [submission] = onDrawnConfirm.mock.calls[0];
  expect(submission.signature.strokes.at(-1).length).toBeLessThanOrEqual(256);
  await userEvent.click(screen.getByRole("button", { name: "Clear signature" }));
  expect(adopt).toBeDisabled();
});

it("includes the initials pad only when the signer has initials fields", () => {
  const dialog = show();
  expect(screen.queryByRole("img", { name: "Initials drawing pad" })).toBeNull();
  dialog.unmount();
  show({ needsInitials: true });
  expect(screen.getByRole("img", { name: "Initials drawing pad" })).toBeVisible();
});

it("cycles through only the styles returned by the coverage check", async () => {
  show({ loadStyles: async () => ["allura", "caveat"] });
  await userEvent.click(screen.getByRole("tab", { name: "Type" }));
  expect(await screen.findByText("Allura · 1 of 2")).toBeVisible();
  const change = screen.getByRole("button", { name: "Change style" });
  await userEvent.click(change);
  expect(screen.getByText("Caveat · 2 of 2")).toBeVisible();
  await userEvent.click(change);
  expect(screen.getByText("Allura · 1 of 2")).toBeVisible();
});

