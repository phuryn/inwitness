// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { applyValues, parse, toPrintHtml } from "@/lib/agreement-markdown";
import { renderAgreement } from "@/lib/agreement-markdown/render";
import { renderChromium } from "@/lib/data/real/chromium";
import { MAX_UPLOAD_BYTES } from "@/lib/data/real/upload-body";
import { UploadBusyError } from "@/lib/data/real/upload-capacity";

vi.mock("@/lib/env", () => ({
  getServerEnv: () => ({
    GOTENBERG_URL: "https://converter.example.test/private",
    GOTENBERG_USERNAME: "fixture-user",
    GOTENBERG_PASSWORD: "fixture-password",
  }),
}));

const parsed = parse("---\ntitle: Render test\nroles:\n  - { id: signer, label: Signer }\n---\n\n[[signature role=signer]]");
const model = applyValues(parsed.model!).model!;
const print = toPrintHtml(model);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("posts the print files and options with the configured auth and timeout", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("%PDF-fixture"));
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("fetch", fetch);
  expect(new TextDecoder().decode(await renderChromium(print))).toBe("%PDF-fixture");
  const [[url, options]] = fetch.mock.calls;
  expect(url.toString()).toBe("https://converter.example.test/private/forms/chromium/convert/html");
  expect(options).toMatchObject({
    method: "POST", cache: "no-store", redirect: "manual",
    headers: { authorization: `Basic ${Buffer.from("fixture-user:fixture-password").toString("base64")}` },
  });
  expect(timeout).toHaveBeenCalledWith(20_000);
  const body = options!.body as FormData;
  expect(body.get("preferCssPageSize")).toBe("true");
  expect(body.get("printBackground")).toBe("true");
  expect(body.get("generateTaggedPdf")).toBe("false");
  const files = body.getAll("files") as File[];
  expect(files.map(({ name, type }) => [name, type])).toEqual([
    ["index.html", "text/html"], ["print-v1.css", "text/css"],
    ["InwitnessSerif-UI.woff2", "font/woff2"], ["InwitnessSans-UI.woff2", "font/woff2"],
  ]);
  expect(await files[0].text()).toBe(print.html);
  expect(await files[1].text()).toBe(print.css);
  for (const font of files.slice(2)) expect(await font.slice(0, 4).text()).toBe("wOF2");
});

it.each([429, 502, 503, 504])("maps HTTP %i to the shared busy error", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
  await expect(renderChromium(print)).rejects.toBeInstanceOf(UploadBusyError);
});

it("maps a timeout to a retryable render issue", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Timed out", "TimeoutError")));
  expect(await renderAgreement(model)).toMatchObject({ ok: false, issues: [{ code: "RENDER_BUSY" }] });
});

it("reports renderer failure for an unsuccessful response outside the busy statuses", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 400 })));
  expect(await renderAgreement(model)).toMatchObject({ ok: false, issues: [{ code: "RENDER_FAILED" }] });
});

it("caps a streamed PDF even without a content-length header", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_UPLOAD_BYTES));
      controller.enqueue(new Uint8Array([0]));
    },
    cancel,
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
  expect(await renderAgreement(model)).toMatchObject({ ok: false, issues: [{ code: "PDF_TOO_LARGE" }] });
  expect(cancel).toHaveBeenCalledOnce();
});
