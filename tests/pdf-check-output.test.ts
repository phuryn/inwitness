// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { prepareUploadedPdf } from "@/lib/pdf/prepare-upload";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

afterEach(() => { vi.restoreAllMocks(); });

function output(line: string, signal: string | null) {
  const stdout = new EventEmitter();
  const child = Object.assign(new EventEmitter(), {
    stdout, stdin: Object.assign(new EventEmitter(), {
      end() {
        stdout.emit("data", Buffer.from(line));
        child.emit("close", signal ? null : 0, signal);
      },
    }),
    kill: vi.fn(),
  });
  spawn.mockReturnValueOnce(child);
  return child;
}

it("reports an interrupted answer from a killed checker as too heavy", async () => {
  output('{"status":"ok"{"status":"heavy"}\n', "SIGKILL");
  await expect(prepareUploadedPdf(new Uint8Array(), 100)).rejects.toMatchObject({ reason: "heavy" });
});

it.each(["private content\n", '{"status":"unknown"}\n', '{"status":"ok","pageCount":1}\n' + "x".repeat(8192)])(
  "logs a checker fault without echoing unexpected output (%#)", async (line) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const child = output(line, null);
    await expect(prepareUploadedPdf(new Uint8Array(), 100)).rejects.toThrow("PDF upload check failed");
    expect(log).toHaveBeenCalledExactlyOnceWith("PDF upload check failed", expect.objectContaining({ code: 0 }));
    expect(JSON.stringify(log.mock.calls)).not.toContain("private content");
    if (line.length > 8192) expect(child.kill).toHaveBeenCalledOnce();
  },
);
