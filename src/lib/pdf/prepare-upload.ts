import "server-only";

import { spawn } from "node:child_process";
import { join } from "node:path";

/**
 * What one upload may use. Measured on 28 Dec 2026: 500-page scans near 18 MB took up to
 * 21 s and a single 50-megapixel colour page peaked at 535 MB.
 */
export const UPLOAD_CHECK_LIMITS = {
  timeoutMs: 120_000,
  maxMemoryBytes: 768_000_000,
  // Browsers expand every image, masks included, to four bytes a pixel, so a larger one can fail
  // on a phone without a sign. An A4 page scanned at 600 dpi is 35 megapixels.
  maxImagePixels: 50_000_000,
};

/** "incomplete": the viewer would leave something off a page. "heavy": the check ran out of time, memory or image size. */
export type PdfRefusalReason = "unreadable" | "pages" | "size" | "incomplete" | "heavy";
export class PdfRefusedError extends Error {
  constructor(readonly reason: PdfRefusalReason, readonly detail?: string) {
    super(reason);
  }
}

type Answer =
  | { status: "ok"; pageCount: number }
  | { status: PdfRefusalReason; reason?: string; page?: number }
  | { status: "fault"; error?: string; at?: string[] };

const MAX_HEADER_BYTES = 4096;

function readAnswer(output: Buffer, end: number): Answer | null {
  if (end < 0 || end > MAX_HEADER_BYTES) return null;
  try {
    const answer = JSON.parse(output.toString("utf8", 0, end));
    if (answer?.status === "ok") return Number.isSafeInteger(answer.pageCount) && answer.pageCount > 0 ? answer : null;
    if (["unreadable", "pages", "size", "incomplete", "heavy", "fault"].includes(answer?.status)) return answer;
  } catch {
    // The memory watcher can interrupt another write. The exit signal decides below.
  }
  return null;
}

/** Freezes an uploaded PDF and checks that the viewer shows every page in full, in a separate process. */
export async function prepareUploadedPdf(
  raw: Uint8Array, maxBytes: number, limits = UPLOAD_CHECK_LIMITS,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; pageCount: number }> {
  const { output, ...exit } = await runCheck(raw, { ...limits, maxBytes });
  const end = output.indexOf("\n");
  const answer = readAnswer(output, end);
  const bytes = output.length - end - 1;
  if (answer?.status === "ok" && exit.code === 0 && bytes > 0 && bytes <= maxBytes) {
    return { bytes: new Uint8Array(output.subarray(end + 1)), pageCount: answer.pageCount };
  }
  if (answer && answer.status !== "ok" && answer.status !== "fault" &&
      (exit.code === 0 || answer.status === "heavy")) {
    console.warn("PDF upload refused", answer);
    throw new PdfRefusedError(answer.status, answer.reason);
  }
  // An output-limit kill is our own protocol fault. Time and memory kills are refusals.
  if (exit.signal === "SIGKILL" && !exit.error) {
    console.warn("PDF upload refused", { status: "heavy", reason: "killed" });
    throw new PdfRefusedError("heavy");
  }
  console.error("PDF upload check failed", answer?.status === "fault" ? answer : exit);
  throw new Error("PDF upload check failed");
}

function runCheck(raw: Uint8Array, { timeoutMs, ...limits }: typeof UPLOAD_CHECK_LIMITS & { maxBytes: number }) {
  return new Promise<{ output: Buffer; code: number | null; signal: NodeJS.Signals | null; error?: string }>((resolve) => {
    const check = spawn(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      // Above the memory limit, so the watcher answers before V8 aborts.
      "--max-old-space-size=1024",
      join(process.cwd(), "src/lib/pdf/check-upload.mjs"), JSON.stringify(limits),
    ], {
      stdio: ["pipe", "pipe", "ignore"], timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true,
      // The file's parser gets none of the server's secrets.
      env: { NODE_ENV: process.env.NODE_ENV, ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }) },
    });
    const chunks: Buffer[] = [];
    const maxOutput = limits.maxBytes + MAX_HEADER_BYTES + 1;
    let size = 0;
    check.stdout.on("data", (chunk: Buffer) => {
      if (size > maxOutput) return;
      size += chunk.length;
      if (size > maxOutput) {
        chunks.length = 0;
        check.kill("SIGKILL");
      } else {
        chunks.push(chunk);
      }
    });
    check.stdin.on("error", () => { /* The check can answer or be stopped before it reads everything. */ });
    check.on("error", (error: NodeJS.ErrnoException) =>
      resolve({ output: Buffer.alloc(0), code: null, signal: null, error: error.code }));
    check.on("close", (code, signal) => resolve({
      output: Buffer.concat(chunks), code, signal, ...(size > maxOutput && { error: "output_limit" }),
    }));
    check.stdin.end(raw);
  });
}
