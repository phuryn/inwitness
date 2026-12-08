// Preload in next start with --import. A test opts in per request with
// x-inwitness-perf. The trace contains operation names and timings only.
import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import { Server } from "node:http";

const traces = new AsyncLocalStorage();
const pending = new WeakMap();
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  const [request, response] = args;
  const label = event === "request" && request.headers["x-inwitness-perf"];
  if (typeof label !== "string" || !/^[a-z0-9-]{1,60}$/.test(label)) {
    return emit.call(this, event, ...args);
  }
  const trace = { label, start: performance.now(), calls: [], stages: [] };
  response.once("finish", () => {
    const { start, ...result } = trace;
    console.log("INWITNESS_PERF " + JSON.stringify({
      ...result, method: request.method, ms: Math.round(performance.now() - start),
    }));
  });
  return traces.run(trace, () => emit.call(this, event, ...args));
};

channel("undici:request:create").subscribe(({ request }) => {
  const trace = traces.getStore();
  if (!trace) return;
  const path = request.path.split("?", 1)[0];
  const table = /^\/rest\/v1\/((?:rpc\/)?[a-z_]+)$/.exec(path)?.[1];
  const storage = /^\/storage\/v1\/([a-z]+)/.exec(path)?.[1];
  const clerk = request.origin === "https://api.clerk.com" && /^\/v1\/([a-z_]+)/.exec(path)?.[1];
  const operation = table ? "db/" + table : storage ? "storage/" + storage : clerk ? "clerk/" + clerk : null;
  if (!operation) return;
  const call = { operation, method: request.method, start: Math.round(performance.now() - trace.start) };
  trace.calls.push(call);
  pending.set(request, { trace, call });
});

for (const event of ["trailers", "error"]) {
  channel("undici:request:" + event).subscribe(({ request }) => {
    const entry = pending.get(request);
    if (entry) entry.call.end = Math.round(performance.now() - entry.trace.start);
  });
}

channel("inwitness:completion").subscribe(({ stage, ms }) => {
  const trace = traces.getStore();
  if (!trace) return;
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  trace.stages.push({ stage, ms: Math.round(ms), heapUsed, arrayBuffers });
});
