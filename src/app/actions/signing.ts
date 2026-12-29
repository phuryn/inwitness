"use server";

import { headers } from "next/headers";
import { t } from "@/i18n";
import type { ActionResult } from "@/lib/actions/client";
import { AgreementClosedError, AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireSigner } from "@/lib/auth/guards";
import { verifySession } from "@/lib/auth/session";
import type { SigningAccess, SigningFieldSave, SigningSession, SigningSessionLookup } from "@/lib/data/types";
import { AgreementInputError, requireMutationOrigin } from "@/lib/data/real/request";
import { consentToSigning, declineSigning, finishSigning, listSigningStyles, markSigningOpened, openSigning, requireMemberSigner, saveSigning, SigningTurnError } from "@/lib/data/real/signing";
import { SigningInputError, signingOperationSchema } from "@/lib/data/real/signing-validation";
import { scheduleAgreementUpdates } from "@/lib/email/signing-outbox";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { SigningClosure } from "@/lib/domain/agreement-closure";
import { closedSigningNotice } from "@/lib/data/real/agreement-closure";

type ResolveSigner = () => ReturnType<typeof requireMemberSigner>;

async function memberSigner(agreementId: string, verify = verifySession) {
  const session = await verify();
  if (session.kind !== "active" || typeof agreementId !== "string") throw createNotFoundAuthzError();
  return requireMemberSigner(agreementId, session);
}

function tokenSigner(token: string) {
  if (typeof token !== "string") throw createNotFoundAuthzError();
  return requireSigner(token);
}

async function lookup(resolve: ResolveSigner): Promise<ActionResult<SigningSessionLookup>> {
  try {
    const evidence = await headers();
    requireMutationOrigin(evidence);
    const session = await openSigning(await resolve(), evidence);
    return { ok: true, data: { state: "active", session } };
  } catch (error) {
    if (error instanceof SigningTurnError) return { ok: true, data: { state: "waiting-turn", ...error.details } };
    if (error instanceof AgreementClosedError) return { ok: true, data: { state: "closed", closure: await closedSigningNotice(error) } };
    if (error instanceof AuthzError && error.status === 410) {
      try { await resolve(); }
      catch (closed) {
        if (closed instanceof AgreementClosedError) return { ok: true, data: { state: "closed", closure: await closedSigningNotice(closed) } };
      }
      return { ok: false, error: error.message };
    }
    if (error instanceof AuthzError && error.status === 404) return { ok: true, data: { state: "not-found" } };
    return { ok: false, error: t("auth.actionFailed") };
  }
}

async function mutate(resolve: ResolveSigner, operation: unknown): Promise<ActionResult<SigningSession | SigningFieldSave>> {
  const parsed = signingOperationSchema.safeParse(operation);
  if (!parsed.success) return { ok: false, error: t("b3.invalidField") };
  try {
    const evidence = await headers();
    requireMutationOrigin(evidence);
    const actor = await resolve();
    const input = parsed.data;
    if (input.kind === "consent") return { ok: true, data: await consentToSigning(actor, evidence) };
    if (input.kind === "finish") {
      const { session, row } = await finishSigning(actor, input.revision, evidence);
      scheduleAgreementUpdates(row);
      return { ok: true, data: session };
    }
    return { ok: true, data: await saveSigning(actor, input.revision, input, evidence) };
  } catch (error) {
    return { ok: false, error: error instanceof AuthzError || error instanceof SigningInputError
      ? error.message : t("auth.actionFailed") };
  }
}

export async function openInvitationAction(token: string) {
  return lookup(() => tokenSigner(token));
}

async function recordOpened(resolve: ResolveSigner): Promise<ActionResult<null>> {
  try {
    const evidence = await headers();
    requireMutationOrigin(evidence);
    await markSigningOpened(await resolve(), evidence);
    return { ok: true, data: null };
  } catch (error) {
    return { ok: false, error: error instanceof AuthzError || error instanceof SigningInputError
      ? error.message : t("auth.actionFailed") };
  }
}

export async function recordInvitationOpenedAction(token: string) {
  return recordOpened(() => tokenSigner(token));
}

export async function recordMemberSigningOpenedAction(agreementId: string) {
  return recordOpened(() => memberSigner(agreementId));
}

export async function openMemberSigningAction(agreementId: string) {
  return lookup(() => memberSigner(agreementId));
}

export async function updateInvitationAction(token: string, operation: unknown) {
  return mutate(() => tokenSigner(token), operation);
}

export async function signingStylesAction(access: SigningAccess) {
  try {
    requireMutationOrigin(await headers());
    const actor = access?.kind === "token" ? await tokenSigner(access.token) : await memberSigner(access?.agreementId);
    return { ok: true as const, data: await listSigningStyles(actor) };
  } catch (error) {
    return { ok: false as const, error: error instanceof AuthzError ? error.message : t("auth.actionFailed") };
  }
}

async function decline(resolve: ResolveSigner, reason: unknown): Promise<ActionResult<SigningClosure>> {
  try {
    const incoming = await headers();
    requireMutationOrigin(incoming);
    const row = await declineSigning(await resolve(), reason, incoming);
    scheduleAgreementUpdates(row);
    return { ok: true, data: await closedSigningNotice({
      closure: { status: "declined", title: row.title, closedByName: row.closed_by_name ?? undefined }, sender: row,
    }) };
  } catch (error) {
    if (error instanceof AgreementClosedError) return { ok: true, data: await closedSigningNotice(error) };
    return { ok: false, error: error instanceof AuthzError || error instanceof AgreementInputError
      ? error.message : t("auth.actionFailed") };
  }
}

export async function declineInvitationAction(token: string, reason: unknown) {
  return decline(() => tokenSigner(token), reason);
}

export async function declineMemberSigningAction(agreementId: string, reason: unknown) {
  return decline(() => memberSigner(agreementId), reason);
}

export async function updateMemberSigningAction(agreementId: string, operation: unknown) {
  let memberSession: ReturnType<typeof verifySession> | undefined;
  const verify = () => memberSession ??= verifySession();
  const result = await mutate(() => memberSigner(agreementId, verify), operation);
  if (!result.ok || !("signer" in result.data) || !result.data.signer.isOrgMember) return result;
  const edit = signingOperationSchema.safeParse(operation);
  if (!edit.success || edit.data.kind !== "style" || result.data.signerSavedStyle === edit.data.style) return result;
  const session = await verify();
  if (session.kind !== "active" || session.workspaceId !== result.data.organization.id) return result;
  const { error } = await getSupabaseAdmin().rpc("save_member_signature_style", {
    p_workspace_id: session.workspaceId, p_clerk_user_id: session.clerkUserId, p_style: edit.data.style,
  });
  if (!error) result.data.signerSavedStyle = edit.data.style;
  return result;
}
