/** @param {string | undefined} value */
export function isBareHostname(value) {
  const trimmed = value?.trim();
  if (!trimmed || /[\s/\\@:?#]/.test(trimmed)) return false;
  if (!URL.canParse(`https://${trimmed}`)) return false;
  return new URL(`https://${trimmed}`).hostname.toLowerCase() === trimmed.toLowerCase();
}

/** @param {URL} parsed */
function hasRootPathOnly(parsed) {
  return (parsed.pathname === "" || parsed.pathname === "/") && !parsed.search && !parsed.hash;
}

/** @param {string} supabaseUrl */
export function extractSupabaseProjectRef(supabaseUrl) {
  const parsed = URL.parse(supabaseUrl.trim());
  if (!parsed || parsed.protocol !== "https:" || !hasRootPathOnly(parsed)) return null;
  const match = parsed.hostname.match(/^([a-z0-9-]+)\.supabase\.co$/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Requires an explicit bare-hostname pin env var to be set and to match SUPABASE_URL's hostname.
 * Never relaxes when the pin is unset.
 *
 * @param {Record<string, string | undefined>} env
 * @param {"DEV_SUPABASE_HOST" | "PROD_SUPABASE_HOST"} pinName
 * @param {string} label
 * @param {{ requireHttps?: boolean }} [options]
 */
export function assertPinnedSupabaseHost(env, pinName, label, options = {}) {
  const expectedHost = env[pinName]?.trim();
  if (!expectedHost || !isBareHostname(expectedHost)) {
    throw new Error(`${pinName} is required for ${label} and must be a bare hostname.`);
  }
  const rawUrl = env.SUPABASE_URL?.trim();
  const parsed = rawUrl ? URL.parse(rawUrl) : null;
  const loopbackHttp =
    !options.requireHttps &&
    parsed?.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  const validProtocol = parsed?.protocol === "https:" || loopbackHttp;
  if (!parsed || !validProtocol || parsed.username || parsed.password) {
    throw new Error(
      options.requireHttps
        ? `SUPABASE_URL must be a valid https:// URL for ${label}.`
        : `SUPABASE_URL must be a valid https:// (or localhost) URL for ${label}.`,
    );
  }
  if (!hasRootPathOnly(parsed)) {
    throw new Error(`SUPABASE_URL must not include a path, query or fragment for ${label}.`);
  }
  if (parsed.hostname.toLowerCase() !== expectedHost.toLowerCase()) {
    throw new Error(`SUPABASE_URL host (${parsed.hostname}) does not match ${pinName} (${expectedHost}) for ${label}.`);
  }
  return parsed.origin;
}

/**
 * Validates that an integration test entry point targets the explicitly pinned development Supabase project.
 * Requires DEV_SUPABASE_REF, exact SUPABASE_URL host (<ref>.supabase.co), non-live Clerk keys, and (when
 * requireDbUrl is true) a DEV_DB_URL whose host contains <ref> or whose pooler username is postgres.<ref>.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ requireDbUrl?: boolean }} [options]
 */
export function assertDevIntegrationTarget(env, options = {}) {
  const requireDbUrl = options.requireDbUrl ?? true;
  if (
    env.CLERK_SECRET_KEY?.trim().startsWith("sk_live_") ||
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim().startsWith("pk_live_")
  ) {
    throw new Error("Live Clerk keys detected; refusing to run integration tests.");
  }
  const rawRef = env.DEV_SUPABASE_REF?.trim();
  if (!rawRef || !/^[a-z0-9-]+$/i.test(rawRef)) {
    throw new Error("DEV_SUPABASE_REF is required for integration tests and must be a Supabase project ref.");
  }
  const ref = rawRef.toLowerCase();
  const expectedHost = `${ref}.supabase.co`;

  const rawSupabaseUrl = env.SUPABASE_URL?.trim();
  const supabaseUrl = rawSupabaseUrl ? URL.parse(rawSupabaseUrl) : null;
  if (
    !supabaseUrl ||
    supabaseUrl.protocol !== "https:" ||
    supabaseUrl.username ||
    supabaseUrl.password ||
    !hasRootPathOnly(supabaseUrl) ||
    supabaseUrl.hostname.toLowerCase() !== expectedHost
  ) {
    throw new Error(`SUPABASE_URL must be https://${expectedHost} (with no path prefix) matching DEV_SUPABASE_REF.`);
  }

  const devHost = env.DEV_SUPABASE_HOST?.trim();
  if (devHost && (!isBareHostname(devHost) || devHost.toLowerCase() !== expectedHost)) {
    throw new Error(`DEV_SUPABASE_HOST must equal ${expectedHost} when set alongside DEV_SUPABASE_REF.`);
  }

  let dbUrl;
  if (requireDbUrl) {
    dbUrl = env.DEV_DB_URL?.trim();
    if (!dbUrl) {
      throw new Error(
        "DEV_DB_URL is required for integration tests. Load it into the command (never commit it or store it in .env).",
      );
    }
    const dsn = URL.parse(dbUrl);
    if (!dsn || (dsn.protocol !== "postgres:" && dsn.protocol !== "postgresql:")) {
      throw new Error("DEV_DB_URL must be a valid postgres:// or postgresql:// connection string.");
    }
    let decodedUser;
    try {
      decodedUser = decodeURIComponent(dsn.username).toLowerCase();
    } catch {
      throw new Error("DEV_DB_URL contains an invalid percent-encoded username.");
    }
    if (decodedUser.startsWith("postgres.") && decodedUser !== `postgres.${ref}`) {
      throw new Error("DEV_DB_URL pooler username does not match DEV_SUPABASE_REF.");
    }
    const hostContainsRef = dsn.hostname.toLowerCase().includes(ref);
    const poolerUserMatchesRef = decodedUser === `postgres.${ref}`;
    if (!hostContainsRef && !poolerUserMatchesRef) {
      throw new Error("DEV_DB_URL must name DEV_SUPABASE_REF in its hostname or pooler username (postgres.<ref>).");
    }
  }

  return { ref, supabaseOrigin: supabaseUrl.origin, dbUrl };
}

/**
 * Validates that health integration tests target an explicitly pinned development Supabase project.
 *
 * @param {Record<string, string | undefined>} env
 */
export function assertHealthIntegrationTarget(env) {
  if (
    env.CLERK_SECRET_KEY?.trim().startsWith("sk_live_") ||
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim().startsWith("pk_live_")
  ) {
    throw new Error("Health integration tests require non-live Clerk keys.");
  }
  const supabaseOrigin = assertPinnedSupabaseHost(env, "DEV_SUPABASE_HOST", "health integration tests", {
    requireHttps: true,
  });
  const ref = extractSupabaseProjectRef(supabaseOrigin);
  if (!ref) {
    throw new Error("Health integration tests require a Supabase project URL (<ref>.supabase.co).");
  }
  const configuredRef = env.DEV_SUPABASE_REF?.trim();
  if (configuredRef && configuredRef.toLowerCase() !== ref) {
    throw new Error("DEV_SUPABASE_REF does not match SUPABASE_URL in health integration tests.");
  }
  return { ref, supabaseOrigin };
}

/**
 * Validates production smoke credentials and requires PROD_SUPABASE_HOST to match HTTPS SUPABASE_URL.
 *
 * @param {Record<string, string | undefined>} env
 */
export function assertProdSmokeTarget(env) {
  if (!env.CLERK_SECRET_KEY?.startsWith("sk_live_")) {
    throw new Error("production Clerk key required");
  }
  return assertPinnedSupabaseHost(env, "PROD_SUPABASE_HOST", "production smoke", {
    requireHttps: true,
  });
}

/**
 * Validates development smoke environment for scripts/flow-b3-look.mjs.
 *
 * @param {Record<string, string | undefined>} env
 * @param {string | undefined} base
 * @param {string | undefined} traceLabel
 */
export function assertDevLookTarget(env, base, traceLabel) {
  if (!env.CLERK_SECRET_KEY?.startsWith("sk_test_")) {
    throw new Error("development Clerk key required");
  }
  const supabaseOrigin = assertPinnedSupabaseHost(env, "DEV_SUPABASE_HOST", "flow-b3-look");
  if (
    traceLabel &&
    (!base ||
      !URL.canParse(base) ||
      new URL(base).origin !== "http://localhost:3000" ||
      !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_") ||
      env.EMAIL_TRANSPORT === "postmark" ||
      env.POSTMARK_SERVER_TOKEN?.trim())
  ) {
    throw new Error("Performance traces require the local build and development mailbox.");
  }
  return supabaseOrigin;
}
