// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { fetchCertificateLogo } from "@/lib/pdf/certificate-logo";

afterEach(() => vi.restoreAllMocks());

it("skips the fetch and warning when no certificate logo is configured", async () => {
  const warn = vi.spyOn(console, "warn");
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
  expect(await fetchCertificateLogo()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

it.each(["timeout", "http", "network"] as const)("logs only the certificate logo fallback cause (%s)", async (cause) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const url = "https://img.clerk.com/example?key=private";
  const timeout = vi.spyOn(AbortSignal, "timeout");
  if (cause === "timeout") timeout.mockReturnValue(AbortSignal.abort(new DOMException(url, "TimeoutError")));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    init?.signal?.throwIfAborted();
    if (cause === "http") return new Response(null, { status: 503 });
    throw new Error(url);
  });
  expect(await fetchCertificateLogo(url)).toBeUndefined();
  expect(timeout).toHaveBeenCalledWith(2000);
  expect(warn.mock.calls).toEqual([["Certificate logo omitted", cause === "http" ? { cause, status: 503 } : { cause }]]);
});
