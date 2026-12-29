import "server-only";

import { AgreementClosedError, AuthzError, createNotFoundAuthzError } from "./errors";
import { hasPermission, type Permission } from "./permissions";
import type { VerifiedMemberAuth } from "./session";
import { hashSignerToken, isPlausibleSignerToken } from "./signer-token";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow } from "@/lib/supabase/types";
import { isPublicId } from "@/lib/data/real/public-id";
import { signingClosure } from "@/lib/domain/agreement-closure";

export interface ResolvedAgreementRef {
  readonly id: string;
  readonly publicId: string;
  readonly workspaceId: string;
}

export interface ResolvedDocumentRef {
  readonly id: string;
  readonly publicId: string;
  readonly workspaceId: string;
}

export type SignerAgreementState = AgreementRow["status"];

export interface ResolvedSignerRecord {
  readonly signerId: string;
  readonly agreementId: string;
  readonly workspaceId: string;
  readonly agreementStatus: SignerAgreementState;
  readonly agreement?: AgreementRow;
  readonly identityVersion?: number;
}

export interface VerifiedSignerAuth {
  readonly kind: "signer";
  readonly signerId: string;
  readonly agreementId: string;
  readonly workspaceId: string;
  readonly agreement?: AgreementRow;
  readonly identityVersion?: number;
}

export type AgreementLookupFn = (
  publicId: string
) => Promise<ResolvedAgreementRef | null>;
export type DocumentLookupFn = (
  publicId: string
) => Promise<ResolvedDocumentRef | null>;
export type SignerTokenLookupFn = (
  tokenHash: string
) => Promise<ResolvedSignerRecord | null>;

let agreementLookup: AgreementLookupFn = (id) => lookupResource("agreements", id);
let documentLookup: DocumentLookupFn = (id) => lookupResource("documents", id);
let signerTokenLookup: SignerTokenLookupFn = async (tokenHash) => {
  const db = getSupabaseAdmin();
  const { data: signer, error } = await db.from("agreement_signers")
    .select("id, agreement_id, workspace_id, identity_version, agreements!inner(*)")
    .eq("token_hash", tokenHash).is("member_id", null).maybeSingle();
  if (error) throw new Error("Could not resolve signing link.");
  if (!signer) {
    const revoked = await db.from("revoked_signing_links").select("token_hash").eq("token_hash", tokenHash).maybeSingle();
    if (revoked.error) throw new Error("Could not resolve signing link.");
    if (revoked.data) throw new AgreementClosedError({ status: "replaced" });
    return null;
  }
  return {
    signerId: signer.id, agreementId: signer.agreement_id,
    workspaceId: signer.workspace_id, agreementStatus: signer.agreements.status, agreement: signer.agreements,
    identityVersion: signer.identity_version,
  };
};

async function lookupResource(table: "agreements" | "documents", id: string) {
  if (!isPublicId(id)) return null;
  const { data, error } = await getSupabaseAdmin().from(table)
    .select("id, workspace_id").eq("id", id).maybeSingle();
  if (error) throw new Error("Could not resolve resource.");
  return data ? { id: data.id, publicId: data.id, workspaceId: data.workspace_id } : null;
}

export function registerResourceLookups(lookups: {
  agreement?: AgreementLookupFn;
  document?: DocumentLookupFn;
  signerToken?: SignerTokenLookupFn;
}): void {
  if (lookups.agreement) agreementLookup = lookups.agreement;
  if (lookups.document) documentLookup = lookups.document;
  if (lookups.signerToken) signerTokenLookup = lookups.signerToken;
}

/**
 * Function 1a: Resolve an agreement from its unguessable public URL id.
 * Returns null if not found. Callers then pass workspaceId to requireWorkspaceAccess.
 */
export async function resolveAgreement(
  publicId: string
): Promise<ResolvedAgreementRef | null> {
  const trimmed = publicId.trim();
  if (!trimmed) return null;
  return agreementLookup(trimmed);
}

/**
 * Function 1b: Resolve a document from its unguessable public URL id.
 * Returns null if not found. Callers then pass workspaceId to requireWorkspaceAccess.
 */
export async function resolveDocument(
  publicId: string
): Promise<ResolvedDocumentRef | null> {
  const trimmed = publicId.trim();
  if (!trimmed) return null;
  return documentLookup(trimmed);
}

/**
 * Function 2: Verify an anonymous signer link token by its SHA-256 hash.
 * Never reads member session claims; enforces agreement state on every entry point.
 */
export async function requireSigner(
  rawToken: string
): Promise<VerifiedSignerAuth> {
  const trimmed = rawToken.trim();
  if (!isPlausibleSignerToken(trimmed)) {
    throw createNotFoundAuthzError();
  }
  const tokenHash = hashSignerToken(trimmed);
  const record = await signerTokenLookup(tokenHash);
  if (!record) {
    throw createNotFoundAuthzError();
  }
  const closure = signingClosure(record.agreementStatus, record.agreement?.title, record.agreement?.closed_by_name,
    record.agreement?.expires_at, Boolean(record.agreement?.completion_event_id));
  if (closure) throw new AgreementClosedError(closure, record.agreement);
  if (record.agreementStatus !== "waiting") {
    throw createNotFoundAuthzError();
  }
  return {
    kind: "signer",
    signerId: record.signerId,
    agreementId: record.agreementId,
    workspaceId: record.workspaceId,
    ...(record.identityVersion !== undefined && { identityVersion: record.identityVersion }),
    ...(record.agreement && { agreement: record.agreement }),
  };
}

/**
 * Function 3: Enforce workspace ownership and permission for a member request.
 * Not-owned returns the exact same 404 as not-found (AGENTS.md § 2.4 & saas-authorization).
 */
export function requireWorkspaceAccess(
  workspaceId: string,
  caller: VerifiedMemberAuth | null | undefined,
  permission: Permission
): VerifiedMemberAuth {
  if (!caller) {
    throw new AuthzError("UNAUTHENTICATED", 401, "Sign in to continue.");
  }
  if (!workspaceId || caller.workspaceId !== workspaceId) {
    throw createNotFoundAuthzError();
  }
  if (!hasPermission(caller.orgRole, permission)) {
    throw new AuthzError(
      "FORBIDDEN",
      403,
      "You don't have permission for this action."
    );
  }
  return caller;
}

/**
 * Helper combining resolveAgreement + requireWorkspaceAccess so not-found and
 * not-owned produce the exact same 404.
 */
export async function requireAgreementAccess(
  publicId: string,
  caller: VerifiedMemberAuth | null | undefined,
  permission: Permission
): Promise<{ agreement: ResolvedAgreementRef; auth: VerifiedMemberAuth }> {
  if (!caller) {
    throw new AuthzError("UNAUTHENTICATED", 401, "Sign in to continue.");
  }
  const agreement = await resolveAgreement(publicId);
  if (!agreement) {
    throw createNotFoundAuthzError();
  }
  const verified = requireWorkspaceAccess(
    agreement.workspaceId,
    caller,
    permission
  );
  return { agreement, auth: verified };
}

/**
 * Helper combining resolveDocument + requireWorkspaceAccess so not-found and
 * not-owned produce the exact same 404.
 */
export async function requireDocumentAccess(
  publicId: string,
  caller: VerifiedMemberAuth | null | undefined,
  permission: Permission
): Promise<{ document: ResolvedDocumentRef; auth: VerifiedMemberAuth }> {
  if (!caller) {
    throw new AuthzError("UNAUTHENTICATED", 401, "Sign in to continue.");
  }
  const doc = await resolveDocument(publicId);
  if (!doc) {
    throw createNotFoundAuthzError();
  }
  const verified = requireWorkspaceAccess(doc.workspaceId, caller, permission);
  return { document: doc, auth: verified };
}
