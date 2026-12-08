import { createClerkClient } from "@clerk/backend";
import { loadDevDbOperatorEnv } from "../../scripts/test-integration.mjs";
import { connectDevDb } from "../integration/db-client.ts";

const [workspaceId, organizationId, userId, email, operation = "clean"] = process.argv.slice(2);
const secretKey = process.env.CLERK_SECRET_KEY;
if (!secretKey?.startsWith("sk_test_") ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspaceId) ||
    !/^org_[a-z0-9]+$/i.test(organizationId) || !/^user_[a-z0-9]+$/i.test(userId) ||
    !/^inwitness-p5(?:s2|s3)?-admin-[0-9a-f]{8}-[0-9a-f]{3}\+clerk_test@example\.com$/.test(email) ||
    !["clean", "pause-sends", "restore-sends", "abuse-pause", "abuse-unpause"].includes(operation) ||
    (["pause-sends", "restore-sends"].includes(operation) && !email.startsWith("inwitness-p5s2-admin-")) ||
    (operation.startsWith("abuse-") && !email.startsWith("inwitness-p5s3-admin-"))) {
  throw new Error("Cleanup requires a disposable P5 development workspace and its test owner.");
}

const clerk = createClerkClient({ secretKey });
const [user, memberships] = await Promise.all([
  clerk.users.getUser(userId),
  clerk.users.getOrganizationMembershipList({ userId }),
]);
if (!user.emailAddresses.some((address) => address.emailAddress === email) ||
    !memberships.data.some((membership) => membership.organization.id === organizationId && membership.role === "org:admin")) {
  throw new Error("Clerk did not confirm the disposable workspace owner.");
}

loadDevDbOperatorEnv();
const db = await connectDevDb();
try {
  await db.query("begin");
  const owned = await db.query(`select w.id from public.workspaces w
    join public.workspace_members m on m.workspace_id = w.id
    where w.id = $1 and w.clerk_org_id = $2 and m.clerk_user_id = $3 for update of w`,
  [workspaceId, organizationId, userId]);
  if (owned.rowCount !== 1) throw new Error("The disposable workspace and Clerk owner did not match.");
  if (operation === "pause-sends") {
    await db.query(
      "insert into public.workspace_agreement_limits (workspace_id, daily_limit) values ($1,0) on conflict (workspace_id) do update set daily_limit = 0",
      [workspaceId],
    );
  } else if (operation === "restore-sends") {
    await db.query("delete from public.workspace_agreement_limits where workspace_id = $1", [workspaceId]);
  } else if (operation === "abuse-pause") {
    await db.query("select public.pause_workspace_sending($1, $2)", [workspaceId, "Disposable browser test report"]);
  } else if (operation === "abuse-unpause") {
    await db.query("select public.unpause_workspace_sending($1)", [workspaceId]);
  } else {
    // Evidence references earlier senders, so remove agreements before member rows.
    await db.query("delete from public.agreements where workspace_id = $1", [workspaceId]);
    await db.query("delete from public.workspaces where id = $1", [workspaceId]);
  }
  await db.query("commit");
} finally {
  await db.end();
}
