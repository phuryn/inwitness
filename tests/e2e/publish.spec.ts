import { expect, test } from "@playwright/test";

test("the built site serves readiness and health and refuses an anonymous drain", async ({ request }) => {
  const ready = await request.get("/ready");
  expect(ready.status()).toBe(200);
  expect(ready.headers()["cache-control"]).toContain("no-store");
  expect(await ready.json()).toStrictEqual({ ok: true });

  const health = await request.get("/health");
  expect(health.status()).toBe(503);
  expect(health.headers()["cache-control"]).toContain("no-store");
  expect(await health.json()).toMatchObject({
    ok: false, database: { ok: true }, email: { ok: true }, seal: { ok: true }, storage: { ok: true }, conversion: { ok: false },
  });

  const drain = await request.post("/api/internal/drain-email", {
    headers: { authorization: "Bearer invalid-local-test-value" },
  });
  expect(drain.status()).toBe(404);
  expect(drain.headers()["cache-control"]).toContain("no-store");
  expect(await drain.text()).toBe("");
});
