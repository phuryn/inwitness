// Runs the integration suite against the development database.
// Loads DEV_DB_URL from the operator file (never committed) into this process only, and never prints it.
// Usage: npm run test:integration:dev [-- <vitest args>]
// Pass credentials in the environment or set INWITNESS_DEV_DB_ENV to an operator file.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertDevIntegrationTarget } from "./target-pins.mjs";

export { assertDevIntegrationTarget };

export function loadDevDbOperatorEnv() {
  const file = process.env.INWITNESS_DEV_DB_ENV;
  if (file) {
    if (!fs.existsSync(file)) {
      console.error("INWITNESS_DEV_DB_ENV must point to an existing operator env file.");
      process.exit(2);
    }
    process.loadEnvFile(file);
  }
  const localEnv = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(localEnv)) process.loadEnvFile(localEnv);
  try {
    assertDevIntegrationTarget(process.env, { requireDbUrl: true });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const caFile = process.env.SUPABASE_CA_FILE;
  if (!caFile || !fs.existsSync(caFile)) {
    console.error("SUPABASE_CA_FILE must point to the Supabase root CA certificate.");
    process.exit(2);
  }
}

if (import.meta.main) {
  loadDevDbOperatorEnv();
  const r = spawnSync(
    "npx",
    ["vitest", "run", "--config", "vitest.integration.config.mts", ...process.argv.slice(2)],
    { stdio: "inherit", shell: process.platform === "win32" }
  );
  process.exit(r.status ?? 1);
}
