import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import type { Database } from "@/lib/supabase/types";
import { assertDevIntegrationTarget, extractSupabaseProjectRef } from "../../scripts/target-pins.mjs";

export { assertDevIntegrationTarget, extractSupabaseProjectRef };

let envLoaded = false;

/**
 * Loads `.env` for test-only keys (SUPABASE_URL, SUPABASE_SECRET_KEY,
 * SUPABASE_PUBLISHABLE_KEY) without overwriting variables already passed into
 * the command (DEV_DB_URL, SUPABASE_CA_FILE).
 */
export function loadTestEnvOnce(): void {
  if (envLoaded) return;
  envLoaded = true;
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  if (typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

/**
 * Connects to the development Postgres through the session pooler (`DEV_DB_URL`)
 * verifying TLS against Supabase's root CA (`SUPABASE_CA_FILE`).
 * Never uses `rejectUnauthorized: false`.
 */
export async function connectDevDb(): Promise<Client> {
  loadTestEnvOnce();
  const { dbUrl } = assertDevIntegrationTarget(process.env, { requireDbUrl: true });
  const caFile = process.env.SUPABASE_CA_FILE?.trim();

  if (!caFile) {
    throw new Error(
      "SUPABASE_CA_FILE is required for integration tests to verify TLS against Supabase's root CA."
    );
  }

  const ca = fs.readFileSync(caFile, "utf8");
  const client = new Client({
    connectionString: dbUrl,
    ssl: {
      ca,
      rejectUnauthorized: true,
    },
  });
  await client.connect();
  return client;
}

export function createAdminSupabaseForTest(): SupabaseClient<Database> {
  loadTestEnvOnce();
  const { supabaseOrigin } = assertDevIntegrationTarget(process.env, { requireDbUrl: false });
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new Error(
      "SUPABASE_URL and SUPABASE_SECRET_KEY are required for integration tests."
    );
  }
  return createClient<Database>(supabaseOrigin, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export interface GatewayProbeResult {
  status: number;
  body: Record<string, unknown> | null;
  rawText: string;
}

export async function probePostgrestWithPublishableKey(
  pathAndQuery: string,
  init?: RequestInit
): Promise<GatewayProbeResult> {
  loadTestEnvOnce();
  const { supabaseOrigin } = assertDevIntegrationTarget(process.env, { requireDbUrl: false });
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!publishableKey) {
    throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required.");
  }

  const endpoint = `${supabaseOrigin}/rest/v1${pathAndQuery}`;
  const response = await fetch(endpoint, {
    ...init,
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${publishableKey}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const rawText = await response.text();
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  return { status: response.status, body, rawText };
}
