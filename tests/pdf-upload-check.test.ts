// @vitest-environment node
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { degrees, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { beforeEach, expect, it, vi } from "vitest";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { pdfJsServerOptions } from "@/lib/pdf/pdfjs-server-options.mjs";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import { prepareUploadedPdf, UPLOAD_CHECK_LIMITS } from "@/lib/pdf/prepare-upload";
import { inflatingPdf, pageFixture } from "./fixtures/pdf-pages";

it("uses the JavaScript image decoders with an importable URL", () => {
  expect(pdfJsServerOptions()).toMatchObject({ useWasm: false, wasmUrl: expect.stringMatching(/^file:/) });
});

it("does not copy indirect annotation or page actions into the frozen file", async () => {
  const pdf = await PDFDocument.create();
  const action = pdf.context.register(pdf.context.obj({ S: "JavaScript" }));
  const annotation = pdf.context.register(pdf.context.obj({ Type: "Annot", Subtype: "Link", A: action }));
  for (let i = 0; i < 2; i++) {
    const page = pdf.addPage();
    page.drawText("Terms");
    page.node.addAnnot(annotation);
    page.node.set(PDFName.of("AA"), pdf.context.register(pdf.context.obj({ O: action })));
  }
  const frozen = await PDFDocument.load((await freezePdfDocument(await pdf.save())).bytes);
  const bytes = await frozen.save({ useObjectStreams: false });
  expect(Buffer.from(bytes).toString("latin1")).not.toMatch(/\/(?:JavaScript|Annots?)\b/);
});

it("embeds a shared image just once across rotated, cropped and blank pages", async () => {
  const { createCanvas } = await import("@napi-rs/canvas");
  const pdf = await PDFDocument.create();
  const image = await pdf.embedJpg(createCanvas(100, 100).toBuffer("image/jpeg"));
  for (const [i, angle] of [0, 90, 180, 270].entries()) {
    const page = pdf.addPage([200, 300]);
    page.setCropBox(10, 20, 120 + i, 230);
    page.setRotation(degrees(angle));
    page.drawImage(image, { x: 15, y: 25 });
    pdf.addPage([80, 90]);
  }
  const frozen = await PDFDocument.load((await freezePdfDocument(await pdf.save())).bytes);
  expect(frozen.getPages().map((page) => [page.getWidth(), page.getHeight()])).toEqual([
    [120, 230], [80, 90], [230, 121], [80, 90], [122, 230], [80, 90], [230, 123], [80, 90],
  ]);
  expect(frozen.context.enumerateIndirectObjects().filter(([, object]) =>
    object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"))).toHaveLength(1);
});

const warn = vi.spyOn(console, "warn");
beforeEach(() => { warn.mockReset(); });

const refusal = (raw: Uint8Array, limits = UPLOAD_CHECK_LIMITS) =>
  prepareUploadedPdf(raw, MAX_UPLOAD_BYTES, limits).then(() => "accepted", (error) => error.reason);

it("returns the same frozen PDF the app used to prepare itself", async () => {
  const raw = await pageFixture("scan");
  const prepared = await prepareUploadedPdf(raw, MAX_UPLOAD_BYTES);
  // The worker has its own clock. Replay its creation time for both metadata dates.
  const pdf = await PDFDocument.load(prepared.bytes, { updateMetadata: false });
  const created = pdf.getCreationDate();
  expect(created).toBeDefined();
  vi.useFakeTimers({ toFake: ["Date"], now: created });
  const { bytes, pageCount } = await freezePdfDocument(raw).finally(() => vi.useRealTimers());
  expect(prepared.pageCount).toBe(pageCount);
  expect(prepared.bytes).toEqual(bytes);
});

it.each(["broken-glyph", "missing-gstate", "missing-font", "odd-type3", "unused-invalid-glyph", "large-scan", "inline-scan"] as const)("accepts a page the viewer still shows (%s)", async (kind) => {
  expect(await refusal(await pageFixture(kind))).toBe("accepted");
  expect(warn).not.toHaveBeenCalled();
});

it.each(["huge-image", "huge-mask", "masked-scan"] as const)("refuses an image just past the pixel limit (%s)", async (kind) => {
  expect(await refusal(await pageFixture(kind))).toBe("heavy");
  expect(warn).toHaveBeenCalledExactlyOnceWith("PDF upload refused", { status: "heavy", reason: "image", page: 1 });
});

it.each([
  ["inline-in-pattern", "image"], ["dummy-shading", "pattern"], ["unsupported-filter", "drawing"],
  ["bad-image", "image"], ["bad-shared-image", "image"], ["bad-mask", "drawing"], ["bad-inline-image", "image"],
  ["empty-flate", "image"], ["short-rgb", "image"], ["short-mono", "image"], ["invalid-grey", "image"],
  ["broken-font", "font"], ["broken-font-in-pattern", "font"], ["unknown-map", "font"],
  ["bad-colour", "colour"], ["broken", "drawing"], ["missing-gstate-then-broken", "drawing"],
] as const)("refuses a page the viewer would show without its %s", async (kind, reason) => {
  expect(await refusal(await pageFixture(kind))).toBe("incomplete");
  expect(warn).toHaveBeenCalledExactlyOnceWith("PDF upload refused", { status: "incomplete", reason, page: kind === "broken" ? 2 : 1 });
});

it("reports a fault, not a bad PDF, when a character map is missing from the server", async () => {
  const root = await mkdtemp(join(tmpdir(), "upload-check-"));
  try {
    // An install of PDF.js without its maps. The check finds PDF.js's data files from its working directory.
    await mkdir(join(root, "node_modules/pdfjs-dist"), { recursive: true });
    await copyFile("node_modules/pdfjs-dist/package.json", join(root, "node_modules/pdfjs-dist/package.json"));
    const { stdout } = spawnSync(process.execPath, [
      resolve("src/lib/pdf/check-upload.mjs"), JSON.stringify({ ...UPLOAD_CHECK_LIMITS, maxBytes: MAX_UPLOAD_BYTES }),
    ], { cwd: root, input: await pageFixture("cjk") });
    const answer = JSON.parse(stdout.toString("utf8").split("\n")[0]);
    expect(answer.status).toBe("fault");
    expect(answer.at[0]).toContain("checkPages");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("stops an image that inflates past the memory limit while the server keeps answering", async () => {
  const bomb = await inflatingPdf(600);
  expect(bomb.byteLength).toBeLessThan(1_000_000);
  const before = process.memoryUsage.rss();
  let last = performance.now();
  let longestPause = 0;
  const pulse = setInterval(() => {
    longestPause = Math.max(longestPause, performance.now() - last);
    last = performance.now();
  }, 5);
  try {
    expect(await refusal(bomb, { ...UPLOAD_CHECK_LIMITS, maxMemoryBytes: 400_000_000 })).toBe("heavy");
  } finally {
    clearInterval(pulse);
  }
  expect(warn).toHaveBeenCalledExactlyOnceWith("PDF upload refused", { status: "heavy", reason: "memory" });
  expect(longestPause).toBeLessThan(250);
  expect(process.memoryUsage.rss() - before).toBeLessThan(150_000_000);
});

it("stops a check that runs out of time", async () => {
  expect(await refusal(await pageFixture("ordinary"), { ...UPLOAD_CHECK_LIMITS, timeoutMs: 20 })).toBe("heavy");
  expect(warn).toHaveBeenCalledExactlyOnceWith("PDF upload refused", { status: "heavy", reason: "killed" });
});

it("doesn't hand the server's environment to the check", async () => {
  // NODE_OPTIONS would stop the check from starting.
  vi.stubEnv("NODE_OPTIONS", "--require=./missing-module.cjs");
  try {
    expect(await refusal(await pageFixture("ordinary"))).toBe("accepted");
  } finally {
    vi.unstubAllEnvs();
  }
});
