import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Browser, type BrowserContext, type TestInfo } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import type { McpDocumentRenderRow } from "../../src/lib/supabase/types";

const issuer = "https://clerk.preview.invalid";
const org = "org_preview";
const user = "user_creator";
export const workspace = "8d558fa0-4218-4beb-a3bb-5ef2934d96b7";
export const creator = "1b884981-922b-4bd0-9419-c7af73136a5b";
export const folderId = "30fa6cf3-8de1-4601-91c3-513cdff671a0";
export const pdfTemplateId = "3a0c6a9c-b7ef-4978-b1b4-9a9b8cb5c650";

type LocalPreviewApp = {
  origin: string;
  session: (context: BrowserContext) => Promise<void>;
  authorization: string;
  pdfObjects: Map<string, Buffer>;
  renders: McpDocumentRenderRow[];
  serviceRequests: string[];
  drafts: Array<{ id: string; document_id: string; source_template_id: string; folder_id: string }>;
};

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function withLocalPreviewApp(
  browser: Browser, info: TestInfo, run: (app: LocalPreviewApp) => Promise<void>,
  options: { rendererUrl?: string; webTemplates?: boolean; fixturePage?: string } = {},
) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "preview-key", alg: "RS256", use: "sig" };
  const printContext = await browser.newContext();
  const scratchDirectory = resolve(".next");
  await mkdir(scratchDirectory, { recursive: true });
  const appDirectory = await mkdtemp(join(scratchDirectory, "inwitness-preview-"));
  if (dirname(appDirectory) !== scratchDirectory) throw new Error("Preview copy must stay within the local build directory");
  const appSource = resolve(process.env.MCP_PREVIEW_APP_SOURCE ?? ".");
  const dependencies = await realpath(resolve("node_modules"));
  await Promise.all([
    ...["src", "design", "public", "package.json", "next.config.ts", "tsconfig.json"].map((name) =>
      cp(join(appSource, name), join(appDirectory, name), { recursive: true })),
    cp(dependencies, join(appDirectory, "node_modules"), { recursive: true, verbatimSymlinks: true }),
  ]);
  if (options.fixturePage) {
    const pageDirectory = join(appDirectory, "src/app/sign/reach-fixture");
    await mkdir(pageDirectory, { recursive: true });
    await cp(options.fixturePage, join(pageDirectory, "page.tsx"));
    await writeFile(join(pageDirectory, "layout.tsx"), 'export { ClerkNonceProvider as default } from "@/components/auth/ClerkNonceProvider";\n');
  }
  if (options.webTemplates) {
    const seedPath = join(appDirectory, "src/app/local-preview-fixture");
    await mkdir(seedPath);
    await writeFile(join(seedPath, "route.ts"), `
import { verifySession } from "@/lib/auth/session";
import { saveTemplate, saveTemplateInput } from "@/lib/mcp/markdown-templates";

export async function POST(request: Request) {
  const auth = await verifySession();
  if (auth.kind !== "active") return new Response(null, { status: 404 });
  return Response.json(await saveTemplate(auth, saveTemplateInput.parse(await request.json())));
}
`);
    // The fake issuer supplies signed sessions to the real server guards. The
    // local browser has no Clerk frontend service to signal that hydration finished.
    const bridgePath = join(appDirectory, "src/components/auth/MemberDataBridge.tsx");
    const bridge = await readFile(bridgePath, "utf8");
    const clientAuthImport = 'import { useAuth } from "@clerk/nextjs";';
    if (!bridge.includes(clientAuthImport)) throw new Error("Missing browser auth seam in MemberDataBridge");
    await writeFile(bridgePath, bridge.replace(clientAuthImport, "const useAuth = () => ({ isLoaded: true, isSignedIn: true });"));
  }

  const pdfObjects = new Map<string, Buffer>();
  const renders: McpDocumentRenderRow[] = [];
  type DbRecord = Record<string, unknown>;
  const drafts: LocalPreviewApp["drafts"] = [];
  const versions: DbRecord[] = [];
  const documents: DbRecord[] = [];
  const signers: DbRecord[] = [];
  const copies: DbRecord[] = [];
  const fields: DbRecord[] = [];
  const pdfTemplate = await PDFDocument.create();
  pdfTemplate.addPage().drawText("Statement of work", { x: 70, y: 740 });
  const pdfTemplateBytes = Buffer.from(await pdfTemplate.save());
  pdfObjects.set(`agreement-documents/${workspace}/library/${pdfTemplateId}/frozen.pdf`, pdfTemplateBytes);
  const templateDefaults = { workspace_id: workspace, author_id: creator, author_name: "Alex Morgan", editor_name: "Alex Morgan",
    revision: 1, created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", used_count: 0,
    last_used_at: null, folder_id: null, save_folder_id: null };
  const templates: DbRecord[] = [{ ...templateDefaults, id: pdfTemplateId, format: "pdf", language: "English",
    name: "Statement of work", file_name: "statement-of-work.pdf", byte_size: pdfTemplateBytes.length,
    definition: { roles: [{ id: "client", kind: "signer", label: "Client" }],
      signInOrder: false, values: [], fields: [{ id: "client-signature", signerId: "client", type: "signature",
        required: true, rect: { page: 1, x: 70, y: 120, width: 180, height: 28 } }] } }];
  const tables: Record<string, DbRecord[]> = {
    templates, markdown_template_versions: versions, documents, agreements: drafts,
    agreement_signers: signers, agreement_copy_recipients: copies, agreement_fields: fields,
    folders: [{ workspace_id: workspace, id: folderId, parent_id: null, name: "Client projects", updated_at: templateDefaults.updated_at }],
  };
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
      if (pathname === "/rest/v1/rpc/save_markdown_template_version") {
        const args = JSON.parse((await body(req)).toString());
        const template = { ...templateDefaults, id: randomUUID(), format: "markdown", language: null,
          name: args.p_name, definition: args.p_definition, updated_at: new Date().toISOString() };
        templates.unshift(template);
        const version = { template_id: template.id, workspace_id: workspace, version: 1, name: template.name,
          source: args.p_source, definition: template.definition, warnings: args.p_warnings, created_at: template.updated_at };
        versions.push(version);
        return json(version);
      }
      if (pathname === "/rest/v1/rpc/start_markdown_template_agreement") {
        const args = JSON.parse((await body(req)).toString());
        const input = args.p_draft;
        const template = templates.find(({ id, revision }) => id === args.p_template_id && revision === args.p_template_version);
        if (!template || args.p_workspace_id !== workspace || args.p_member_id !== creator) {
          throw new Error("Missing template provenance or workspace actor");
        }
        const row = { ...input, id: randomUUID(), status: "draft", workspace_id: workspace, sender_id: creator,
          folder_id: args.p_folder_id, source_template_id: template.id, revision: 1, sender_values: [],
          created_at: new Date().toISOString(), is_sample: false };
        const parent = { workspace_id: workspace, agreement_id: row.id };
        drafts.push(row);
        documents.push({ ...args.p_document, id: row.document_id, workspace_id: workspace, uploaded_by: creator });
        signers.push(...input.signers.map((signer: DbRecord) => ({ ...signer, ...parent, member_id: null, identity_version: 0 })));
        copies.push(...input.copy_recipients.map((copy: DbRecord) => ({ ...copy, ...parent })));
        fields.push(...input.fields.map((field: DbRecord) => ({ ...field, ...parent })));
        return json(row);
      }
      if (pathname === "/rest/v1/rpc/read_agreement_events") return json({ events: [], member_keys: {} });
      if (pathname.startsWith("/rest/v1/rpc/")) return json(0);
      if (pathname.startsWith("/rest/v1/")) {
        const records = pathname.endsWith("/mcp_document_renders") ? renders : tables[pathname.split("/").at(-1)!] ?? [];
        const rows = records.filter((row) => [...searchParams].every(([key, filter]) => {
          if (filter.startsWith("eq.")) return String(Reflect.get(row, key)) === filter.slice(3);
          if (filter.startsWith("gt.")) return String(Reflect.get(row, key)) > filter.slice(3);
          return true;
        }));
        return json(req.headers.accept === "application/vnd.pgrst.object+json" ? rows[0] : rows);
      }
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
      if (pathname === "/storage/v1/object/copy") {
        const { bucketId, sourceKey, destinationKey } = JSON.parse((await body(req)).toString());
        const bytes = pdfObjects.get(`${bucketId}/${sourceKey}`);
        if (!bytes) throw new Error(`Missing PDF ${sourceKey}`);
        pdfObjects.set(`${bucketId}/${destinationKey}`, bytes);
        return json({ Key: destinationKey });
      }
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
      GOTENBERG_URL: options.rendererUrl ?? fixtureOrigin,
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
  const session = async (context: BrowserContext) => {
    await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addCookies([
      { name: "__session", value: token("JWT", { sid: "sess_preview", org_id: org, org_role: "org:admin", azp: origin }), url: origin },
      { name: "__client_uat", value: String(Math.floor(Date.now() / 1000) - 60), url: origin },
      { name: "__clerk_db_jwt", value: "local-development-browser", url: origin },
    ]);
  };
  try {
    await expect.poll(() => serverOutput, { timeout: 40_000 }).toContain("Ready in");
    await run({ origin, session, pdfObjects, renders, serviceRequests, drafts,
      authorization: "Bearer " + token("at+jwt", { aud: origin + "/mcp", org_id: org, scope: "user:org:read" }) });
  } catch (error) {
    await info.attach("local-server", { body: serverOutput, contentType: "text/plain" });
    await info.attach("fixture-requests", { body: serviceRequests.join("\n"), contentType: "text/plain" });
    throw error;
  } finally {
    child.kill();
    services.closeAllConnections();
    services.close();
    await printContext.close();
    await rm(appDirectory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}
