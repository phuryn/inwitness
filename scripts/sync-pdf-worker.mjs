import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pdfjs = path.join(root, "node_modules", "pdfjs-dist");
const { version } = JSON.parse(fs.readFileSync(path.join(pdfjs, "package.json"), "utf8"));
const src = path.join(pdfjs, "legacy", "build", "pdf.worker.min.mjs");
const compatibility = path.join(root, "src", "lib", "pdf", "pdfjs-compat.mjs");
const workerRoot = path.join(root, "public", "pdf-worker");
const dest = path.join(workerRoot, version, "pdf.worker.min.mjs");

fs.mkdirSync(path.dirname(dest), { recursive: true });
// The worker runs in its own global. Keep the upstream module intact after the shim.
fs.writeFileSync(dest, Buffer.concat([fs.readFileSync(compatibility), fs.readFileSync(src)]));

for (const directory of ["cmaps", "standard_fonts", "wasm"]) {
  const source = path.join(pdfjs, directory);
  const target = path.join(workerRoot, version, directory);
  fs.mkdirSync(target, { recursive: true });
  for (const file of fs.readdirSync(source)) {
    if (directory === "wasm" && !/^(?:jbig2|openjpeg)_nowasm_fallback\.js$|^LICENSE_(?:PDFJS_)?(?:JBIG2|OPENJPEG)$/.test(file)) continue;
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
}

const licenseSrc = path.join(pdfjs, "LICENSE");
const licenseDest = path.join(workerRoot, "LICENSE");
fs.copyFileSync(licenseSrc, licenseDest);

const noticeSrc = path.join(pdfjs, "NOTICE");
const noticeDest = path.join(workerRoot, "NOTICE");
if (fs.existsSync(noticeSrc)) {
  fs.copyFileSync(noticeSrc, noticeDest);
} else if (fs.existsSync(noticeDest)) {
  fs.unlinkSync(noticeDest);
}

console.log(`Copied PDF.js worker (${fs.statSync(dest).size} bytes) to ${dest} and Apache-2.0 LICENSE to ${licenseDest}`);
