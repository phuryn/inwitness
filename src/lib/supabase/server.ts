import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv } from "@/lib/env";
import type { Database } from "./types";

const SUPABASE_REQUEST_TIMEOUT_MS = 15_000;

let cachedClient: SupabaseClient<Database> | null = null;
let cachedConfigKey: string | null = null;

function uncachedFetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
  deadline?: AbortSignal,
): Promise<Response> {
  const timeoutSignal = deadline ?? AbortSignal.timeout(SUPABASE_REQUEST_TIMEOUT_MS);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  return fetch(input, {
    ...init,
    cache: "no-store",
    signal,
  });
}

/**
 * The single server-only Supabase client holding the secret key.
 * No session persistence, no Next fetch caching, 15s per-request timeout.
 */
export function getSupabaseAdmin(deadline?: AbortSignal): SupabaseClient<Database> {
  const env = getServerEnv();
  const configKey = `${env.SUPABASE_URL}\0${env.SUPABASE_SECRET_KEY}`;
  if (!deadline && cachedClient && cachedConfigKey === configKey) {
    return cachedClient;
  }

  const client = createClient<Database>(
    env.SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: (input, init) => uncachedFetchWithTimeout(input, init, deadline),
      },
      // The SDK can't see a deadline passed through fetch, so it would retry an expired probe for seconds.
      ...(deadline ? { db: { retry: false } } : {}),
    }
  );
  if (!deadline) {
    cachedClient = client;
    cachedConfigKey = configKey;
  }
  return client;
}
