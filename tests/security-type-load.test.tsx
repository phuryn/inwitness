import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AdoptSignatureDialog } from "@/components/signing/AdoptSignatureDialog";
import { SignaturePad } from "@/components/signing/SignaturePad";

it.each(["signature", "initials"] as const)("leaves the %s drawing pad blank", (target) => {
  render(<SignaturePad target={target} disabled={false} onChange={vi.fn()} />);
  const pad = screen.getByRole("img", { name: new RegExp(`${target} drawing pad`, "i") });
  expect(pad.querySelectorAll("line, polyline, rect")).toHaveLength(0);
  expect(pad.querySelector("path")).toHaveAttribute("d", "");
});

it("fits the agreement proof text across a narrow drawn initials field", async () => {
  const { layoutSignatureProof, MIN_SIGNATURE_PROOF_SIZE_PT, readOutlineFont } = await import("@/lib/pdf/signature-layout");
  const mark = "Signed with Inwitness · AGR-7K2M-94QX";
  const rect = { page: 1, x: 10, y: 30, width: 76, height: 30 };
  const bytes = new Uint8Array(await readFile("public/fonts/v1/InwitnessSans-Regular.woff2"));
  const requested: string[] = [];
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requested.push(url.split("/").at(-1)!);
    return new Response(bytes);
  }));
  try {
    const { SignatureStampPreview } = await import("@/components/pdf/SignatureStampPreview");
    const { container } = render(<SignatureStampPreview rect={rect} type="initials" text="" mark={mark}
      strokes={[[[40, 100], [150, 40], [130, 110]]]} />);
    const { runs, box } = layoutSignatureProof(readOutlineFont(bytes), rect, mark);
    expect(runs.map(({ text }) => text).join(" ")).toBe(mark);
    expect(box!.x + box!.width).toBeLessThanOrEqual(rect.width);
    const marks = () => [...container.querySelectorAll(".hb-signature-stamp-mark")];
    await vi.waitFor(() => expect(marks()).toHaveLength(2));
    for (const [i, run] of runs.entries()) {
      expect(run.size).toBe(MIN_SIGNATURE_PROOF_SIZE_PT);
      expect(marks()[i]).toHaveAttribute("transform",
        `translate(${run.x} ${rect.height - run.baseline}) scale(${run.size / run.unitsPerEm} ${-run.size / run.unitsPerEm})`);
    }
    expect(requested).toEqual(["InwitnessSans-Regular.woff2"]);
  } finally { vi.unstubAllGlobals(); }
});

it("requests only the covered face shown when Type opens", async () => {
  const loaded = new Map<string, number>();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const file = decodeURIComponent(url.split("/").at(-1)!);
    const bytes = await readFile(join(process.cwd(), "public", "fonts", "v1", file));
    loaded.set(file, bytes.byteLength);
    return new Response(new Uint8Array(bytes));
  }));
  try {
    render(<AdoptSignatureDialog open onClose={vi.fn()} onConfirm={vi.fn()}
      signerName="Zofia Łęcka-Źróbek" signerInitials="ZŁ" senderName="Ada Example"
      senderFirstName="Ada" senderEmail="ada@example.test"
      loadStyles={async () => ["allura", "caveat", "parisienne"]} />);
    expect(loaded.size).toBe(0);
    await userEvent.click(screen.getByRole("tab", { name: "Type" }));
    expect(await screen.findByText("Allura · 1 of 3")).toBeVisible();
    await screen.findByRole("img", { name: /Zofia/ });
    expect([...loaded.keys()]).toEqual(["Allura-Regular.woff2"]);
    expect(loaded.get("Allura-Regular.woff2")).toBe(87_104);
    await userEvent.click(screen.getByRole("button", { name: "Change style" }));
    await screen.findByText("Caveat · 2 of 3");
    await screen.findByRole("img", { name: /Zofia/ });
    expect(loaded.has("Caveat[wght].woff2")).toBe(true);
    await vi.waitFor(() => expect(loaded.has("Parisienne-Regular.woff2")).toBe(true));
  } finally { vi.unstubAllGlobals(); }
});

it("loads only the typed stamp face and the proof-mark face", async () => {
  vi.resetModules();
  const { SignatureStampPreview } = await import("@/components/pdf/SignatureStampPreview");
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const file = decodeURIComponent(url.split("/").at(-1)!);
    requested.push(file);
    const bytes = await readFile(join(process.cwd(), "public", "fonts", "v1", file));
    return new Response(new Uint8Array(bytes));
  }));
  try {
    const { container } = render(<SignatureStampPreview rect={{ page: 1, x: 10, y: 30, width: 140, height: 40 }}
      type="signature" style="great-vibes" text="Ada Example" mark="Signed with Inwitness" />);
    await vi.waitFor(() => expect(container.querySelector(".hb-signature-stamp-mark path")).toBeInTheDocument());
    expect(requested.sort()).toEqual(["GreatVibes-Regular.woff2", "InwitnessSans-Regular.woff2"]);
  } finally { vi.unstubAllGlobals(); }
});

