import "server-only";

import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";

// 18 MB takes three minutes at 0.8 Mbit/s. Allow a minute of headroom and
// tolerate short mobile network handovers without letting progress reset the total.
export function bodyDeadline(expire: () => void) {
  const overall = setTimeout(expire, 240_000);
  const idle = setTimeout(expire, 30_000);
  return {
    progress: () => idle.refresh(),
    stop() {
      clearTimeout(overall);
      clearTimeout(idle);
    },
  };
}

export function watchUploadRequests() {
  // Next's proxy waits for the entire IncomingMessage before replaying it to
  // the route. Observe the socket without putting the request in flowing mode.
  subscribe("http.server.request.start", (message) => {
    const { request } = message as { request: IncomingMessage };
    if (request.method !== "POST" || !/^\/api\/(?:documents(?:\/finalize)?|library)\/?(?:\?|$)/.test(request.url ?? "")) return;
    const socket = request.socket;
    const deadline = bodyDeadline(() => {
      stop();
      if (!request.complete) request.destroy(new Error("Upload body timed out"));
    });
    function stop() {
      deadline.stop();
      socket.off("data", deadline.progress);
      request.off("end", stop);
      request.off("close", stop);
    }
    socket.on("data", deadline.progress);
    request.once("end", stop);
    request.once("close", stop);
  });
}
