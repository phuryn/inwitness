import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e-local",
  outputDir: "./test-results/mcp-preview",
  reporter: "line",
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
});
