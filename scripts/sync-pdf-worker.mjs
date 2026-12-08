import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pdfjs = path.join(root, "node_modules", "pdfjs-dist");
const { version } = JSON.parse(fs.readFileSync(path.join(pdfjs, "package.json"), "utf8"));
const src = path.join(pdfjs, "build", "pdf.worker.min.mjs");
const workerRoot = path.join(root, "public", "pdf-worker");
const dest = path.join(workerRoot, version, "pdf.worker.min.mjs");

fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(src, dest);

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
