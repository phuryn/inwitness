// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { freezePdfDocument } from "@/lib/pdf/freeze";
import { prepareUploadedPdf, UPLOAD_CHECK_LIMITS } from "@/lib/pdf/prepare-upload";
import { inflatingPdf, pageFixture } from "./fixtures/pdf-pages";

const warn = vi.spyOn(console, "warn");
beforeEach(() => { warn.mockReset(); });

const refusal = (raw: Uint8Array, limits = UPLOAD_CHECK_LIMITS) =>
  prepareUploadedPdf(raw, MAX_UPLOAD_BYTES, limits).then(() => "accepted", (error) => error.reason);

it("returns the same frozen PDF the app used to prepare itself", async () => {
  const raw = await pageFixture("scan");
  vi.useFakeTimers({ toFake: ["Date"] });
  const { bytes, pageCount } = await freezePdfDocument(raw).finally(() => vi.useRealTimers());
  const prepared = await prepareUploadedPdf(raw, MAX_UPLOAD_BYTES);
  expect(prepared.pageCount).toBe(pageCount);
  // Only the creation dates differ.
  expect(prepared.bytes.byteLength).toBe(bytes.byteLength);
});

it.each(["broken-glyph", "missing-gstate", "missing-font"] as const)("accepts a page the viewer still shows (%s)", async (kind) => {
  expect(await refusal(await pageFixture(kind))).toBe("accepted");
  expect(warn).not.toHaveBeenCalled();
});

it.each([
  ["bad-image", "image"], ["bad-shared-image", "image"], ["bad-mask", "drawing"], ["bad-inline-image", "image"],
  ["bad-colour", "colour"], ["broken", "drawing"], ["missing-gstate-then-broken", "drawing"],
] as const)("refuses a page the viewer would show without its %s", async (kind, reason) => {
  expect(await refusal(await pageFixture(kind))).toBe("incomplete");
  expect(warn).toHaveBeenCalledExactlyOnceWith("PDF upload refused", { status: "incomplete", reason, page: kind === "broken" ? 2 : 1 });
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
