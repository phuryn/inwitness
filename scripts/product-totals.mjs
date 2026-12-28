#!/usr/bin/env node
// Read-only product totals for the "would change" lines in docs/product/brief.md.
// Prints aggregate counts only: no names, addresses or identifiers.
//
// Run by the operator, with values loaded into this command only:
//   PRODUCT_TOTALS_DB_URL   production session-pooler URL for a role that reads every
//                           row (row-level security denies all other roles everything)
//   SUPABASE_CA_FILE        Supabase root CA; TLS is always verified against it
//   CLERK_SECRET_KEY        the production instance's secret key (sk_live_...)
//   PRODUCT_TOTALS_EXCLUDE  required: comma-separated addresses, @domains or +tags
//                           (a +tag matches "+tag@") of the team's own and test
//                           accounts; a workspace with such a member is left out
// Optional: --until=YYYY-MM-DD counts only workspaces created and agreements sent
// before that day (UTC), so a check reads the same totals whenever it runs.
//
// Clerk is read by paging (no address or id in any URL) and matched locally against
// verified addresses. Members are counted from Clerk organization memberships.
// Agreement figures cover agreements that still exist, with signer and copy
// assignments as they are now: deleting an agreement or correcting a signer
// changes later readings.
import fs from "node:fs";
import pg from "pg";

function refuse(message) {
  console.error(`refusing: ${message}`);
  process.exit(2);
}
function fail(stage, error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{2,20}$/.test(error.code) ? ` (${error.code})` : "";
  console.error(`error: ${stage} failed${code}`);
  process.exit(1);
}

const env = (name) => process.env[name]?.trim() ?? "";
const caFile = env("SUPABASE_CA_FILE");
const clerkKey = env("CLERK_SECRET_KEY");
const exclude = env("PRODUCT_TOTALS_EXCLUDE").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
const untilArg = process.argv.find((a) => a.startsWith("--until="))?.slice(8);
const until = untilArg ? new Date(`${untilArg}T00:00:00Z`) : null;

let dbUrl;
try { dbUrl = new URL(env("PRODUCT_TOTALS_DB_URL")); } catch { refuse("PRODUCT_TOTALS_DB_URL is not a valid URL"); }
// TLS settings in the URL would override the verified connection below.
for (const key of [...dbUrl.searchParams.keys()]) if (/^ssl/i.test(key)) dbUrl.searchParams.delete(key);
if (!caFile) refuse("SUPABASE_CA_FILE is not set");
if (!clerkKey.startsWith("sk_live_")) refuse("CLERK_SECRET_KEY is not a production key");
if (exclude.length === 0) refuse("PRODUCT_TOTALS_EXCLUDE is empty; list the team's own and test accounts");
if (untilArg && Number.isNaN(until?.getTime())) refuse("--until must be YYYY-MM-DD");

const excluded = (email) => exclude.some((rule) =>
  rule.startsWith("@") ? email.endsWith(rule)
    : rule.startsWith("+") ? email.includes(`${rule}@`)
    : email === rule);

async function clerkPages(path) {
  const items = [];
  for (let offset = 0; ; offset += 100) {
    const sep = path.includes("?") ? "&" : "?";
    const response = await fetch(`https://api.clerk.com/v1/${path}${sep}limit=100&offset=${offset}`, {
      headers: { Authorization: `Bearer ${clerkKey}` },
    });
    if (!response.ok) throw Object.assign(new Error("Clerk"), { code: `HTTP_${response.status}` });
    const body = await response.json();
    const page = Array.isArray(body) ? body : body.data ?? [];
    items.push(...page);
    if (page.length < 100) return items;
  }
}

const DAY = 864e5;
const share = (part, whole) => `${part} of ${whole}${whole ? ` (${Math.round((100 * part) / whole)}%)` : ""}`;

async function main() {
  let skip, memberCounts;
  try {
    const users = await clerkPages("users");
    skip = new Set(users.filter((user) => (user.email_addresses ?? [])
      .some((e) => e.verification?.status === "verified" && excluded(String(e.email_address).toLowerCase())))
      .map((user) => user.id));
    const orgs = await clerkPages("organizations?include_members_count=true");
    memberCounts = new Map(orgs.map((org) => [org.id, Number(org.members_count) || 0]));
  } catch (error) { fail("reading Clerk", error); }

  const client = new pg.Client({
    connectionString: dbUrl.toString(),
    ssl: { ca: fs.readFileSync(caFile, "utf8"), rejectUnauthorized: true },
  });
  client.on("error", (error) => fail("database connection", error));
  let workspaces, agreements;
  try {
    await client.connect();
    await client.query("begin transaction read only");
    workspaces = (await client.query(`
      select w.id, w.clerk_org_id, w.created_at, array_remove(array_agg(m.clerk_user_id), null) as users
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
          where s.workspace_id = a.workspace_id and s.agreement_id = a.id and s.member_id is null) as outside_signer,
        exists (select 1 from public.agreement_signers s
          where s.workspace_id = a.workspace_id and s.agreement_id = a.id and s.member_id is not null
            and s.member_id <> a.sender_id) as colleague_signer,
        exists (select 1 from public.agreement_copy_recipients c
          where c.workspace_id = a.workspace_id and c.agreement_id = a.id) as copy_recipient
      from public.agreements a
      where a.sent_at is not null and not a.is_sample`)).rows;
  } catch (error) {
    fail("reading the database", error);
  } finally {
    await client.query("rollback").catch(() => {});
    await client.end().catch(() => {});
  }
  if (workspaces.length === 0) refuse("no workspaces are visible; the role may be filtered by row-level security");

  const end = until ? until.getTime() : Date.now();
  const kept = new Map();
  let excludedWorkspaces = 0;
  for (const w of workspaces) {
    if (new Date(w.created_at).getTime() >= end) continue;
    if (w.users.some((u) => skip.has(u))) { excludedWorkspaces++; continue; }
    kept.set(w.id, { created: new Date(w.created_at), members: memberCounts.get(w.clerk_org_id) ?? 0, outside: [] });
  }
  const sent = agreements.filter((a) => kept.has(a.workspace_id) && new Date(a.sent_at).getTime() < end);
  for (const a of sent) if (a.outside_signer) kept.get(a.workspace_id).outside.push(new Date(a.sent_at));

  const all = [...kept.values()];
  const withOutsideSigner = all.filter((w) => w.outside.length > 0);
  const threeWithin30 = all.filter((w) => w.outside.filter((t) => t - w.created <= 30 * DAY).length >= 3);
  const weekOld = sent.filter((a) => end - new Date(a.sent_at) >= 7 * DAY);
  const doneInWeek = weekOld.filter((a) => a.completed_at && new Date(a.completed_at) - new Date(a.sent_at) <= 7 * DAY);
  const teams = new Set([...kept].filter(([, w]) => w.members >= 2).map(([id]) => id));
  const teamSent = sent.filter((a) => teams.has(a.workspace_id));

  console.log(JSON.stringify({
    readAt: new Date().toISOString(),
    until: untilArg ?? null,
    excludedWorkspaces,
    workspaces: all.length,
    workspacesWithAnOutsideSigner: withOutsideSigner.length,
    ofThoseWithASecondMember: share(withOutsideSigner.filter((w) => w.members >= 2).length, withOutsideSigner.length),
    sentThreeToOutsideSignersWithin30Days: threeWithin30.length,
    ofThoseOnePerson: share(threeWithin30.filter((w) => w.members < 2).length, threeWithin30.length),
    agreementsSent: sent.length,
    agreementsCompleted: sent.filter((a) => a.status === "completed").length,
    completedWithin7DaysOfThoseSentAWeekBefore: share(doneInWeek.length, weekOld.length),
    withACopyRecipient: share(sent.filter((a) => a.copy_recipient).length, sent.length),
    teamAgreementsWithASignedInColleague: share(teamSent.filter((a) => a.colleague_signer).length, teamSent.length),
    sentFromALibraryDocument: share(sent.filter((a) => a.from_library).length, sent.length),
    sentFromATemplate: share(sent.filter((a) => a.from_template).length, sent.length),
    sentThroughAnAgent: share(sent.filter((a) => a.from_agent).length, sent.length),
  }, null, 1));
}

main().catch((error) => fail("computing totals", error));
