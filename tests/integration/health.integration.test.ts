import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { makeSealTestIdentity } from "../fixtures/seal-test-ca.mjs";
import { assertHealthIntegrationTarget } from "../../scripts/target-pins.mjs";
import { connectDevDb, loadTestEnvOnce } from "./db-client";

let mode: "ready" | "hung" = "ready";
let probes = 0;
const converter = createServer((request, response) => {
  if (request.method !== "HEAD" || request.url !== "/health") {
    response.writeHead(404).end();
    return;
  }
  probes += 1;
  if (mode === "ready") response.writeHead(200, { "x-private-diagnostic": "fixture upstream detail" }).end();
});

beforeAll(async () => {
  loadTestEnvOnce();
  assertHealthIntegrationTarget(process.env);
  const { env } = await makeSealTestIdentity();
  await once(converter.listen(0, "127.0.0.1"), "listening");
  const address = converter.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback port.");
  for (const [name, value] of Object.entries({
    ...env, GOTENBERG_URL: `http://127.0.0.1:${address.port}`,
    GOTENBERG_USERNAME: "fixture-user", GOTENBERG_PASSWORD: "fixture-password",
  })) vi.stubEnv(name, value);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (!converter.listening) return;
  const closed = once(converter, "close");
  converter.close();
  converter.closeAllConnections();
  await closed;
});

it.each(["ready", "hung"] as const)("reports private storage and a %s converter over real HTTP", async (state) => {
  vi.resetModules();
  const { GET: health } = await import("@/app/health/route");
  mode = state;
  const before = probes;
  const start = performance.now();
  const response = await health();
  expect(probes).toBe(before + 1);
  expect(performance.now() - start).toBeLessThan(4_000);
  const ok = state === "ready";
  expect(response.status).toBe(ok ? 200 : 503);
  expect(response.headers.get("x-private-diagnostic")).toBeNull();
  expect(await response.json()).toStrictEqual({
    ok, database: { ok: true }, email: { ok: true, oldestDueAgeSeconds: null }, seal: { ok: true },
    storage: { ok: true }, conversion: { ok },
  });
});

it("reports overdue completion mail awaiting a certificate in a paused workspace", async () => {
  const db = await connectDevDb();
  const workspace = randomUUID();
  const clerkSuffix = workspace.replaceAll("-", "");
  const fileHash = "a".repeat(64);
  const now = Date.now();
  const age = 20 * 60;
  let committed = false;
  try {
    await db.query("begin");
    await db.query("insert into public.workspaces (id, clerk_org_id) values ($1,$2)", [workspace, `org_health${clerkSuffix}`]);
    const { rows: [{ id: sender }] } = await db.query<{ id: string }>(
      "select id from public.ensure_workspace_member($1,$2)", [workspace, `user_health${clerkSuffix}`]);
    const { rows: [{ id: document }] } = await db.query<{ id: string }>(`insert into public.documents
      (workspace_id, uploaded_by, file_name, page_count, byte_size, sha256)
      values ($1,$2,'Fixture.pdf',1,1,$3) returning id`, [workspace, sender, fileHash]);
    const { rows: [{ id: agreement }] } = await db.query<{ id: string }>(`insert into public.agreements
      (workspace_id, sender_id, document_id, title, subject, message, status, sent_at)
      values ($1,$2,$3,'Fixture','','','waiting',now()) returning id`, [workspace, sender, document]);
    const scope = [workspace, agreement];
    await db.query(`insert into public.agreement_signers
      (workspace_id, agreement_id, id, name, email, position, color_slot, signed_at, adopted_style)
      values ($1,$2,'signer','Test Signer','signer@example.test',1,1,now(),'script')`, scope);
    await db.query(`insert into public.agreement_copy_recipients (workspace_id, agreement_id, id, position, name, email)
      values ($1,$2,'copy',1,'Test Copy','copy@example.test')`, scope);
    const { rows: [{ id: intent }] } = await db.query<{ id: string }>(`insert into public.agreement_events
      (workspace_id, agreement_id, kind, signer_id, actor_method)
      values ($1,$2,'signed','signer','email_link') returning id`, scope);
    await db.query(`update public.agreements set completion_started_at = now(), completion_event_id = $3,
      finish_download_token_hash = $4 where workspace_id = $1 and id = $2`,
    [...scope, intent, randomBytes(32).toString("hex")]);
    await db.query("select public.finalize_agreement($1,$2,$3,1,null,null,true)", [...scope, fileHash]);
    await db.query("select public.pause_workspace_sending($1,'Health fixture')", [workspace]);
    await db.query(`update public.email_outbox set next_at = $3::timestamptz -
      case when copy_recipient_id is null then interval '0' else interval '5 minutes' end
      where workspace_id = $1 and agreement_id = $2 and kind = 'completion'`, [...scope, new Date(now - age * 1000)]);
    await db.query("commit");
    committed = true;

    mode = "ready";
    vi.resetModules();
    const { GET: health } = await import("@/app/health/route");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const response = await health();
      expect(response.status).toBe(503);
      const { email } = await response.json();
      expect(email).toStrictEqual({ ok: false, oldestDueAgeSeconds: age });
    } finally { clock.mockRestore(); }
  } finally {
    try {
      if (committed) {
        await db.query("delete from public.agreements where workspace_id = $1", [workspace]);
        await db.query("delete from public.workspaces where id = $1", [workspace]);
      } else {
        await db.query("rollback");
      }
    } finally { await db.end(); }
  }
});
