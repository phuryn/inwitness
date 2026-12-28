import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** The options every PDF.js reader on the server shares. Its data files come from the installed package. */
export function pdfJsServerOptions() {
  const require = createRequire(join(process.cwd(), "package.json"));
  const assets = dirname(require.resolve("pdfjs-dist/package.json"));
  return {
    useSystemFonts: false,
    useWorkerFetch: false,
    cMapUrl: join(assets, "cmaps") + "/",
    standardFontDataUrl: join(assets, "standard_fonts") + "/",
    wasmUrl: join(assets, "wasm") + "/",
  };
}
