import crypto from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  registerResourceLookups,
  requireAgreementAccess,
  requireDocumentAccess,
  requireWorkspaceAccess,
} from "@/lib/auth/guards";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { connectDevDb, createAdminSupabaseForTest } from "./db-client";

describe("Workspaces and members SQL functions + cross-tenant boundary", () => {
  let db: Client;
  const createdWorkspaceIds: string[] = [];
  const runSuffix = crypto.randomBytes(6).toString("hex");

  beforeAll(async () => {
    db = await connectDevDb();
  });

  afterAll(async () => {
    if (db) {
      if (createdWorkspaceIds.length > 0) {
        await db.query(
          "delete from public.workspaces where id = any($1::uuid[])",
          [createdWorkspaceIds]
        );
      }
      await db.query(`delete from public.workspace_creation_usage
        where creator_hash in (sha256(convert_to($1, 'UTF8')), sha256(convert_to($2, 'UTF8')))`,
      [`user_cap${runSuffix}`, `user_other${runSuffix}`]);
      await db.query("delete from public.signup_source_counts where source = $1", [`fixture-race-${runSuffix}`]);
      await db.end();
    }
  });

  it("creates exactly one workspace row and counts the source once under 10 concurrent ensure_workspace calls", async () => {
    const supabase = createAdminSupabaseForTest();
    const clerkOrgId = `org_testRace${runSuffix}`;

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        supabase.rpc("ensure_workspace", { p_clerk_org_id: clerkOrgId, p_created_by: null, p_signup_source: `fixture-race-${runSuffix}` })
      )
    );

    for (const res of results) {
      expect(res.error).toBeNull();
      expect(res.data).toBeTruthy();
    }

    const ids = new Set(results.map((r) => r.data!.id));
    expect(ids.size).toBe(1);
    const workspaceId = results[0].data!.id;
    createdWorkspaceIds.push(workspaceId);

    const countRes = await db.query<{ cnt: string }>(
      "select count(*)::text as cnt from public.workspaces where clerk_org_id = $1",
      [clerkOrgId]
    );
    expect(countRes.rows[0].cnt).toBe("1");
    const totals = await db.query(`select s.day::text, s.count::int,
        (w.created_at at time zone 'Europe/Warsaw')::date::text as expected_day
      from public.signup_source_counts s cross join public.workspaces w
      where s.source = $1 and w.id = $2`, [`fixture-race-${runSuffix}`, workspaceId]);
    expect(totals.rows).toEqual([{ day: totals.rows[0]?.expected_day, expected_day: totals.rows[0]?.expected_day, count: 1 }]);
  });

  it("adds first workspace creations to separate daily source rows, even after retries or another workspace", async () => {
    const sourceA = `fixture-a-${runSuffix}`;
    const sourceB = `fixture-b-${runSuffix}`;
    await db.query("begin");
    try {
      await db.query("set local role service_role");
      const create = (org: string, creator: string, source: string) => db.query(
        "select id from public.ensure_workspace($1,$2,$3)", [`org_${org}${runSuffix}`, `user_${creator}${runSuffix}`, source]);
      const readTotals = () => db.query(`select day::text, source, count::int from public.signup_source_counts
        where source in ($1,$2) order by source`, [sourceA, sourceB]);
      const { rows: [{ day }] } = await db.query("select (now() at time zone 'Europe/Warsaw')::date::text as day");
      const first = await create("sourceOne", "sourceOne", sourceA);
      expect((await readTotals()).rows).toEqual([{ day, source: sourceA, count: 1 }]);
      expect((await create("sourceOne", "sourceOne", sourceB)).rows).toEqual(first.rows);
      await create("sourceSecondOrg", "sourceOne", sourceB);
      expect((await readTotals()).rows).toEqual([{ day, source: sourceA, count: 1 }]);
      await create("sourceTwo", "sourceTwo", sourceB);
      await create("sourceThree", "sourceThree", sourceA);
      expect((await readTotals()).rows).toEqual([{ day, source: sourceA, count: 2 }, { day, source: sourceB, count: 1 }]);

      const directCount = async () => (await db.query(`select coalesce(sum(count),0)::int as count
        from public.signup_source_counts where day = $1::date and source = 'direct'`, [day])).rows[0].count;
      const before = await directCount();
      await create("sourceInvalid", "sourceInvalid", "person@example.test");
      expect(await directCount()).toBe(before + 1);
      const { rows } = await db.query("select source from public.signup_source_counts where source like '%@%'");
      expect(rows).toEqual([]);
    } finally {
      await db.query("rollback");
    }
  });

  it("creates one workspace_member row under concurrency and updates signature style", async () => {
    const supabase = createAdminSupabaseForTest();
    const clerkOrgId = `org_testMember${runSuffix}`;
    const clerkUserId = `user_testMember${runSuffix}`;

    const wsRes = await supabase.rpc("ensure_workspace", {
      p_clerk_org_id: clerkOrgId,
    });
    expect(wsRes.error).toBeNull();
    const workspaceId = wsRes.data!.id;
    createdWorkspaceIds.push(workspaceId);

    const memberResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        supabase.rpc("ensure_workspace_member", {
          p_workspace_id: workspaceId,
          p_clerk_user_id: clerkUserId,
        })
      )
    );

    for (const res of memberResults) {
      expect(res.error).toBeNull();
      expect(res.data).toBeTruthy();
    }
    expect(new Set(memberResults.map((r) => r.data!.id)).size).toBe(1);

    const saved = await supabase.rpc("save_member_signature_style", {
      p_workspace_id: workspaceId,
      p_clerk_user_id: clerkUserId,
      p_style: "serif",
    });
    expect(saved.error).toBeNull();
    expect(saved.data?.saved_signature_style).toBe("serif");
    expect(saved.data?.saved_signature_picked_at).toBeTruthy();

    const invalidStyle = await supabase.rpc("save_member_signature_style", {
      p_workspace_id: workspaceId,
      p_clerk_user_id: clerkUserId,
      p_style: "comic-sans",
    });
    expect(invalidStyle.error).toBeTruthy();
    expect(invalidStyle.error?.code).toBe("PT400");
  });

  it("provisions at most three workspaces under concurrent requests from one creator", async () => {
    const supabase = createAdminSupabaseForTest();
    const creator = `user_cap${runSuffix}`;
    const organizations = Array.from({ length: 4 }, (_, index) => `org_cap${runSuffix}${index}`);
    const requests = await Promise.all(organizations.map((org) =>
      supabase.rpc("ensure_workspace", { p_clerk_org_id: org, p_created_by: creator })));
    const workspaces = requests.flatMap(({ data }) => data ? [data] : []);
    createdWorkspaceIds.push(...workspaces.map(({ id }) => id));
    expect(workspaces).toHaveLength(3);
    expect(workspaces.map(({ created_by_clerk_user_id }) => created_by_clerk_user_id)).toEqual(Array(3).fill(creator));
    expect(requests.filter(({ error }) => error?.message === "workspace_creation_limit")).toHaveLength(1);
    await db.query("delete from public.workspaces where id = $1", [workspaces[0].id]);
    expect(await supabase.rpc("ensure_workspace", {
      p_clerk_org_id: `org_afterClose${runSuffix}`, p_created_by: creator,
    })).toMatchObject({ error: { message: "workspace_creation_limit" } });
    const { data: invited } = await supabase.rpc("ensure_workspace", {
      p_clerk_org_id: `org_invited${runSuffix}`, p_created_by: `user_other${runSuffix}`,
    });
    expect(invited).toBeTruthy();
    createdWorkspaceIds.push(invited!.id);
    expect(await supabase.rpc("ensure_workspace_member", { p_workspace_id: invited!.id, p_clerk_user_id: creator }))
      .toMatchObject({ error: null, data: { workspace_id: invited!.id, clerk_user_id: creator } });
  });

  it("refuses malformed Clerk ids with PT400 and missing workspace with PT404", async () => {
    const supabase = createAdminSupabaseForTest();

    const badOrg = await supabase.rpc("ensure_workspace", {
      p_clerk_org_id: "not-an-org",
    });
    expect(badOrg.error?.code).toBe("PT400");
    expect(badOrg.error?.message).toBe("invalid_clerk_org_id");

    const missingWs = await supabase.rpc("ensure_workspace_member", {
      p_workspace_id: "00000000-0000-4000-8000-000000000000",
      p_clerk_user_id: `user_valid${runSuffix}`,
    });
    expect(missingWs.error?.code).toBe("PT404");
    expect(missingWs.error?.message).toBe("workspace_not_found");
  });

  it("refuses cross-tenant access between two real database workspaces with the same 404 as not-found", async () => {
    const supabase = createAdminSupabaseForTest();

    const wsA = await supabase.rpc("ensure_workspace", {
      p_clerk_org_id: `org_tenantA${runSuffix}`,
    });
    const wsB = await supabase.rpc("ensure_workspace", {
      p_clerk_org_id: `org_tenantB${runSuffix}`,
    });
    expect(wsA.error).toBeNull();
    expect(wsB.error).toBeNull();
    createdWorkspaceIds.push(wsA.data!.id, wsB.data!.id);

    const memA = await supabase.rpc("ensure_workspace_member", {
      p_workspace_id: wsA.data!.id,
      p_clerk_user_id: `user_tenantA${runSuffix}`,
    });
    const memB = await supabase.rpc("ensure_workspace_member", {
      p_workspace_id: wsB.data!.id,
      p_clerk_user_id: `user_tenantB${runSuffix}`,
    });
    expect(memA.error).toBeNull();
    expect(memB.error).toBeNull();

    const callerA: VerifiedMemberAuth = {
      kind: "active",
      clerkUserId: `user_tenantA${runSuffix}`,
      clerkOrgId: `org_tenantA${runSuffix}`,
      orgRole: "org:admin",
      workspaceId: wsA.data!.id,
      workspaceTimezone: wsA.data!.timezone,
      memberId: memA.data!.id,
    };

    registerResourceLookups({
      agreement: async (publicId) =>
        publicId === "agr_owned_by_B"
          ? { id: "agr-b", publicId, workspaceId: wsB.data!.id }
          : null,
      document: async (publicId) =>
        publicId === "doc_owned_by_B"
          ? { id: "doc-b", publicId, workspaceId: wsB.data!.id }
          : null,
    });

    expect(() =>
      requireWorkspaceAccess(wsB.data!.id, callerA, "agreements:read")
    ).toThrow(/Not found/);

    await expect(
      requireAgreementAccess("agr_owned_by_B", callerA, "agreements:read")
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    await expect(
      requireDocumentAccess("doc_owned_by_B", callerA, "documents:read")
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });
});
