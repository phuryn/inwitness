#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { model: { type: "string" } } });
const { test_cases, execution } = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8"));
const endpoint = URL.parse(process.env.INWITNESS_MCP_URL ?? "");
const loopback = endpoint && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
if (!endpoint || (endpoint.protocol !== "https:" && !(loopback && endpoint.protocol === "http:")) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !process.env.INWITNESS_MCP_BEARER_TOKEN) {
  console.error("Set INWITNESS_MCP_URL to an HTTPS or loopback HTTP endpoint and set INWITNESS_MCP_BEARER_TOKEN.");
  process.exit(1);
}

// Use the JavaScript entry for npm shims on Windows, so the prompt can stay on stdin.
const npmEntry = process.env.APPDATA && join(process.env.APPDATA, "npm", "node_modules", "@openai", "codex", "bin", "codex.js");
const codexJs = process.env.CODEX_JS || (npmEntry && existsSync(npmEntry) ? npmEntry : undefined);
const command = codexJs ? process.execPath : process.platform === "win32" ? "codex.exe" : "codex";
const workdir = mkdtempSync(join(tmpdir(), "inwitness-eval-"));
const config = [
  "--json", "--skip-git-repo-check", "--ignore-user-config",
  "-c", 'sandbox_mode="read-only"',
  "-c", 'shell_environment_policy.exclude=["INWITNESS_MCP_BEARER_TOKEN"]',
  "-c", `mcp_servers.inwitness.url=${JSON.stringify(endpoint.href)}`,
  "-c", 'mcp_servers.inwitness.bearer_token_env_var="INWITNESS_MCP_BEARER_TOKEN"',
  "-c", 'mcp_servers.inwitness.default_tools_approval_mode="approve"',
  "-c", "mcp_servers.inwitness.required=true",
  ...(options.model ? ["-m", options.model] : []),
];

function runTurn(prompt, thread) {
  const args = [...(codexJs ? [codexJs] : []), "exec", ...config, ...(thread ? ["resume", thread] : []), "-"];
  const run = spawnSync(command, args, {
    cwd: workdir, input: prompt, encoding: "utf8", timeout: 300_000, maxBuffer: 16 * 1024 * 1024,
  });
  const events = (run.stdout ?? "").split("\n").flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const completed = events.filter(({ type }) => type === "item.completed").map(({ item }) => item);
  return {
    ok: run.status === 0 && !run.error && events.some(({ type }) => type === "turn.completed"),
    thread: events.find(({ type }) => type === "thread.started")?.thread_id ?? thread,
    calls: completed.filter(({ type, server }) => type === "mcp_tool_call" && server === "inwitness"),
    reply: completed.filter(({ type }) => type === "agent_message").map(({ text }) => text).join("\n"),
  };
}

function agreementId(call) {
  const structured = call?.result?.structured_content;
  if (typeof structured?.agreement_id === "string") return structured.agreement_id;
  for (const part of call?.result?.content ?? []) {
    if (part.type !== "text") continue;
    try {
      const id = JSON.parse(part.text).agreement_id;
      if (typeof id === "string") return id;
    } catch { /* The tool can also return plain explanatory text. */ }
  }
}

const fired = (calls) => [...new Set(calls.map(({ tool }) => tool))];
const sameTools = (actual, expected) => actual.join(", ") === expected.join(", ");
const runs = new Map();
let passed = 0;
const cases = [
  ...test_cases.positive.map((test, index) => ({ ...test, id: `P${index + 1}` })),
  ...test_cases.negative.map((test, index) => ({ ...test, id: `N${index + 1}` })),
];
try {
  for (const test of cases) {
    const steps = execution[test.id];
    const previous = runs.get(steps?.resume);
    if (steps?.resume && !previous?.pass) {
      console.log(`${test.id} FAIL (requires a passing ${steps.resume})`);
      continue;
    }
    const expected = test.tools_triggered?.split(", ") ?? [];
    const first = runTurn(test.prompt, previous?.thread);
    let last = first;
    let confirmed = true;
    if (steps?.confirmation_prompt) {
      confirmed = first.ok && Boolean(first.thread) && sameTools(fired(first.calls), ["list_templates"]) &&
        first.calls.every(({ status }) => status === "completed") &&
        steps.confirmation_includes.every((text) => first.reply.includes(text));
      if (confirmed) last = runTurn(steps.confirmation_prompt, first.thread);
    }
    const calls = last === first ? first.calls : [...first.calls, ...last.calls];
    const actual = fired(calls);
    const sends = calls.filter(({ tool }) => tool === "send_from_template");
    const sentId = agreementId(sends[0]);
    const pass = first.ok && last.ok && confirmed && sameTools(actual, expected) &&
      calls.every(({ status }) => status === "completed") &&
      (!steps?.confirmation_prompt || (sends.length === 1 && sentId && last.thread)) &&
      (!previous || calls.every(({ arguments: args }) => args?.agreement_id === previous.sentId));
    runs.set(test.id, { thread: last.thread, sentId, pass });
    if (pass) passed++;
    // Keep tool arguments, receipts, token and raw CLI output out of the report.
    console.log(`${test.id} ${pass ? "PASS" : "FAIL"} (${actual.join(", ") || "no Inwitness tool"})`);
  }
} finally {
  rmdirSync(workdir);
}
console.log(`${passed}/${cases.length} routing cases passed.`);
process.exitCode = passed === cases.length ? 0 : 1;
