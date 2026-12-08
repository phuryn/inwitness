export const postmarkFixtureSecrets = {
  SIGNING_LINK_SECRET: "fixture-signing-link".padEnd(32, "s"),
  REMINDERS_CRON_SECRET: "fixture-reminders-cron".padEnd(32, "r"),
  POSTMARK_WEBHOOK_SECRET: "fixture-postmark-webhook".padEnd(32, "w"),
  CRON_SECRET: "fixture-email-cron".padEnd(32, "c"),
};
