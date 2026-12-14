// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import sharp from "sharp";
import { expect, it } from "vitest";
import { en } from "@/i18n/en";
import { MCP_PATH } from "@/lib/mcp/metadata";
import { listTools } from "@/lib/mcp/tools";

const root = new URL("../chatgpt-plugin/", import.meta.url);
const source = (file: string) => readFileSync(new URL(file, root), "utf8");
const manifest = JSON.parse(source("plugin.json"));
const listing = manifest.extensions["com.openai"];
const served = listTools().map(({ name }) => name).sort();
const submittedTools = ["get_agreement", "list_recent_agreements", "list_templates", "send_from_template"];

it("packages exactly the folder contents, byte for byte", () => {
  const zip = unzipSync(readFileSync(new URL("../chatgpt-plugin.zip", root)));
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(fileURLToPath(root), join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
  expect(Object.keys(zip).sort()).toEqual(files);
  for (const file of files) {
    expect(Buffer.from(zip[file]).equals(readFileSync(new URL(file, root))), file).toBe(true);
  }
});

it("declares the permanent OAuth endpoint and the publisher named by the legal pages", () => {
  expect(JSON.parse(source("mcp.json")).mcpServers).toEqual({ inwitness: {
    type: "streamable-http", url: "https://inwitness.app" + MCP_PATH,
    extensions: { "com.openai": { auth: {
      type: "oauth", client: { mode: "cimd" },
      authorizationUrl: "https://clerk.inwitness.app/oauth/authorize",
      tokenUrl: "https://clerk.inwitness.app/oauth/token",
    } } },
  } });
  expect(manifest.author.name).toBe("HURYN Sp. z o.o.");
  expect(listing.interface.developerName).toBe(manifest.author.name);
  expect(en["privacy.controller"]).toContain(manifest.author.name);
  expect(en["terms.intro"]).toContain(manifest.author.name);
});

it.each([["composerIcon", 512], ["logo", 1024]] as const)("ships a square %s raster at %i px", async (field, size) => {
  const image = await sharp(readFileSync(new URL(listing.interface[field], root))).metadata();
  expect(image).toMatchObject({ format: "png", width: size, height: size });
});

it("keeps the four submitted tools in the routing cases while OpenAI reviews version 1.0.0", () => {
  // OpenAI is reviewing version 1.0.0, so its frozen package and routing cases cover the original four tools.
  const { test_cases, execution } = JSON.parse(readFileSync(new URL("../evals/chatgpt-plugin/cases.json", import.meta.url), "utf8"));
  expect(listing.review.test_cases).toEqual(test_cases);
  expect(test_cases.positive).toHaveLength(5);
  expect(test_cases.negative).toHaveLength(3);
  const named = new Set<string>();
  for (const entry of test_cases.positive) {
    expect(entry.prompt).toContain("Inwitness");
    for (const name of entry.tools_triggered.split(", ")) named.add(name);
  }
  expect([...named].sort()).toEqual(submittedTools);
  expect(execution.P5.resume).toBe("P4");
});

it("serves the four submitted tools and the Markdown authoring tools", () => {
  expect(served).toEqual([...submittedTools, "render_document", "send_document", "save_template", "get_template_source"].sort());
});

it("names exactly the submitted tools in the agreement skill", () => {
  const skills = readdirSync(new URL("skills/", root));
  expect(skills).toEqual(["agreements"]);
  const body = source("skills/agreements/SKILL.md");
  const names = new Set(body.match(/\b[a-z]+(?:_[a-z]+)+\b/g));
  expect([...names].sort()).toEqual(submittedTools);
});
