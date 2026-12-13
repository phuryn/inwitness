import { defineRailway, github, image, project, service } from "railway/iac";

// Railway services for Inwitness (decision D17). Variables are unmanaged here: operators
// set them per environment, and docs/integrations.md § Deployment settings lists every one.
// The default topology uses Railway's edge and DNS-only Cloudflare.

// Scheduled email drain: a POST over the private network with the bearer from CRON_SECRET.
// Run the agreement schedule first so the drain can deliver its queued mail.
const DRAIN_EMAIL = `/bin/sh -ec 'post_internal() {
  case "$1" in
    *[!A-Za-z0-9_-]*) printf "Invalid cron bearer format\\n" >&2; return 1 ;;
  esac
  code=$(printf "header = \\"Authorization: Bearer %s\\"\\n" "$1" |
    curl --config - --silent --show-error --noproxy "*" --connect-timeout 5 --max-time 30 \\
      --request POST --output /dev/null --write-out "%{http_code}" "http://web.railway.internal:8080$2")
  case "$code" in
    2[0-9][0-9]) printf "Internal POST completed (%s)\\n" "$code" ;;
    *) printf "Internal POST failed (%s)\\n" "$code" >&2; return 1 ;;
  esac
}
if [ -n "\${REMINDERS_CRON_SECRET:-}" ]; then
  post_internal "$REMINDERS_CRON_SECRET" /api/internal/agreement-schedule || schedule_status=$?
else
  printf "REMINDERS_CRON_SECRET required\\n" >&2
  schedule_status=1
fi
post_internal "\${CRON_SECRET:?CRON_SECRET required}" /api/internal/drain-email
exit "\${schedule_status:-0}"'`;

// Word to PDF, private network only. Each flag is explained in docs/integrations.md § Private Gotenberg.
const GOTENBERG_START = [
  "/usr/bin/tini -- gotenberg",
  "--api-bind-ip= --api-port=3000 --api-enable-basic-auth --api-timeout=35s --api-body-limit=19MB",
  "--api-disable-download-from --webhook-disable --prometheus-disable-collect",
  "--chromium-disable-javascript=true --chromium-deny-private-ips --chromium-deny-public-ips",
  "--chromium-max-concurrency=2 --chromium-max-queue-size=8 --chromium-restart-after=100",
  "--pdfengines-disable-routes --libreoffice-max-queue-size=4 --libreoffice-start-timeout=20s",
  "--libreoffice-restart-after=10 --libreoffice-deny-list=.* --libreoffice-deny-private-ips",
  "--libreoffice-deny-public-ips",
].join(" ");

export default defineRailway((ctx) => {
  const region = ctx.isEnvironment("development") ? "us-west2"
    : ctx.isEnvironment("production") ? "europe-west4-drams3a" : null;
  if (!region) throw new Error(`Unsupported Railway environment: ${ctx.environmentName ?? ctx.environment ?? "(unset)"}`);
  const sourceRepo = process.env.RAILWAY_SOURCE_REPO?.trim();
  if (!sourceRepo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(sourceRepo)) {
    throw new Error("RAILWAY_SOURCE_REPO is required and must be a GitHub owner/repo slug.");
  }
  const replicas = { [region]: 1 };

  const gotenberg = service("gotenberg", {
    source: image("gotenberg/gotenberg:8.38.0"),
    deploy: { startCommand: GOTENBERG_START, restartPolicyType: "ON_FAILURE" },
    replicas,
  });
  const web = service("web", {
    // Production deploys only what is promoted to the `production` branch, never every push to main.
    source: github(sourceRepo, { branch: ctx.isEnvironment("production") ? "production" : "main", checkSuites: false }),
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    // Next.js reads PORT itself; -H :: listens on IPv6 so the private network reaches it.
    deploy: { startCommand: "npm run start -- -H ::", healthcheckPath: "/ready", restartPolicyType: "ON_FAILURE" },
    replicas,
  });
  const drainEmail = service("drain-email", {
    source: image("curlimages/curl:8.23.0"),
    deploy: { startCommand: DRAIN_EMAIL, cronSchedule: "*/5 * * * *", restartPolicyType: "NEVER" },
    replicas,
  });

  // The optional tunnel deployment keeps web private and sets TUNNEL_TOKEN on this connector.
  const resources = [gotenberg, web, drainEmail];
  if (process.env.INGRESS === "cloudflare-tunnel") {
    resources.push(service("cloudflared", {
      source: image("cloudflare/cloudflared:2026.12.0"),
      deploy: { startCommand: "cloudflared tunnel --no-autoupdate run", restartPolicyType: "ALWAYS" },
      replicas,
    }));
  }

  // Keep the existing directive in the serialized configuration. This SDK's
  // ProjectDefinition type has no project-level variables field.
  const definition = {
    variables: { managed: false },
    resources,
  };
  return project("inwitness", definition);
});
