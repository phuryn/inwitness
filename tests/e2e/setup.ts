import { clerkSetup } from "@clerk/testing/playwright";
import { assertPinnedSupabaseHost } from "../../scripts/target-pins.mjs";

export function assertE2eSetupEnv(env: Record<string, string | undefined> = process.env) {
  assertPinnedSupabaseHost(env, "DEV_SUPABASE_HOST", "browser tests");
  if (!env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_") ||
      !env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
      !env.TEST_VERIFICATION_CODE ||
      new URL(env.APP_BASE_URL ?? "https://invalid.example").origin !== "http://localhost:3000" ||
      env.EMAIL_TRANSPORT?.trim() ||
      env.POSTMARK_SERVER_TOKEN?.trim()) {
    throw new Error("Browser tests require development Clerk and Supabase instances, the local build and the development mailbox.");
  }
}

export default async function setup() {
  assertE2eSetupEnv(process.env);
  delete process.env.CLERK_TESTING_DEBUG;
  await clerkSetup({
    dotenv: false,
    publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    secretKey: process.env.CLERK_SECRET_KEY,
  });
}
