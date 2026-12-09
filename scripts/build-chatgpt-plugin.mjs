import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import yazl from "yazl";

const root = new URL("../chatgpt-plugin/", import.meta.url);
const zip = new yazl.ZipFile();
const archive = Array.fromAsync(zip.outputStream);
const entries = await readdir(root, { recursive: true, withFileTypes: true });
const files = entries.filter((entry) => entry.isFile())
  .map((entry) => relativePath(entry.parentPath, entry.name)).sort();

for (const file of files) {
  zip.addBuffer(await readFile(new URL(file, root)), file, {
    mtime: new Date(2026, 0, 1),
    forceDosTimestamp: true,
  });
}
zip.end();
await writeFile(new URL("../chatgpt-plugin.zip", import.meta.url), Buffer.concat(await archive));

function relativePath(parent, name) {
  return relative(fileURLToPath(root), join(parent, name)).split(sep).join("/");
}
