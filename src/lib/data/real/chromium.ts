import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { toPrintHtml } from "@/lib/agreement-markdown/print";
import { getServerEnv } from "@/lib/env";
import { postGotenberg } from "./gotenberg";

const fontNames = ["InwitnessSerif-UI.woff2", "InwitnessSans-UI.woff2"];
let fonts: Promise<Blob[]> | undefined;

function printFonts() {
  fonts ??= Promise.all(fontNames.map(async (name) =>
    new Blob([await readFile(join(process.cwd(), "src/fonts", name))], { type: "font/woff2" }),
  )).catch((error: unknown) => {
    fonts = undefined;
    throw error;
  });
  return fonts;
}

export async function renderChromium({ html, css, stylesheetName }: Pick<
  ReturnType<typeof toPrintHtml>, "html" | "css" | "stylesheetName"
>) {
  const { GOTENBERG_URL: url, GOTENBERG_USERNAME: username, GOTENBERG_PASSWORD: password } = getServerEnv();
  if (!url) throw new Error("Chromium conversion is unavailable.");

  const body = new FormData();
  body.append("files", new Blob([html], { type: "text/html" }), "index.html");
  body.append("files", new Blob([css], { type: "text/css" }), stylesheetName);
  (await printFonts()).forEach((font, index) => body.append("files", font, fontNames[index]));
  body.append("preferCssPageSize", "true");
  body.append("printBackground", "true");
  body.append("generateTaggedPdf", "false");
  return postGotenberg(url, "forms/chromium/convert/html", body, {
    timeoutMs: 20_000,
    failureMessage: "Chromium conversion failed.",
    credentials: username && password ? [username, password] : undefined,
  });
}
