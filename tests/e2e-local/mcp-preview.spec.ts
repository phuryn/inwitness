import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import type { McpDocumentRenderRow } from "../../src/lib/supabase/types";

const issuer = "https://clerk.preview.invalid";
const org = "org_preview";
const user = "user_creator";
const workspace = "8d558fa0-4218-4beb-a3bb-5ef2934d96b7";
const creator = "1b884981-922b-4bd0-9419-c7af73136a5b";
const title = "Mutual Confidentiality Agreement";
const source = `---
title: ${title}
roles:
  - { id: studio, label: Fernhill Studio }
  - { id: partner, label: North Shore Design }
  - { id: records, kind: copy, label: Records }
---
# Mutual Confidentiality Agreement

Effective on [Effective Date], Fernhill Studio and North Shore Design agree to
protect information exchanged while evaluating a potential design project.

## Confidential information

Confidential information includes design files, budgets, proposals, and
other material identified as confidential when shared.

## Use and disclosure

Each party may use the information to evaluate the project. Each may share
it with its staff and advisors who need it for that purpose and are subject
to a duty of confidentiality.

[[page-break]]

## Signatures

By signing below, each party agrees to the terms on the preceding page.

| Fernhill Studio | North Shore Design |
|---|---|
| [[signature role=partner id=partner-signature]] | [[signature role=studio id=studio-signature]] |
`;

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

test("shows who signs each column of the rendered PDF at phone and desktop widths", async ({ browser, request }, info) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "preview-key", alg: "RS256", use: "sig" };
  const printContext = await browser.newContext();
  const scratchDirectory = resolve(".next");
  await mkdir(scratchDirectory, { recursive: true });
  const appDirectory = await mkdtemp(join(scratchDirectory, "inwitness-preview-"));
  const appSource = resolve(process.env.MCP_PREVIEW_APP_SOURCE ?? ".");
  await Promise.all([
    ...["src", "design", "public", "package.json", "next.config.ts", "tsconfig.json"].map((name) =>
      cp(join(appSource, name), join(appDirectory, name), { recursive: true })),
    cp(resolve("node_modules"), join(appDirectory, "node_modules"), { recursive: true, verbatimSymlinks: true }),
  ]);
  const pdfObjects = new Map<string, Buffer>();
  const renders: McpDocumentRenderRow[] = [];
  const member = { id: creator };
  const organization = { id: workspace, timezone: "Europe/Warsaw", workspace_members: [member] };
  const serviceRequests: string[] = [];
  const services = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", fixtureOrigin);
    const { pathname, searchParams } = url;
    serviceRequests.push(`${req.method} ${pathname}`);
    const json = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    try {
      if (pathname === "/v1/jwks") return json({ keys: [jwk] });
      if (pathname === `/v1/organizations/${org}/memberships`) {
        return json({ data: [{
          object: "organization_membership", id: "orgmem_preview", role: "org:admin", public_user_data: { user_id: user },
          organization: { id: org, name: "Fernhill Studio" },
        }], total_count: 1 });
      }
      if (pathname === `/v1/organizations/${org}`) return json({ object: "organization", id: org, name: "Fernhill Studio", has_image: false });
      if (pathname === `/v1/users/${user}`) return json({
        object: "user", id: user, first_name: "Alex", last_name: "Morgan", primary_email_address_id: "idn_creator",
        email_addresses: [{ id: "idn_creator", email_address: "alex@example.test", verification: { status: "verified" }, linked_to: [] }],
      });
      if (pathname === "/rest/v1/workspaces") return json([organization]);
      if (pathname === "/rest/v1/workspace_members") return json(searchParams.get("select") === "id" ? [member] : member);
      if (pathname === "/rest/v1/rpc/register_mcp_document_render") {
        const { p_render: render, p_lifetime_seconds: seconds } = JSON.parse((await body(req)).toString());
        const row = { ...render, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + seconds * 1000).toISOString() };
        renders.push(row);
        return json(row);
      }
      if (pathname.startsWith("/rest/v1/rpc/")) return json(0);
      if (pathname === "/rest/v1/mcp_document_renders") return json(renders.filter((row) =>
        (["workspace_id", "creator_id", "id", "intent_hash"] as const).every((key) =>
          !searchParams.has(key) || searchParams.get(key) === "eq." + row[key])));
      if (pathname.startsWith("/rest/v1/")) return json([]);
      if (pathname === "/forms/chromium/convert/html") {
        const requestBody = new Response(new Uint8Array(await body(req)), { headers: { "content-type": req.headers["content-type"]! } });
        const files = (await requestBody.formData()).getAll("files") as File[];
        const print = await printContext.newPage();
        try {
          await print.route("**/*", async (route) => {
            const file = files.find(({ name }) => new URL(route.request().url()).pathname === "/" + name);
            if (file) await route.fulfill({ contentType: file.type, body: Buffer.from(await file.arrayBuffer()) });
            else await route.abort();
          });
          await print.goto("http://print.preview.invalid/index.html");
          const bytes = await print.pdf({ preferCSSPageSize: true, printBackground: true, tagged: false });
          return res.writeHead(200, { "content-type": "application/pdf" }).end(bytes);
        } finally {
          await print.close();
        }
      }
      const signed = "/storage/v1/object/sign/";
      if (pathname.startsWith(signed)) {
        if (req.method === "POST") return json({ signedURL: pathname.replace("/storage/v1", "") + "?token=local-fixture" });
        const bytes = pdfObjects.get(pathname.slice(signed.length));
        if (bytes) return res.writeHead(200, { "content-type": "application/pdf" }).end(bytes);
      }
      const object = "/storage/v1/object/";
      if (pathname.startsWith(object) && req.method === "POST") {
        pdfObjects.set(pathname.slice(object.length), await body(req));
        return json({ Key: pathname.slice(object.length) });
      }
      throw new Error(`Unhandled local fixture request ${req.method} ${pathname}`);
    } catch (error) {
      serviceRequests.push(String(error));
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>((ready) => services.listen(0, "127.0.0.1", ready));
  const fixtureOrigin = "http://127.0.0.1:" + (services.address() as AddressInfo).port;
  const origin = "http://localhost:3086";
  const fetchFixture = join(appDirectory, "local-fetch.mjs");
  await writeFile(fetchFixture, `
const fetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "api.clerk.com" || url.hostname === "clerk.preview.invalid") {
    const local = new URL(url.pathname + url.search, ${JSON.stringify(fixtureOrigin)});
    return fetch(input instanceof Request ? new Request(local, input) : local, init);
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error("Non-local fetch during preview test: " + url.origin);
  }
  return fetch(input, init);
};`);
  const child = spawn(process.execPath, [
    "--import", pathToFileURL(fetchFixture).href,
    join(appDirectory, "node_modules/next/dist/bin/next"), "dev", "--hostname", "localhost", "--port", "3086",
  ], {
    cwd: appDirectory, windowsHide: true,
    env: {
      NODE_ENV: "development", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: appDirectory, TMP: appDirectory,
      NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED: "1",
      APP_BASE_URL: origin, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_" + Buffer.from("clerk.preview.invalid$").toString("base64"),
      CLERK_SECRET_KEY: "sk_test_local_preview_fixture", CLERK_API_URL: fixtureOrigin,
      CLERK_JWT_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
      SUPABASE_URL: fixtureOrigin, SUPABASE_SECRET_KEY: "local-preview-fixture",
      GOTENBERG_URL: process.env.AGREEMENT_RENDER_GOTENBERG_URL ?? fixtureOrigin,
      GOTENBERG_USERNAME: "fixture", GOTENBERG_PASSWORD: "fixture",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => { serverOutput += chunk.toString(); });
  }
  function token(typ: string, claims: object) {
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const header = { kid: jwk.kid, typ, alg: "RS256", ...(typ === "JWT" && { cat: "cl_B7d4PD111AAA" }) };
    const message = encode(header) + "." + encode({
      iss: issuer, sub: user, iat: now, nbf: now - 60, exp: now + 1200, ...claims,
    });
    return message + "." + sign("RSA-SHA256", Buffer.from(message), privateKey).toString("base64url");
  }
  try {
    await expect.poll(() => serverOutput, { timeout: 40_000 }).toContain("Ready in");
    const reply = await request.post(origin + "/mcp", {
      headers: {
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + token("at+jwt", { aud: origin + "/mcp", org_id: org, scope: "user:org:read" }),
      },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "render_document", arguments: { source } } },
    });
    expect(reply.ok(), [await reply.text(), ...serviceRequests].join("\n")).toBe(true);
    const result = await reply.json();
    const report = result.result?.structuredContent;
    expect(report, [result.result?.content?.[0]?.text ?? JSON.stringify(result.error ?? ""), ...serviceRequests].join("\n")).toBeDefined();
    expect(report).toMatchObject({
      page_count: 2, preview_url: expect.stringMatching(/^http:\/\/localhost:3086\/agreements\/previews\//),
    });
    expect(report.sender).toEqual({ name: "Alex Morgan", email: "alex@example.test" });
    const storedPdf = await PDFDocument.load(pdfObjects.values().next().value!);
    const { width: pageWidth, height: pageHeight } = storedPdf.getPage(1).getSize();
    const screenshotStyle = { animations: "disabled", style: "nextjs-portal { display: none; }" } as const;

    for (const { width, height, colorScheme, capture } of [
      { width: 390, height: 844, colorScheme: "light", capture: true },
      { width: 1280, height: 900, colorScheme: "dark", capture: true },
      { width: 390, height: 844, colorScheme: "dark", capture: false },
      { width: 1280, height: 900, colorScheme: "light", capture: false },
    ] as const) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme });
      await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await context.addCookies([
        { name: "__session", value: token("JWT", { sid: "sess_preview", org_id: org, org_role: "org:admin", azp: origin }), url: origin },
        { name: "__client_uat", value: String(Math.floor(Date.now() / 1000) - 60), url: origin },
        { name: "__clerk_db_jwt", value: "local-development-browser", url: origin },
      ]);
      const page = await context.newPage();
      const pdfStatuses: number[] = [];
      page.on("response", (response) => {
        if (response.url().endsWith("/pdf")) pdfStatuses.push(response.status());
      });
      await page.goto(report.preview_url, { timeout: 35_000 });
      await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await expect(page.getByText("Preview expires", { exact: false })).toBeVisible();
      await expect(page.getByText("Possible unfilled placeholder", { exact: false })).toBeVisible();
      async function expectRenderedPage(number: number) {
        const pdfPage = page.getByRole("img", { name: `PDF page ${number}` });
        await expect(pdfPage).toHaveAttribute("data-pdf-status", "ready");
        const canvas = pdfPage.locator("canvas");
        await expect(canvas).toBeVisible();
        await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
          const pixels = element.getContext("2d")?.getImageData(0, 0, element.width, element.height).data;
          return pixels?.some((pixel, index) => index % 4 === 3 && pixel === 255);
        })).toBe(true);
        await expect(page.getByText("Loading PDF page…")).toHaveCount(0);
      }
      await expectRenderedPage(1);
      expect(pdfStatuses).toContain(200);
      expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(width);
      await expect(page.locator(".hb-placed-field-readonly")).toHaveCount(0);
      const screenshotPrefix = join(info.project.outputDir, `${width}-${colorScheme}`);
      if (capture) await page.screenshot({ path: `${screenshotPrefix}.png`, ...screenshotStyle });
      await page.getByRole("button", { name: "Next page" }).click();
      await expectRenderedPage(2);
      const signaturePage = page.getByRole("img", { name: "PDF page 2" });
      const stage = page.locator(".hb-pdf-stage").filter({ has: signaturePage });
      const boxes = stage.locator(".hb-placed-field-readonly");
      await expect(boxes).toHaveCount(2);
      const left = boxes.filter({ hasText: "North Shore Design" });
      const right = boxes.filter({ hasText: "Fernhill Studio" });
      await expect(left).toHaveAttribute("data-signer", "2");
      await expect(right).toHaveAttribute("data-signer", "1");
      const rightEdge = await right.evaluate((box) => getComputedStyle(box).borderTopColor);
      await expect(left).not.toHaveCSS("border-top-color", rightEdge);
      expect((await left.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
      const canvas = (await signaturePage.locator("canvas").boundingBox())!;
      const scale = canvas.width / pageWidth;
      for (const [box, signerId] of [[left, "partner"], [right, "studio"]] as const) {
        await expect(box).toHaveCSS("pointer-events", "none");
        await expect(box).toHaveJSProperty("tabIndex", -1);
        const { rect } = renders[0].fields.find((field) => field.signerId === signerId)!;
        const position = (await box.boundingBox())!;
        expect(Math.abs(position.x - canvas.x - rect.x * scale)).toBeLessThan(1);
        expect(Math.abs(position.y - canvas.y - (pageHeight - rect.y - rect.height) * scale)).toBeLessThan(1);
        expect(Math.abs(position.width - rect.width * scale)).toBeLessThan(1);
        expect(Math.abs(position.height - rect.height * scale)).toBeLessThan(1);
      }
      await expect(page.getByText("Signature · Page 2 · Required", { exact: true })).toHaveCount(2);
      expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(width);
      if (capture) await page.screenshot({ path: `${screenshotPrefix}-page-2.png`, fullPage: width === 390, ...screenshotStyle });
      await context.close();
    }
  } catch (error) {
    await info.attach("local-server", { body: serverOutput, contentType: "text/plain" });
    throw error;
  } finally {
    child.kill();
    services.closeAllConnections();
    services.close();
    await printContext.close();
    await rm(appDirectory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
});
