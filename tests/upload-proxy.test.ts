// @vitest-environment node
import { channel } from "node:diagnostics_channel";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { getCloneableBody } from "next/dist/server/body-streams";
import { beforeAll, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";

vi.mock("@/lib/env", () => ({ getServerEnv: vi.fn() }));

beforeAll(async () => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  try { await register(); } finally { vi.unstubAllEnvs(); }
});

it.each(["/api/documents", "/api/documents/finalize", "/api/library/"])(
  "bounds the wait for the proxy to finish buffering %s", async (url) => {
    vi.useFakeTimers();
    const socket = new Socket();
    const request = Object.assign(new IncomingMessage(socket), { url, method: "POST" });
    try {
      channel("http.server.request.start").publish({ request, socket });
      const body = getCloneableBody(request);
      body.cloneBodyStream();
      request.push(Buffer.from("partial"));
      const finished = body.finalize().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(request.destroyed).toBe(false);
      socket.emit("data", Buffer.from("progress"));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(request.destroyed).toBe(true);
      await finished;
      expect(socket.listenerCount("data")).toBe(0);
    } finally { request.destroy(); socket.destroy(); vi.useRealTimers(); }
  },
);

it("releases the deadline on a completed upload before the socket is reused", async () => {
  vi.useFakeTimers();
  const socket = new Socket();
  const request = Object.assign(new IncomingMessage(socket), { url: "/api/library?upload", method: "POST" });
  try {
    channel("http.server.request.start").publish({ request, socket });
    expect(socket.listenerCount("data")).toBe(1);
    request.complete = true;
    request.emit("end");
    expect(socket.listenerCount("data")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally { request.destroy(); socket.destroy(); vi.useRealTimers(); }
});
