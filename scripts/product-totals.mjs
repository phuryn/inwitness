#!/usr/bin/env node
// Read-only product totals for the brief's "what would change it" checks
// (docs/product/brief.md). Prints aggregate counts only: no names, addresses or ids.
//
// Run by the operator, with values loaded into this command only:
//   PRODUCT_TOTALS_DB_URL   production session-pooler URL (a read-only role is enough)
//   SUPABASE_CA_FILE        Supabase root CA, for verified TLS
//   CLERK_SECRET_KEY        the production instance's secret key (sk_live_...)
//   PRODUCT_TOTALS_EXCLUDE  comma-separated addresses, @domains or +tags whose
//                           workspaces are the team's own or tests
// The exclusion list is matched locally after paging through Clerk users, so no
// address is sent in a URL.
import fs from "node:fs";
import pg from "pg";

const env = (name) => process.env[name]?.trim() ?? "";
const dbUrl = env("PRODUCT_TOTALS_DB_URL");
const caFile = env("SUPABASE_CA_FILE");
const clerkKey = env("CLERK_SECRET_KEY");
const exclude = env("PRODUCT_TOTALS_EXCLUDE").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);

function refuse(message) {
  console.error(`refusing: ${message}`);
  process.exit(2);
}
if (!dbUrl) refuse("PRODUCT_TOTALS_DB_URL is not set");
if (!caFile) refuse("SUPABASE_CA_FILE is not set");
if (!clerkKey.startsWith("sk_live_")) refuse("CLERK_SECRET_KEY is not a production key");

function excluded(email) {
  return exclude.some((rule) =>
    rule.startsWith("@") ? email.endsWith(rule)
      : rule.startsWith("+") ? email.includes(rule)
      : email === rule);
}

async function excludedUserIds() {
  const ids = new Set();
  for (let offset = 0; ; offset += 100) {
    const response = await fetch(`https://api.clerk.com/v1/users?limit=100&offset=${offset}`, {
      headers: { Authorization: `Bearer ${clerkKey}` },
    });
    if (!response.ok) throw new Error(`Clerk users: HTTP ${response.status}`);
    const users = await response.json();
    for (const user of users) {
      const emails = (user.email_addresses ?? []).map((e) => String(e.email_address).toLowerCase());
      if (emails.some(excluded)) ids.add(user.id);
    }
    if (users.length < 100) return ids;
  }
}

const DAY = 864e5;
const share = (part, whole) => `${part} of ${whole}${whole ? ` (${Math.round((100 * part) / whole)}%)` : ""}`;

async function main() {
  const skip = await excludedUserIds();
  const client = new pg.Client({
    connectionString: dbUrl,
    ssl: { ca: fs.readFileSync(caFile, "utf8"), rejectUnauthorized: true },
  });
  await client.connect();
  let workspaces, agreements;
  try {
    await client.query("begin transaction read only");
    workspaces = (await client.query(`
      select w.id, w.created_at, array_remove(array_agg(m.clerk_user_id), null) as users
      from public.workspaces w
      left join public.workspace_members m on m.workspace_id = w.id
      group by w.id`)).rows;
    agreements = (await client.query(`
      select a.workspace_id, a.sent_at, a.completed_at, a.status,
        a.library_document_id is not null as from_library,
        a.source_template_id is not null as from_template,
        exists (select 1 from public.mcp_send_requests r
          where r.workspace_id = a.workspace_id and r.agreement_id = a.id and r.sent_at is not null) as from_agent,
        exists (select 1 from public.agreement_signers s
          where s.workspace_id = a.workspace_id and s.agreement_id = a.id and s.member_id is null) as outside
      from public.agreements a
      where a.sent_at is not null and not a.is_sample`)).rows;
  } finally {
    await client.query("rollback").catch(() => {});
    await client.end();
  }

  const now = Date.now();
  const kept = new Map();
  let excludedWorkspaces = 0;
  for (const w of workspaces) {
    if (w.users.some((u) => skip.has(u))) { excludedWorkspaces++; continue; }
    kept.set(w.id, { created: new Date(w.created_at), members: w.users.length, outside: [] });
  }
  const sent = agreements.filter((a) => kept.has(a.workspace_id));
  for (const a of sent) if (a.outside) kept.get(a.workspace_id).outside.push(new Date(a.sent_at));

  const all = [...kept.values()];
  const sentOutside = all.filter((w) => w.outside.length > 0);
  const threeWithin30 = all.filter((w) => w.outside.filter((t) => t - w.created <= 30 * DAY).length >= 3);
  const old7 = sent.filter((a) => now - new Date(a.sent_at) >= 7 * DAY);
  const done7 = old7.filter((a) => a.completed_at && new Date(a.completed_at) - new Date(a.sent_at) <= 7 * DAY);

  console.log(JSON.stringify({
    readAt: new Date().toISOString(),
    excludedWorkspaces,
    workspaces: all.length,
    workspacesSentOutside: sentOutside.length,
    sentOutsideWithASecondMember: share(sentOutside.filter((w) => w.members >= 2).length, sentOutside.length),
    sentThreeOutsideWithin30Days: threeWithin30.length,
    sentThreeOutsideWithin30DaysOnePerson: share(threeWithin30.filter((w) => w.members < 2).length, threeWithin30.length),
    agreementsSent: sent.length,
    agreementsCompleted: sent.filter((a) => a.status === "completed").length,
    completedWithin7DaysOfThoseSentAWeekAgo: share(done7.length, old7.length),
    sentFromALibraryDocument: share(sent.filter((a) => a.from_library).length, sent.length),
    sentFromATemplate: share(sent.filter((a) => a.from_template).length, sent.length),
    sentThroughAnAgent: share(sent.filter((a) => a.from_agent).length, sent.length),
  }, null, 1));
}

main().catch((error) => {
  console.error(`error: ${String(error?.message ?? error).slice(0, 200)}`);
  process.exit(1);
});
