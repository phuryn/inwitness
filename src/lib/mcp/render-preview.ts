import "server-only";

import { timingSafeEqual } from "node:crypto";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { fetchDocumentObject, stagedPath, verifyDocumentFingerprint } from "@/lib/data/real/documents";
import { checkDb } from "@/lib/data/real/request";
import { getServerEnv } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { McpDocumentRenderRow } from "@/lib/supabase/types";
import { opaqueKey } from "./access";

export function renderPreviewPath(id: string) {
  return `/agreements/previews/${encodeURIComponent(id)}`;
}

// Bound to the signed-in member so the original link can still show the
// expired state after the scheduled job has deleted the render row.
function previewProof(auth: VerifiedMemberAuth, id: string) {
  return opaqueKey("render-preview", JSON.stringify([auth.workspaceId, auth.memberId, id]));
}

export function documentPreviewUrl(auth: VerifiedMemberAuth, id: string) {
  const url = new URL(renderPreviewPath(id), getServerEnv().APP_BASE_URL);
  url.searchParams.set("preview", previewProof(auth, id));
  return url.href;
}

export function validPreviewProof(auth: VerifiedMemberAuth, id: string, proof: unknown) {
  return typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) &&
    timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(previewProof(auth, id), "hex"));
}

// The receipt stores an opaque intent in a text column. The render prefix
// identifies the source while the HMAC still checks every retry argument.
export function renderReceiptPrefix(id: string) {
  return `document:${id}:`;
}

export async function renderWasSent(row: McpDocumentRenderRow) {
  const result = await getSupabaseAdmin().from("mcp_send_requests").select("sent_at")
    .eq("workspace_id", row.workspace_id).gt("sent_at", row.created_at)
    .like("intent_hash", renderReceiptPrefix(row.id) + "%").limit(1).maybeSingle();
  checkDb(result.error);
  return Boolean(result.data);
}

export async function readOwnedRender(auth: VerifiedMemberAuth, id: string) {
  const result = await getSupabaseAdmin().from("mcp_document_renders").select()
    .eq("workspace_id", auth.workspaceId).eq("creator_id", auth.memberId).eq("id", id).maybeSingle();
  checkDb(result.error);
  return result.data;
}

export async function renderIsUnavailable(row: McpDocumentRenderRow) {
  return Date.parse(row.expires_at) <= Date.now() || await renderWasSent(row);
}

export async function readRenderPdf(row: McpDocumentRenderRow) {
  const response = await fetchDocumentObject(stagedPath(row.workspace_id, row.id, "pdf"), "Could not read the render.");
  const pdf = new Uint8Array(await response.arrayBuffer());
  verifyDocumentFingerprint(pdf, row.pdf_sha256);
  return pdf;
}
