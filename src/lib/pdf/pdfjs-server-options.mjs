import { pathToFileURL } from "node:url";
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
    useWasm: false,
    // PDF.js dynamically imports the JavaScript decoders from this URL.
    wasmUrl: pathToFileURL(join(assets, "wasm") + "/").href,
  };
}
