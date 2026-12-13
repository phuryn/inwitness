import "server-only";

import { deleteClerkOrganization, type VerifiedMemberAuth } from "@/lib/auth/session";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { ErasureJob } from "@/lib/supabase/types";
import { PROOF_BUCKET } from "@/lib/domain/library-files";
import { DOCUMENT_BUCKET, stagedPath } from "./documents";
import { checkDb } from "./request";

const pageSize = 100;
// Supabase signed upload URLs last two hours. Recheck after the last ones
// issued before the database deletion have expired.
const uploadWindow = 125 * 60_000;

function documentBucket() {
  return getSupabaseAdmin().storage.from(DOCUMENT_BUCKET);
}

async function erasePrefix(bucket: ReturnType<typeof documentBucket>, prefix: string, deadline: number) {
  while (Date.now() < deadline) {
    const { data: entries, error } = await bucket.list(prefix.slice(0, -1), { limit: pageSize, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    if (!entries.length) return;
    const files = entries.filter((entry) => entry.id).map((entry) => prefix + entry.name);
    if (files.length) {
      const removed = await bucket.remove(files);
      if (removed.error) throw removed.error;
    }
    for (const entry of entries.filter((item) => !item.id)) await erasePrefix(bucket, prefix + entry.name + "/", deadline);
  }
  throw new Error("File erasure will continue on the next pass.");
}

export async function processErasure(
  job: ErasureJob, removeOrganization: (id: string) => Promise<void> = deleteClerkOrganization, deadline = Infinity,
) {
  const db = getSupabaseAdmin();
  const files = job.paths.filter((path) => !path.endsWith("/"));
  const prefixes = job.paths.filter((path) => path.endsWith("/"));
  const bucket = documentBucket();
  const proofs = db.storage.from(PROOF_BUCKET);
  if (files.length) {
    const removed = await bucket.remove(files);
    if (removed.error) throw removed.error;
    const removedProofs = await proofs.remove(files);
    if (removedProofs.error) throw removedProofs.error;
  }
  for (const prefix of prefixes) {
    await erasePrefix(bucket, prefix, deadline);
    await erasePrefix(proofs, prefix, deadline);
  }
  if (job.clerk_org_id) await removeOrganization(job.clerk_org_id);
  const scope = { id: job.id, workspace_id: job.workspace_id, next_at: job.next_at };
  if (!job.resweep_at) {
    const next = new Date(Math.max(Date.now(), Date.parse(job.next_at)) + uploadWindow).toISOString();
    checkDb((await db.from("erasure_jobs").update({ clerk_org_id: null, next_at: next, resweep_at: next }).match(scope)).error);
  } else {
    checkDb((await db.from("erasure_jobs").delete().match(scope)).error);
  }
}

async function eraseQueued(workspaceId: string, id: string, removeOrganization?: (id: string) => Promise<void>) {
  const { data, error } = await getSupabaseAdmin().from("erasure_jobs").select()
    .eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  checkDb(error);
  // The committed job is ready for its first pass, even if the web clock is behind Postgres.
  if (!data || data.resweep_at) return true;
  try {
    await processErasure(data, removeOrganization, Date.now() + 8_000);
    return true;
  } catch {
    // The existing private scheduler resumes from this durable job.
    return false;
  }
}

export async function deleteAgreement(auth: VerifiedMemberAuth, id: string, confirmed: boolean) {
  requireWorkspaceAccess(auth.workspaceId, auth, "agreements:write");
  const { error } = await getSupabaseAdmin().rpc("erase_agreement", {
    p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
    p_agreement_id: id, p_org_role: auth.orgRole, p_confirmed: confirmed,
  });
  checkDb(error);
  return eraseQueued(auth.workspaceId, id);
}

export async function closeOrganization(auth: VerifiedMemberAuth, removeOrganization?: (id: string) => Promise<void>) {
  requireWorkspaceAccess(auth.workspaceId, auth, "organization:manage");
  const { error } = await getSupabaseAdmin().rpc("begin_workspace_erasure", {
    p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
    p_clerk_org_id: auth.clerkOrgId, p_org_role: auth.orgRole,
  });
  checkDb(error);
  return eraseQueued(auth.workspaceId, auth.workspaceId, removeOrganization);
}

export async function drainErasureJobs() {
  const db = getSupabaseAdmin();
  const deadline = Date.now() + 8_000;
  const { data, error } = await db.from("erasure_jobs").select().lte("next_at", new Date().toISOString())
    .order("next_at").limit(15);
  checkDb(error);
  for (const job of data ?? []) {
    if (Date.now() >= deadline) break;
    try {
      await processErasure(job, undefined, deadline);
    } catch {
      const next = new Date(Date.now() + 5 * 60_000).toISOString();
      checkDb((await db.from("erasure_jobs").update({ next_at: next })
        .match({ id: job.id, next_at: job.next_at })).error);
    }
  }
}

export async function sweepAbandonedUploads() {
  const { data: paths, error } = await getSupabaseAdmin().rpc("stale_upload_objects");
  checkDb(error);
  if (paths?.length) {
    const { error: removeError } = await documentBucket().remove(paths);
    checkDb(removeError);
  }
}

export async function sweepExpiredDocumentRenders() {
  const db = getSupabaseAdmin();
  const now = new Date().toISOString();
  const { data, error } = await db.from("mcp_document_renders").select("id, workspace_id")
    .lte("expires_at", now).order("expires_at").limit(500);
  checkDb(error);
  const rows = data ?? [];
  const failures: unknown[] = [];
  for (let offset = 0; offset < rows.length; offset += 50) {
    const batch = rows.slice(offset, offset + 50);
    try {
      const removed = await documentBucket().remove(batch.map(({ id, workspace_id }) => stagedPath(workspace_id, id, "pdf")));
      checkDb(removed.error);
      checkDb((await db.from("mcp_document_renders").delete().lte("expires_at", now).in("id", batch.map(({ id }) => id))).error);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Could not sweep all expired renders.");
}
