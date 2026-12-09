import { z } from "zod";
import { deriveAbuseReportEmail, isValidAbuseReportEmail, resolveAbuseReportEmail } from "./email/abuse-address";
import { certificateCovers, readSealMaterial, type SealMaterial } from "./pdf/seal-material";

const SECRET_SHAPED_PREFIXES = [
  "sk_test_",
  "sk_live_",
  "sb_secret_",
  "whsec_",
  "re_",
  "sbp_",
];

function emptyToUndefined(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function rawWithControlCharsOrUndefined(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function isPostmarkFrom(value: string): boolean {
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return false;
  const named = /^([^<>@,;"]+) <([^<>]+)>$/u.exec(value);
  const address = named?.[1].trim() ? named[2] : value;
  return z.email().safeParse(address).success;
}

function isSecretShaped(value: string): boolean {
  const lower = value.toLowerCase();
  return SECRET_SHAPED_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isAllowedAppUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isDevelopmentPreviewOrigin(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.origin === value &&
    /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+trycloudflare\.com$/.test(url.host);
}

export function getSupabaseOrigin(rawUrl = process.env.SUPABASE_URL) {
  const url = emptyToUndefined(rawUrl);
  return url && isAllowedAppUrl(url) ? new URL(url).origin : undefined;
}

export interface EnvValidationResult<T> {
  ok: boolean;
  data?: T;
  errors: string[];
}

export interface BuildEnv {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?: string;
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: string;
  NEXT_PUBLIC_CLERK_SIGN_UP_URL: string;
}

export interface ServerEnv extends BuildEnv {
  CLERK_SECRET_KEY: string;
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string;
  APP_BASE_URL: string;
  OPENAI_APPS_CHALLENGE?: string;
  RAILWAY_ENVIRONMENT_NAME?: string;
  DEV_PREVIEW_ORIGIN?: string;
  DEV_SUPABASE_HOST?: string;
  ABUSE_REPORT_EMAIL?: string;
  CLIENT_IP_SOURCE?: "railway-edge" | "cloudflare-tunnel" | "none";
  GOTENBERG_URL?: string;
  GOTENBERG_USERNAME?: string;
  GOTENBERG_PASSWORD?: string;
  EMAIL_TRANSPORT?: "mailbox" | "postmark";
  POSTMARK_SERVER_TOKEN?: string;
  POSTMARK_FROM_EMAIL?: string;
  CRON_SECRET?: string;
  REMINDERS_CRON_SECRET?: string;
  POSTMARK_WEBHOOK_SECRET?: string;
  SIGNING_LINK_SECRET?: string;
  seal?: SealMaterial;
  SEAL_TSA_URLS?: readonly string[];
}

export function postmarkTransportSettings(env: Partial<Pick<ServerEnv,
  "CLERK_SECRET_KEY" | "EMAIL_TRANSPORT" | "APP_BASE_URL" | "DEV_PREVIEW_ORIGIN" |
  "POSTMARK_SERVER_TOKEN" | "POSTMARK_FROM_EMAIL"
>>) {
  const testKey = env.CLERK_SECRET_KEY?.startsWith("sk_test_");
  if (!env.CLERK_SECRET_KEY || env.EMAIL_TRANSPORT === "mailbox" ||
      (testKey && env.EMAIL_TRANSPORT !== "postmark") || env.DEV_PREVIEW_ORIGIN ||
      !env.POSTMARK_SERVER_TOKEN || !env.POSTMARK_FROM_EMAIL ||
      !env.APP_BASE_URL || URL.parse(env.APP_BASE_URL)?.protocol !== "https:") return null;
  return { token: env.POSTMARK_SERVER_TOKEN, from: env.POSTMARK_FROM_EMAIL, subjectPrefix: testKey ? "[Dev] " : "" };
}

export const DEFAULT_SEAL_TSAS = ["http://timestamp.digicert.com/", "https://freetsa.org/tsr"] as const;

function sealSettings(raw: Record<string, string | undefined>, errors: string[]) {
  const certificate = emptyToUndefined(raw.SEAL_CERTIFICATE);
  const key = emptyToUndefined(raw.SEAL_PRIVATE_KEY);
  const production = emptyToUndefined(raw.RAILWAY_ENVIRONMENT_NAME) === "production" ||
    raw.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_") || raw.CLERK_SECRET_KEY?.startsWith("sk_live_");
  let seal: SealMaterial | undefined;
  if (certificate && key) {
    try {
      seal = readSealMaterial(certificate, key);
      if (!certificateCovers(seal.certificate, Date.now())) errors.push("SEAL_CERTIFICATE must be currently valid.");
    } catch {
      errors.push("Set SEAL_CERTIFICATE and SEAL_PRIVATE_KEY to a matching base64 PEM certificate and PKCS#8 RSA (2048+ bits) or EC P-256 key.");
    }
  } else if (certificate || key || production) {
    errors.push("Set SEAL_CERTIFICATE and SEAL_PRIVATE_KEY together. They are required in production.");
  }
  const config = emptyToUndefined(raw.SEAL_TSA_URLS);
  const urls = config?.split(",").map((value) => URL.parse(value.trim()));
  if (urls?.some((url) => {
    if (!url || url.username || url.password || url.hash) return true;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (loopback) return production || !["http:", "https:"].includes(url.protocol);
    return url.protocol !== "https:" && url.href !== DEFAULT_SEAL_TSAS[0];
  })) {
    errors.push("SEAL_TSA_URLS must be a comma-separated list of valid timestamp URLs.");
  }
  return { seal, SEAL_TSA_URLS: urls?.flatMap((url) => url ? [url.href] : []) ?? DEFAULT_SEAL_TSAS };
}

const devSupabaseHostSchema = z
  .string()
  .refine(
    (value) =>
      !/[\s/\\@:?#]/.test(value) &&
      URL.canParse(`https://${value}`) &&
      new URL(`https://${value}`).hostname.toLowerCase() === value.toLowerCase(),
    {
      message: "DEV_SUPABASE_HOST must be a bare hostname without a protocol, port or path.",
    },
  )
  .optional();

const abuseReportEmailSchema = z
  .string()
  .refine(isValidAbuseReportEmail, {
    message: "ABUSE_REPORT_EMAIL must be a valid email address.",
  })
  .optional();

export function getAbuseReportEmail(
  env: Partial<Pick<ServerEnv, "APP_BASE_URL" | "ABUSE_REPORT_EMAIL">>,
): string {
  return resolveAbuseReportEmail(env.APP_BASE_URL, env.ABUSE_REPORT_EMAIL);
}

export function hasDevelopmentMailboxIdentity(env: Partial<Pick<ServerEnv,
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY" | "CLERK_SECRET_KEY" | "SUPABASE_URL" | "DEV_SUPABASE_HOST" | "RAILWAY_ENVIRONMENT_NAME"
>>) {
  const projectUrl = env.SUPABASE_URL ?? "";
  if (!URL.canParse(projectUrl) || !isAllowedAppUrl(projectUrl)) return false;
  if (emptyToUndefined(env.RAILWAY_ENVIRONMENT_NAME) === "production") return false;
  const expectedHost = emptyToUndefined(env.DEV_SUPABASE_HOST);
  if (!expectedHost || !devSupabaseHostSchema.safeParse(expectedHost).success) return false;
  if (new URL(projectUrl).hostname.toLowerCase() !== expectedHost.toLowerCase()) {
    return false;
  }
  return env.CLERK_SECRET_KEY?.startsWith("sk_test_") === true
    && env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_") === true;
}

const optionalPublicClerkKey = z
  .string()
  .optional()
  .refine((v) => v === undefined || /^pk_(test|live)_/.test(v), {
    message:
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY must start with pk_test_ or pk_live_.",
  });

const pathOrUndefined = z
  .string()
  .optional()
  .refine((v) => v === undefined || v.startsWith("/"), {
    message: "Clerk route URL must be a relative path starting with '/'.",
  });

const privateSecret = (name: string) => z.string().min(32, name + " must be at least 32 characters.")
  .refine((value) => !/[^A-Za-z0-9_-]/.test(value), name + " must contain only URL-safe characters.").optional();
const internalSecrets = z.object({
  CRON_SECRET: privateSecret("CRON_SECRET"),
  REMINDERS_CRON_SECRET: privateSecret("REMINDERS_CRON_SECRET"),
  POSTMARK_WEBHOOK_SECRET: privateSecret("POSTMARK_WEBHOOK_SECRET"),
  SIGNING_LINK_SECRET: privateSecret("SIGNING_LINK_SECRET"),
});
type InternalSecret = keyof typeof internalSecrets.shape;
function readInternalSecrets(rawEnv: Record<string, string | undefined>) {
  return {
    CRON_SECRET: rawEnv.CRON_SECRET || undefined,
    REMINDERS_CRON_SECRET: rawEnv.REMINDERS_CRON_SECRET || undefined,
    POSTMARK_WEBHOOK_SECRET: rawEnv.POSTMARK_WEBHOOK_SECRET || undefined,
    SIGNING_LINK_SECRET: rawEnv.SIGNING_LINK_SECRET || undefined,
  };
}
const emailTransportSchema = z.enum(["mailbox", "postmark"], {
  error: "EMAIL_TRANSPORT must be mailbox or postmark.",
}).optional();
const clientIpSourceSchema = z.enum(["railway-edge", "cloudflare-tunnel", "none"], {
  error: "CLIENT_IP_SOURCE must be railway-edge, cloudflare-tunnel or none.",
}).optional();
const gotenbergSettings = z.object({
  GOTENBERG_URL: z.url({ protocol: /^https?$/ })
    .refine((value) => {
      const url = URL.parse(value);
      return url && !url.username && !url.password && !url.search && !url.hash;
    }, "GOTENBERG_URL must be an HTTP(S) base URL without credentials, a query or a fragment.").optional(),
  GOTENBERG_USERNAME: z.string().refine((value) => !/[:\p{Cc}]/u.test(value), {
    message: "GOTENBERG_USERNAME cannot contain a colon or control characters.",
  }).optional(),
  GOTENBERG_PASSWORD: z.string().refine((value) => !/\p{Cc}/u.test(value), {
    message: "GOTENBERG_PASSWORD cannot contain control characters.",
  }).optional(),
});

function gotenbergEnv(rawEnv: Record<string, string | undefined>) {
  return {
    GOTENBERG_URL: emptyToUndefined(rawEnv.GOTENBERG_URL),
    GOTENBERG_USERNAME: emptyToUndefined(rawEnv.GOTENBERG_USERNAME),
    GOTENBERG_PASSWORD: rawEnv.GOTENBERG_PASSWORD || undefined,
  };
}

export function getCronSecret(rawValue = process.env.CRON_SECRET) {
  return internalSecrets.shape.CRON_SECRET.safeParse(rawValue || undefined).data;
}

export function getInternalSecret(name: InternalSecret) {
  return internalSecrets.shape[name].safeParse(process.env[name] || undefined).data;
}

const serverEnvSchema = z.object({
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z
    .string({
      message: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is required.",
    })
    .regex(/^pk_(test|live)_/, {
      message:
        "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY must start with pk_test_ or pk_live_.",
    }),
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: z
    .string()
    .startsWith("/", {
      message: "NEXT_PUBLIC_CLERK_SIGN_IN_URL must start with '/'.",
    }),
  NEXT_PUBLIC_CLERK_SIGN_UP_URL: z
    .string()
    .startsWith("/", {
      message: "NEXT_PUBLIC_CLERK_SIGN_UP_URL must start with '/'.",
    }),
  CLERK_SECRET_KEY: z
    .string({ message: "CLERK_SECRET_KEY is required." })
    .regex(/^sk_(test|live)_/, {
      message: "CLERK_SECRET_KEY must start with sk_test_ or sk_live_.",
    }),
  SUPABASE_URL: z
    .string({ message: "SUPABASE_URL is required." })
    .refine(isAllowedAppUrl, {
      message: "SUPABASE_URL must be an https:// URL (or localhost in dev).",
    }),
  SUPABASE_SECRET_KEY: z
    .string({ message: "SUPABASE_SECRET_KEY is required." })
    .min(16, {
      message: "SUPABASE_SECRET_KEY appears truncated or invalid.",
    }),
  APP_BASE_URL: z
    .string({ message: "APP_BASE_URL is required." })
    .refine(isAllowedAppUrl, {
      message: "APP_BASE_URL must be an https:// URL (or localhost in dev).",
    }),
  RAILWAY_ENVIRONMENT_NAME: z.string().optional(),
  OPENAI_APPS_CHALLENGE: z.string().optional(),
  DEV_PREVIEW_ORIGIN: z.string().refine(isDevelopmentPreviewOrigin, {
    message: "DEV_PREVIEW_ORIGIN must be an HTTPS trycloudflare.com origin.",
  }).optional(),
  DEV_SUPABASE_HOST: devSupabaseHostSchema,
  ABUSE_REPORT_EMAIL: abuseReportEmailSchema,
  CLIENT_IP_SOURCE: clientIpSourceSchema,
  ...gotenbergSettings.shape,
  EMAIL_TRANSPORT: emailTransportSchema,
  POSTMARK_SERVER_TOKEN: z.string().optional(),
  POSTMARK_FROM_EMAIL: z.string().optional(),
  ...internalSecrets.shape,
}).refine((env) => !env.DEV_PREVIEW_ORIGIN || env.APP_BASE_URL === env.DEV_PREVIEW_ORIGIN, {
  message: "APP_BASE_URL must equal DEV_PREVIEW_ORIGIN when a preview is configured.",
  path: ["APP_BASE_URL"],
});

/**
 * Validates every NEXT_PUBLIC_* variable at build/dev start.
 * Refuses secret-shaped values in ANY NEXT_PUBLIC_* variable without echoing values.
 * Also refuses partial Supabase or Clerk configuration when server variables are present.
 */
export function validateBuildEnv(
  rawEnv: Record<string, string | undefined>
): EnvValidationResult<BuildEnv> {
  const errors: string[] = [];

  for (const [key, rawValue] of Object.entries(rawEnv)) {
    if (!key.startsWith("NEXT_PUBLIC_")) continue;
    const value = emptyToUndefined(rawValue);
    if (value && isSecretShaped(value)) {
      errors.push(
        `${key} holds a secret-shaped value; secrets must never be exposed in NEXT_PUBLIC_* variables.`
      );
    }
  }

  const pk = emptyToUndefined(rawEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const signInUrl = emptyToUndefined(rawEnv.NEXT_PUBLIC_CLERK_SIGN_IN_URL);
  const signUpUrl = emptyToUndefined(rawEnv.NEXT_PUBLIC_CLERK_SIGN_UP_URL);
  const sk = emptyToUndefined(rawEnv.CLERK_SECRET_KEY);
  const ipSource = clientIpSourceSchema.safeParse(emptyToUndefined(rawEnv.CLIENT_IP_SOURCE));
  if (!ipSource.success) {
    errors.push(...ipSource.error.issues.map((issue) => issue.message));
  } else if (!ipSource.data && (emptyToUndefined(rawEnv.RAILWAY_ENVIRONMENT_NAME) === "production" ||
    pk?.startsWith("pk_live_") || sk?.startsWith("sk_live_"))) {
    errors.push("CLIENT_IP_SOURCE is required for production.");
  }
  const gotenberg = gotenbergSettings.safeParse(gotenbergEnv(rawEnv));
  if (!gotenberg.success) {
    errors.push(...gotenberg.error.issues.map((issue) => issue.message));
  } else {
    const { GOTENBERG_URL, GOTENBERG_USERNAME, GOTENBERG_PASSWORD } = gotenberg.data;
    if ((GOTENBERG_URL || GOTENBERG_USERNAME || GOTENBERG_PASSWORD) &&
        !(GOTENBERG_URL && GOTENBERG_USERNAME && GOTENBERG_PASSWORD)) {
      errors.push("Set GOTENBERG_URL, GOTENBERG_USERNAME and GOTENBERG_PASSWORD together.");
    }
  }
  const supabaseUrl = emptyToUndefined(rawEnv.SUPABASE_URL);
  const supabaseSecret = emptyToUndefined(rawEnv.SUPABASE_SECRET_KEY);
  const devSupabaseHostRaw = emptyToUndefined(rawEnv.DEV_SUPABASE_HOST);
  const devSupabaseHost = devSupabaseHostSchema.safeParse(devSupabaseHostRaw);
  if (!devSupabaseHost.success) {
    errors.push(...devSupabaseHost.error.issues.map((issue) => issue.message));
  }
  const abuseReportEmail = abuseReportEmailSchema.safeParse(
    rawWithControlCharsOrUndefined(rawEnv.ABUSE_REPORT_EMAIL),
  );
  if (!abuseReportEmail.success) {
    errors.push(...abuseReportEmail.error.issues.map((issue) => issue.message));
  }
  const appBaseUrl = emptyToUndefined(rawEnv.APP_BASE_URL);
  const mailToken = emptyToUndefined(rawEnv.POSTMARK_SERVER_TOKEN);
  const mailFrom = rawEnv.POSTMARK_FROM_EMAIL || undefined;
  const internal = readInternalSecrets(rawEnv);
  const cron = internalSecrets.safeParse(internal);
  if (!cron.success) errors.push(...cron.error.issues.map((issue) => issue.message));
  const secrets = Object.values(internal).filter(Boolean);
  if (new Set(secrets).size !== secrets.length) errors.push("Use a different secret for each internal credential.");
  const mailTransport = emailTransportSchema.safeParse(emptyToUndefined(rawEnv.EMAIL_TRANSPORT));
  const validMailFrom = mailFrom !== undefined && isPostmarkFrom(mailFrom);
  if (!mailTransport.success) {
    errors.push(...mailTransport.error.issues.map((issue) => issue.message));
  } else if (mailTransport.data === "mailbox") {
    if (!hasDevelopmentMailboxIdentity({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: pk,
      CLERK_SECRET_KEY: sk,
      SUPABASE_URL: supabaseUrl,
      DEV_SUPABASE_HOST: devSupabaseHostRaw,
      RAILWAY_ENVIRONMENT_NAME: emptyToUndefined(rawEnv.RAILWAY_ENVIRONMENT_NAME),
    })) {
      errors.push("EMAIL_TRANSPORT=mailbox requires a matching DEV_SUPABASE_HOST, both Clerk test keys and a non-production environment.");
    }
    if (mailFrom && !validMailFrom) errors.push("POSTMARK_FROM_EMAIL must be a valid sender address.");
  } else if (mailTransport.data === "postmark") {
    if (!mailToken || !validMailFrom) {
      errors.push("EMAIL_TRANSPORT=postmark requires POSTMARK_SERVER_TOKEN and a valid POSTMARK_FROM_EMAIL.");
    }
    if (!appBaseUrl || !URL.canParse(appBaseUrl) || new URL(appBaseUrl).protocol !== "https:" ||
        emptyToUndefined(rawEnv.DEV_PREVIEW_ORIGIN)) {
      errors.push("EMAIL_TRANSPORT=postmark requires an HTTPS APP_BASE_URL and an unset DEV_PREVIEW_ORIGIN.");
    }
  } else if (Boolean(mailToken) !== Boolean(mailFrom) || (mailFrom && !validMailFrom)) {
    errors.push("Set POSTMARK_SERVER_TOKEN and a valid POSTMARK_FROM_EMAIL together.");
  }
  if (mailTransport.success && validMailFrom && postmarkTransportSettings({
    CLERK_SECRET_KEY: sk, EMAIL_TRANSPORT: mailTransport.data, APP_BASE_URL: appBaseUrl,
    DEV_PREVIEW_ORIGIN: emptyToUndefined(rawEnv.DEV_PREVIEW_ORIGIN),
    POSTMARK_SERVER_TOKEN: mailToken, POSTMARK_FROM_EMAIL: mailFrom,
  })) {
    if (abuseReportEmail.success && !abuseReportEmail.data && !deriveAbuseReportEmail(appBaseUrl)) {
      errors.push("Postmark delivery requires ABUSE_REPORT_EMAIL when APP_BASE_URL has no email domain.");
    }
    const missing = (["SIGNING_LINK_SECRET", "REMINDERS_CRON_SECRET", "POSTMARK_WEBHOOK_SECRET", "CRON_SECRET"] as const)
      .filter((name) => internal[name] === undefined);
    if (missing.length) errors.push(`Postmark delivery requires ${missing.join(", ")}.`);
  }

  if (pk && !isSecretShaped(pk)) {
    const parsedPk = optionalPublicClerkKey.safeParse(pk);
    if (!parsedPk.success) {
      errors.push(
        ...parsedPk.error.issues.map((issue) => issue.message)
      );
    }
  }

  if (signInUrl && !isSecretShaped(signInUrl)) {
    const parsed = pathOrUndefined.safeParse(signInUrl);
    if (!parsed.success) {
      errors.push("NEXT_PUBLIC_CLERK_SIGN_IN_URL must start with '/'.");
    }
  }

  if (signUpUrl && !isSecretShaped(signUpUrl)) {
    const parsed = pathOrUndefined.safeParse(signUpUrl);
    if (!parsed.success) {
      errors.push("NEXT_PUBLIC_CLERK_SIGN_UP_URL must start with '/'.");
    }
  }

  if (sk && !/^sk_(test|live)_/.test(sk)) {
    errors.push("CLERK_SECRET_KEY must start with sk_test_ or sk_live_.");
  }

  if ((supabaseUrl && !supabaseSecret) || (!supabaseUrl && supabaseSecret)) {
    errors.push(
      "Partial Supabase configuration: set both SUPABASE_URL and SUPABASE_SECRET_KEY together."
    );
  }

  if (supabaseUrl && !isAllowedAppUrl(supabaseUrl)) {
    errors.push("SUPABASE_URL must be an https:// URL (or localhost in dev).");
  }

  if (appBaseUrl && !isAllowedAppUrl(appBaseUrl)) {
    errors.push("APP_BASE_URL must be an https:// URL (or localhost in dev).");
  }
  if (appBaseUrl && URL.canParse(appBaseUrl) &&
      /(?:^|\.)trycloudflare\.com\.?$/i.test(new URL(appBaseUrl).hostname)) {
    const preview = emptyToUndefined(rawEnv.DEV_PREVIEW_ORIGIN);
    if (!preview || preview !== appBaseUrl || !isDevelopmentPreviewOrigin(preview)) {
      errors.push("A trycloudflare.com APP_BASE_URL requires an identical DEV_PREVIEW_ORIGIN.");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: pk,
      NEXT_PUBLIC_CLERK_SIGN_IN_URL: signInUrl ?? "/sign-in",
      NEXT_PUBLIC_CLERK_SIGN_UP_URL: signUpUrl ?? "/sign-up",
    },
    errors: [],
  };
}

/**
 * Validates the complete server runtime environment.
 * Treats empty strings as unset, refuses partial configurations, and never echoes values.
 */
export function validateServerEnv(
  rawEnv: Record<string, string | undefined>
): EnvValidationResult<ServerEnv> {
  const buildCheck = validateBuildEnv(rawEnv);
  const errors = [...buildCheck.errors];
  const seal = sealSettings(rawEnv, errors);

  const normalized = {
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: emptyToUndefined(
      rawEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
    ),
    NEXT_PUBLIC_CLERK_SIGN_IN_URL:
      emptyToUndefined(rawEnv.NEXT_PUBLIC_CLERK_SIGN_IN_URL) ?? "/sign-in",
    NEXT_PUBLIC_CLERK_SIGN_UP_URL:
      emptyToUndefined(rawEnv.NEXT_PUBLIC_CLERK_SIGN_UP_URL) ?? "/sign-up",
    CLERK_SECRET_KEY: emptyToUndefined(rawEnv.CLERK_SECRET_KEY),
    SUPABASE_URL: emptyToUndefined(rawEnv.SUPABASE_URL),
    SUPABASE_SECRET_KEY: emptyToUndefined(rawEnv.SUPABASE_SECRET_KEY),
    APP_BASE_URL: emptyToUndefined(rawEnv.APP_BASE_URL),
    OPENAI_APPS_CHALLENGE: rawEnv.OPENAI_APPS_CHALLENGE || undefined,
    RAILWAY_ENVIRONMENT_NAME: emptyToUndefined(rawEnv.RAILWAY_ENVIRONMENT_NAME),
    DEV_PREVIEW_ORIGIN: emptyToUndefined(rawEnv.DEV_PREVIEW_ORIGIN),
    DEV_SUPABASE_HOST: emptyToUndefined(rawEnv.DEV_SUPABASE_HOST),
    ABUSE_REPORT_EMAIL: rawWithControlCharsOrUndefined(rawEnv.ABUSE_REPORT_EMAIL),
    CLIENT_IP_SOURCE: emptyToUndefined(rawEnv.CLIENT_IP_SOURCE),
    ...gotenbergEnv(rawEnv),
    EMAIL_TRANSPORT: emptyToUndefined(rawEnv.EMAIL_TRANSPORT),
    POSTMARK_SERVER_TOKEN: emptyToUndefined(rawEnv.POSTMARK_SERVER_TOKEN),
    POSTMARK_FROM_EMAIL: rawEnv.POSTMARK_FROM_EMAIL || undefined,
    ...readInternalSecrets(rawEnv),
  };

  const parsed = serverEnvSchema.safeParse(normalized);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (!errors.includes(issue.message)) {
        errors.push(issue.message);
      }
    }
  }

  if (errors.length > 0 || !parsed.success) {
    return { ok: false, errors };
  }

  return { ok: true, data: { ...parsed.data, ...seal }, errors: [] };
}

export function assertValidBuildEnv(
  rawEnv: Record<string, string | undefined> = process.env
): BuildEnv {
  const result = validateBuildEnv(rawEnv);
  if (!result.ok || !result.data) {
    throw new Error(
      `Invalid environment configuration:\n- ${result.errors.join("\n- ")}`
    );
  }
  return result.data;
}

export function getServerEnv(
  rawEnv: Record<string, string | undefined> = process.env
): ServerEnv {
  const result = validateServerEnv(rawEnv);
  if (!result.ok || !result.data) {
    throw new Error(
      `Invalid server environment configuration:\n- ${result.errors.join("\n- ")}`
    );
  }
  return result.data;
}
