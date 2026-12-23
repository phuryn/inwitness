import "server-only";

import type { getSupabaseAdmin } from "@/lib/supabase/server";

export async function ensureWorkspace(
  db: ReturnType<typeof getSupabaseAdmin>,
  organizationId: string,
  createdBy: string | null,
  signupSource = "agent",
) {
  const { data, error } = await db.rpc("ensure_workspace", {
    p_clerk_org_id: organizationId, p_created_by: createdBy, p_signup_source: signupSource,
  });
  if (error?.code === "PT410") return "closing" as const;
  if (error?.code === "PT429") return "limit-reached" as const;
  if (error || !data) throw new Error("Failed to resolve workspace.");
  return data;
}
