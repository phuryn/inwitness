import "server-only";

import { t } from "@/i18n";
import { CONSENT_VERSION } from "@/i18n/en";
import { AgreementClosedError, AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireAgreementAccess, type VerifiedSignerAuth } from "@/lib/auth/guards";
import { getMemberProfile, getStoredMemberProfile, type MemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { generateSignerToken, hashSignerToken } from "@/lib/auth/signer-token";
import type { Member, SignatureStyle, SigningFieldSave, SigningSession, SigningTurnDetails } from "@/lib/data/types";
import type { DrawnAdoption } from "@/lib/domain/drawn-signature";
import { normalizeEmail } from "@/lib/domain/rules";
import { isHandwritingStyle } from "@/lib/domain/signature-styles";
import { scheduleAgreementUpdates } from "@/lib/email/signing-outbox";
import { validatePrintableNameForPdf } from "@/lib/pdf/fit";
import { handwritingStyleCovers, handwritingStylesFor } from "@/lib/pdf/signature-styles-node";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, SignerScope } from "@/lib/supabase/types";
import { completeAgreement, readAgreementRow, SealUnavailableError } from "./completion";
import { documentView, frozenPdfResponse } from "./documents";
import { checkDb, eventContext } from "./request";
import { fieldView, publicSignerColumns, signerView } from "./signing-projection";
import { legacySignerProfile } from "./signer-profiles";
import { projectSignerField, SigningInputError, validateEditableValue, validateFinish } from "./signing-validation";
import { agreementClosedError, commitAgreementClosure } from "./agreement-closure";
import { validateDrawing } from "./drawn-signature";
import { committedFieldViews } from "./committed-drawings";
import { waitingSignerPredecessors } from "./visibility";

type Signer = Omit<VerifiedSignerAuth, "kind"> & { memberId?: string; invitedMember?: Member; timeZone?: string };
type Evidence = Pick<Headers, "get">;

function scope(actor: Signer): SignerScope & { p_identity_version: number } {
  return { p_workspace_id: actor.workspaceId, p_agreement_id: actor.agreementId, p_signer_id: actor.signerId,
    p_identity_version: actor.identityVersion ?? 0 };
}

export class SigningTurnError extends AuthzError {
  constructor(readonly details: SigningTurnDetails) {
    super("SIGNING_TURN_PENDING", 423, t("order.notYourTurn"));
  }
}

function requireWaiting(row: AgreementRow, timeZone?: string) {
  const closed = agreementClosedError(row, timeZone);
  if (closed) throw closed;
  if (row.status !== "waiting") throw createNotFoundAuthzError();
}

export async function requireMemberSigner(agreementId: string, auth: VerifiedMemberAuth): Promise<Signer> {
  const { agreement } = await requireAgreementAccess(agreementId, auth, "agreements:write");
  const db = getSupabaseAdmin();
  const workspaceId = auth.workspaceId;
  const own = await db.from("agreement_signers").select("id, identity_version")
    .eq("workspace_id", workspaceId).eq("agreement_id", agreement.id).eq("member_id", auth.memberId).maybeSingle();
  checkDb(own.error);
  let signer = own.data;
  if (!signer) {
    const { member } = await getMemberProfile(auth);
    if (!member.emailVerified || !member.email) throw createNotFoundAuthzError();
    const invited = await db.from("agreement_signers").select("id, identity_version")
      .eq("workspace_id", workspaceId).eq("agreement_id", agreement.id)
      .is("member_id", null).eq("email", normalizeEmail(member.email)).maybeSingle();
    checkDb(invited.error);
    signer = invited.data;
  }
  if (!signer) throw createNotFoundAuthzError();
  const row = await readAgreementRow(workspaceId, agreement.id);
  requireWaiting(row, auth.workspaceTimezone);
  return {
    workspaceId, agreementId: agreement.id, signerId: signer.id, memberId: auth.memberId, agreement: row,
    identityVersion: signer.identity_version,
    timeZone: auth.workspaceTimezone,
    invitedMember: (await getMemberProfile(auth)).member,
  };
}

async function activity(actor: Signer, kind: "opened" | "consented", evidence: Evidence) {
  const { error } = await getSupabaseAdmin().rpc("record_signer_activity", {
    ...scope(actor), ...eventContext(evidence), p_kind: kind,
    p_actor_member_id: actor.memberId ?? null, p_consent_version: CONSENT_VERSION,
  });
  checkSigningDb(error);
}

function checkSigningDb(error: { code?: string; message: string } | null) {
  if (error?.code === "PT410" && error.message === "signer_changed") throw new AgreementClosedError({ status: "replaced" });
  if (error?.code === "PT410") throw new AuthzError("AGREEMENT_CLOSED", 410, t("closure.signingClosed"));
  if (error?.code === "PT423") throw new AuthzError("SIGNING_TURN_PENDING", 423, t("order.notYourTurn"));
  if (error?.code === "PT409") throw new SigningInputError(t(
    error.message === "stale_signing_draft" ? "b3.staleSigning" : "b3.signingUnavailable",
  ));
  if (error?.code === "PT400") throw new SigningInputError(t("b3.invalidField"));
  checkDb(error);
}

async function getDraft(actor: Signer) {
  const { data, error } = await getSupabaseAdmin().from("agreement_signing_drafts").select()
    .eq("workspace_id", actor.workspaceId).eq("agreement_id", actor.agreementId)
    .eq("signer_id", actor.signerId).eq("identity_version", actor.identityVersion ?? 0).maybeSingle();
  checkDb(error);
  return data;
}

function signerEvents(actor: Signer) {
  return getSupabaseAdmin().from("agreement_events").select("signer_id, kind, at, identity_version")
    .eq("workspace_id", actor.workspaceId).eq("agreement_id", actor.agreementId)
    .eq("signer_id", actor.signerId).eq("identity_version", actor.identityVersion ?? 0).in("kind", ["opened", "consented"]);
}

function committedBy(commit: string, finish: string) {
  const byMillisecond = Date.parse(commit) - Date.parse(finish);
  // Postgres keeps sub-millisecond precision that Date.parse discards.
  const fraction = (time: string) => (time.match(/\.(\d+)/)?.[1] ?? "").padEnd(6, "0");
  return byMillisecond < 0 || (byMillisecond === 0 && fraction(commit) <= fraction(finish));
}

async function loadSession(
  actor: Signer, row: AgreementRow, profile?: MemberProfile,
): Promise<SigningSession> {
  const db = getSupabaseAdmin();
  const { workspaceId, agreementId, signerId } = actor;
  const [sender, document, signers, fields, events, draft] = await Promise.all([
    profile ?? getStoredMemberProfile(workspaceId, row.sender_id),
    db.from("documents").select().eq("workspace_id", workspaceId).eq("id", row.document_id).single(),
    db.from("agreement_signers").select(publicSignerColumns)
      .eq("workspace_id", workspaceId).eq("agreement_id", agreementId).order("position"),
    db.from("agreement_fields").select().eq("workspace_id", workspaceId).eq("agreement_id", agreementId).order("position"),
    signerEvents(actor),
    getDraft(actor),
  ]);
  for (const result of [document, signers, fields, events]) checkDb(result.error);
  const people = await Promise.all((signers.data ?? []).map(async (signer) =>
    signerView(signer, await legacySignerProfile(signer,
      signer.member_id === actor.invitedMember?.id ? actor.invitedMember : sender.member), events.data ?? [])));
  const signer = people.find((s) => s.id === signerId);
  if (!signer || !document.data) throw createNotFoundAuthzError();
  if ((signer.identityVersion ?? 0) !== (actor.identityVersion ?? 0)) throw new AgreementClosedError({ status: "replaced" });
  const signingMember = actor.invitedMember;
  if (signingMember) signer.isOrgMember = true;
  const finish = row.status === "completed" ? undefined : signer.signedAt;
  const visibleFields = (fields.data ?? []).filter(({ signer_id, filled_at }) =>
    !finish || signer_id === signerId || (filled_at && committedBy(filled_at, finish)));
  const allFields = await committedFieldViews(row, visibleFields);
  const ownFields = allFields.filter((field) => field.signerId === signerId);
  const peers = people.map(({ id, name, initials, colorSlot, status, signedAt, adoptedStyle }) => ({
    id, name, initials, colorSlot, status, signedAt, adoptedStyle,
  }));
  if (draft?.adopted_style) signer.adoptedStyle = draft.adopted_style;
  return {
    agreement: {
      id: row.id, code: row.reference, title: row.title, status: row.status === "completed" ? "completed" : "waiting",
      isSample: row.is_sample, senderName: sender.member.name, senderFirstName: sender.member.firstName,
      signInOrder: row.sign_in_order === true,
      senderEmail: sender.member.email, document: documentView(document.data), signers: peers,
    },
    organization: sender.organization, signer,
    myFields: signer.signedAt ? ownFields
      : ownFields.map((field) => projectSignerField(field, signer, draft?.field_values ?? {},
        draft?.adopted_style ?? null, draft?.drawn_adoption ?? undefined)),
    otherCommittedFields: allFields.filter((field) => field.signerId !== signerId && field.filledAt),
    restoredDraftFields: draft !== null, revision: draft?.revision ?? 0,
    signerSavedStyle: signingMember?.savedSignatureStyle ?? null,
    drawnAdoption: draft?.drawn_adoption ?? undefined,
    completionPending: row.status === "waiting" && row.completion_event_id !== null,
  };
}

async function waitingAgreement(actor: Signer) {
  const row = actor.agreement ?? await readAgreementRow(actor.workspaceId, actor.agreementId);
  requireWaiting(row, actor.timeZone);
  if (row.sign_in_order) {
    const { data, error } = await getSupabaseAdmin().from("agreement_signers")
      .select("id, name, email, display_email, signed_at, member_id, workspace_id, position")
      .eq("workspace_id", actor.workspaceId).eq("agreement_id", actor.agreementId).order("position");
    checkDb(error);
    if (!data?.some((signer) => signer.id === actor.signerId)) throw createNotFoundAuthzError();
    const predecessors = waitingSignerPredecessors(true, data, actor.signerId);
    if (predecessors.length) {
      const { member, organization } = await getStoredMemberProfile(actor.workspaceId, row.sender_id);
      const { name, logoKind, logoUrl, companyAddress, companyNumber } = organization;
      throw new SigningTurnError({
        title: row.title,
        senderName: member.name,
        organization: { name, logoKind, logoUrl, companyAddress, companyNumber },
        predecessors: await Promise.all(predecessors.map(async (signer) =>
          signer.name ?? (await legacySignerProfile(signer, member))?.name ?? t("evidence.memberUnavailable"))),
      });
    }
  }
  return row;
}

export async function assertSigningTurn(actor: Signer) {
  await waitingAgreement(actor);
}

async function agreementOnOpen(actor: Signer) {
  let row = await waitingAgreement(actor);
  if (row.completion_started_at && Date.now() - Date.parse(row.completion_started_at) > 60_000) {
    row = await completeAgreement(row).catch(() => row);
    if (row.status === "completed") scheduleAgreementUpdates(row);
    requireWaiting(row, actor.timeZone);
  }
  return row;
}

export async function readSigning(actor: Signer) {
  return loadSession(actor, await agreementOnOpen(actor));
}

export async function markSigningOpened(actor: Signer, evidence: Evidence) {
  await waitingAgreement(actor);
  await activity(actor, "opened", evidence);
}

export async function openSigning(actor: Signer, evidence: Evidence) {
  const row = await agreementOnOpen(actor);
  await activity(actor, "opened", evidence);
  return loadSession(actor, row);
}

export async function consentToSigning(actor: Signer, evidence: Evidence) {
  const row = await waitingAgreement(actor);
  await activity(actor, "consented", evidence);
  return loadSession(actor, row);
}

export async function getSigningDocument(actor: Signer) {
  const row = await waitingAgreement(actor);
  const { data, error } = await getSupabaseAdmin().from("documents").select("id, workspace_id, file_name, byte_size")
    .eq("workspace_id", actor.workspaceId).eq("id", row.document_id).maybeSingle();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
  const response = await frozenPdfResponse(data, true);
  // The download can take longer than the interval between a read and closure.
  const [latest, signer] = await Promise.all([
    readAgreementRow(actor.workspaceId, actor.agreementId),
    getSupabaseAdmin().from("agreement_signers").select("id")
      .eq("workspace_id", actor.workspaceId).eq("agreement_id", actor.agreementId)
      .eq("id", actor.signerId).eq("identity_version", actor.identityVersion ?? 0).maybeSingle(),
  ]);
  if (signer.error || !signer.data) {
    await response.body?.cancel().catch(() => undefined);
    checkDb(signer.error);
    throw new AgreementClosedError({ status: "replaced" });
  }
  const closed = agreementClosedError(latest, actor.timeZone);
  if (closed) {
    await response.body?.cancel().catch(() => undefined);
    throw closed;
  }
  return response;
}

export async function declineSigning(actor: Signer, reason: unknown, headers: Headers) {
  const row = await commitAgreementClosure({
    ...scope(actor), p_kind: "declined", p_actor_member_id: actor.memberId ?? null,
    p_actor_name: actor.invitedMember?.name ?? "",
  }, reason, headers);
  return row;
}

export type SigningEdit =
  | { kind: "style"; style: SignatureStyle }
  | { kind: "drawn"; signature: unknown; initials?: unknown }
  | { kind: "field"; fieldId: string; value: string | boolean };

async function readSigningIdentity(actor: Signer) {
  const { data, error } = await getSupabaseAdmin().from("agreement_signers").select(publicSignerColumns)
    .eq("workspace_id", actor.workspaceId).eq("agreement_id", actor.agreementId).eq("id", actor.signerId).single();
  checkDb(error);
  if (!data || (data.identity_version ?? 0) !== (actor.identityVersion ?? 0)) throw createNotFoundAuthzError();
  const member = await legacySignerProfile(data, actor.invitedMember);
  if (!(data.name ?? member?.name)) throw new SigningInputError(t("b3.invalidField"));
  return signerView(data, member);
}

export async function listSigningStyles(actor: Signer) {
  const signer = await readSigningIdentity(actor);
  return handwritingStylesFor(signer.name, signer.initials);
}

export async function saveSigning(
  actor: Signer, revision: number, edit: SigningEdit, evidence: Evidence,
): Promise<SigningFieldSave | SigningSession> {
  const row = await waitingAgreement(actor);
  const db = getSupabaseAdmin();
  const ownedField = edit.kind === "field"
    ? db.from("agreement_fields").select().eq("workspace_id", actor.workspaceId)
      .eq("agreement_id", actor.agreementId).eq("signer_id", actor.signerId).eq("id", edit.fieldId).maybeSingle()
    : null;
  const [draft, field] = await Promise.all([getDraft(actor), ownedField]);
  const values = new Map(Object.entries(draft?.field_values ?? {}));
  let style = draft?.adopted_style ?? null;
  let drawn: DrawnAdoption | undefined;
  if (edit.kind === "style") {
    const signer = await readSigningIdentity(actor);
    if (!validatePrintableNameForPdf(signer.name).ok) throw new SigningInputError(t("b3.invalidField"));
    if (isHandwritingStyle(edit.style) && !await handwritingStyleCovers(edit.style, signer.name, signer.initials)) {
      throw new SigningInputError(t("sign.styleUnsupported"));
    }
    style = edit.style;
  } else if (edit.kind === "drawn") {
    const signature = validateDrawing(edit.signature, "signature");
    const initials = edit.initials === undefined ? undefined : validateDrawing(edit.initials, "initials");
    const { data, error } = await db.from("agreement_fields").select("type")
      .eq("workspace_id", actor.workspaceId).eq("agreement_id", actor.agreementId)
      .eq("signer_id", actor.signerId).in("type", ["signature", "initials"]);
    checkDb(error);
    if (!data?.some(({ type }) => type === "signature")) throw new SigningInputError(t("b3.signatureRequired"));
    const needsInitials = data.some(({ type }) => type === "initials");
    if (needsInitials && !initials) throw new SigningInputError(t("sign.drawing.initialsRequired"));
    if (!needsInitials && initials) throw new SigningInputError(t("sign.drawing.initialsUnexpected"));
    drawn = initials ? { signature, initials } : { signature };
    style = null;
  } else {
    checkDb(field?.error ?? null);
    if (!field?.data) throw createNotFoundAuthzError();
    const value = validateEditableValue(fieldView(field.data), edit.value);
    if (value === "") values.delete(edit.fieldId);
    else values.set(edit.fieldId, value);
  }

  const params = {
    ...scope(actor), ...eventContext(evidence), p_actor_member_id: actor.memberId ?? null,
    p_revision: revision, p_values: Object.fromEntries(values), p_style: style,
  };
  const { data, error } = drawn
    ? await db.rpc("save_signing_adoption_draft", { ...params, p_drawn_adoption: drawn })
    : await db.rpc("save_signing_draft", params);
  checkSigningDb(error);
  if (!data) throw new Error(t("auth.actionFailed"));
  if (edit.kind === "field") return { fieldId: edit.fieldId, value: data.field_values[edit.fieldId], revision: data.revision };
  return loadSession(actor, row);
}

export async function finishSigning(actor: Signer, revision: number, evidence: Evidence) {
  const db = getSupabaseAdmin();
  let row = await waitingAgreement(actor);
  const { workspaceId, agreementId, signerId } = actor;
  const [profile, signerRow, fields, events, draft] = await Promise.all([
    getStoredMemberProfile(workspaceId, row.sender_id),
    db.from("agreement_signers").select(publicSignerColumns)
      .eq("workspace_id", workspaceId).eq("agreement_id", agreementId).eq("id", signerId).maybeSingle(),
    db.from("agreement_fields").select().eq("workspace_id", workspaceId)
      .eq("agreement_id", agreementId).eq("signer_id", signerId).order("position"),
    signerEvents(actor),
    getDraft(actor),
  ]);
  for (const result of [signerRow, fields, events]) checkDb(result.error);
  if (!signerRow.data) throw createNotFoundAuthzError();
  const signer = signerView(signerRow.data, await legacySignerProfile(signerRow.data,
    signerRow.data.member_id === actor.invitedMember?.id ? actor.invitedMember : profile.member), events.data ?? []);
  if (signer.signedAt) return { session: await loadSession(actor, row, profile), row };
  if ((draft?.revision ?? 0) !== revision) throw new SigningInputError(t("b3.staleSigning"));
  const grant = generateSignerToken();
  const owned = (fields.data ?? []).map(fieldView);
  const style = draft?.adopted_style ?? null;
  const values = validateFinish(owned, signer, draft?.field_values ?? {},
    style, new Date(), profile.organization.timezone, draft?.drawn_adoption ?? undefined);
  if (style && isHandwritingStyle(style)) {
    const committed = (type: "signature" | "initials") => {
      const field = owned.find((item) => item.type === type);
      return field ? String(values[field.id] ?? "") : "";
    };
    if (!await handwritingStyleCovers(style, committed("signature"), committed("initials"))) {
      throw new SigningInputError(t("sign.styleUnsupported"));
    }
  }
  const args = {
    ...scope(actor), ...eventContext(evidence), p_revision: revision, p_values: values,
    p_finish_download_token_hash: hashSignerToken(grant), p_actor_member_id: actor.memberId ?? null,
  };
  const { error, data } = actor.memberId || draft?.drawn_adoption
    ? await db.rpc("finish_signing_with_identity", {
      ...args,
      p_drawn_signer_name: draft?.drawn_adoption ? signer.name : null,
      ...(actor.memberId && { p_signed_member_name: signer.name, p_signed_member_email: signer.email }),
    })
    : await db.rpc("finish_signing", args);
  checkSigningDb(error);
  const result = data?.[0];
  if (!result) throw new Error(t("auth.actionFailed"));
  row = await readAgreementRow(actor.workspaceId, actor.agreementId);
  const closed = agreementClosedError(row, actor.timeZone);
  if (closed && row.status !== "completed") throw closed;
  const sender = row.sender_id === profile.member.id ? profile : undefined;
  if (result.needs_completion) {
    row = await completeAgreement(row, { fresh: true, sender }).catch((error: unknown) => {
      if (error instanceof SealUnavailableError) throw new SigningInputError(error.message);
      return row;
    });
  }

  const updated = await loadSession(actor, row, sender);
  if (result.needs_completion) {
    updated.downloadUrl = "/download/" + grant;
    updated.hasCertificate = row.status === "waiting" || row.certificate_required === true;
  }
  return { session: updated, row };
}
