import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeSealTestIdentity, startSealTestTsa } from "../fixtures/seal-test-ca.mjs";

const [{ env, publicCertificate }, tsa] = await Promise.all([makeSealTestIdentity(), startSealTestTsa()]);
const artifacts = process.env.P2S3_ARTIFACTS;
if (artifacts) {
  await mkdir(artifacts, { recursive: true });
  await Promise.all([
    writeFile(join(artifacts, "browser-seal-public.pem"), publicCertificate),
    writeFile(join(artifacts, "browser-tsa-root.pem"), tsa.rootCertificate),
  ]);
}
const web = spawn(process.execPath, ["./node_modules/next/dist/bin/next", "start", "--hostname", "localhost", "--port", "3000"], {
  env: { ...process.env, ...env, SEAL_TSA_URLS: tsa.url },
  stdio: "inherit",
  windowsHide: true,
});
process.once("SIGTERM", () => web.kill("SIGTERM"));
process.once("SIGINT", () => web.kill("SIGINT"));
web.on("error", async (error) => {
  console.error(error.message);
  await tsa.close();
  process.exitCode = 1;
});
web.once("exit", async (code) => {
  await tsa.close();
  process.exitCode = code ?? 1;
});
