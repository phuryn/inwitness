import { defineConfig } from "@playwright/test";
import { e2eDrainBearer, e2eScheduleBearer, e2eSigningLinkSecret, e2eWebhookSecret } from "./tests/e2e/schedule-fixtures";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 150_000,
  reporter: "line",
  globalSetup: "./tests/e2e/setup.ts",
  projects: [
    { name: "390-light", use: { viewport: { width: 390, height: 844 }, colorScheme: "light" } },
    { name: "1280-dark", use: { viewport: { width: 1280, height: 900 }, colorScheme: "dark" } },
  ],
  use: {
    baseURL: "http://localhost:3000",
    timezoneId: "Europe/Warsaw",
    trace: "off",
  },
  webServer: {
    command: "node ./tests/e2e/seal-server.mjs",
    env: {
      GOTENBERG_URL: "", GOTENBERG_USERNAME: "", GOTENBERG_PASSWORD: "",
      CLIENT_IP_SOURCE: "", DEV_PREVIEW_ORIGIN: "", EMAIL_TRANSPORT: "mailbox",
      CRON_SECRET: e2eDrainBearer, REMINDERS_CRON_SECRET: e2eScheduleBearer,
      POSTMARK_WEBHOOK_SECRET: e2eWebhookSecret, SIGNING_LINK_SECRET: e2eSigningLinkSecret,
    },
    url: "http://localhost:3000",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
