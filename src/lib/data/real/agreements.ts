import "server-only";

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after } from "next/server";
import { PDFDocument } from "pdf-lib";
import { joinNames, t } from "@/i18n";
import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import { requireAgreementAccess, requireWorkspaceAccess } from "@/lib/auth/guards";
import { canReadAllAgreements, type Permission } from "@/lib/auth/permissions";
import { findWorkspaceMembersByEmail, getMemberProfile, type MemberProfile, type VerifiedMemberAuth } from "@/lib/auth/session";
import { evidenceEventText } from "@/lib/data/agreement-evidence";
import { copyableAgreementStatuses, fieldsThatFitReplacement, signingClosure } from "@/lib/domain/agreement-closure";
import { correctionEligibility, defaultSigningSchedule, signingScheduleSchema, signingWindowOpen } from "@/lib/domain/agreement-schedule";
import type { Agreement, AgreementDocument, AgreementEvent, AgreementField, AgreementSigner, AgreementViewCounts, CopyRecipient, CreateDraftInput, Member } from "@/lib/data/types";
import { getAutoFilledSignerValue, getInitials, normalizeEmail, signingTurn } from "@/lib/domain/rules";
import {
  assignTemplateRoles, carryTemplateFields, senderValueSchema, templateDefinitionSchema, templateUseSchema,
  type SenderValue, type TemplateDefinition, type TemplateUse,
} from "@/lib/domain/templates";
import { signingDeliveries } from "@/lib/email/signing-message";
import { abuseAddress, abuseLinkSecret } from "./abuse";
import { deliverAgreementInvitations, developmentMailboxEnabled, scheduleAgreementUpdates, signingEmailAvailable } from "@/lib/email/signing-outbox";
import { getServerEnv } from "@/lib/env";
import { MAX_PDF_PAGES } from "@/lib/pdf/freeze";
import { validateFieldTextForPdf } from "@/lib/pdf/fit";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { AgreementRow, EventRow, LibraryDocumentRow, McpDocumentRenderRow, PdfTemplateRow, TemplateRow } from "@/lib/supabase/types";
import { admitUpload, copyFrozenDocument, copyPreparedDocumentFiles, DOCUMENT_BUCKET, documentView, fetchFrozenDocument, requireMemberDocument, saveUploadedDocument, stagedPath, verifyDocumentFingerprint } from "./documents";
import {
  checkDraftAssignments, draftSchema, roleAssignmentMessage, sendDraftProblem, signerCorrectionInput,
  signerIdentityFieldFits, unknownFieldRole, type DraftProblem, type ParsedDraft,
} from "./draft-validation";
import { AgreementInputError, checkDb, eventContext, SampleLimitError } from "./request";
import { invitedAgreementRows, waitingAgreementAssignments } from "./visibility";
import { completeAgreement } from "./completion";
import { copyRecipientView, fieldView, publicSignerColumns, signerAssignmentColumns, signerIdentityMemberId, signerView } from "./signing-projection";
import { legacySignerProfile } from "./signer-profiles";
import { readAgreementEvidence } from "./agreement-evidence";
import { createWithAgreementReference } from "./agreement-reference";
import { commitAgreementClosure } from "./agreement-closure";
import { deleteAgreement } from "./erasure";
import { committedFieldViews } from "./committed-drawings";
import { copyLibraryFile, requireLibraryDocument } from "./library";
import {
  copyTemplateFile, fromAgreementDocument, removeTemplateObjects, requireOwnedDocument, requireTemplate,
  stagePdfWithSenderValues, uploadedTemplatePages,
} from "./templates";

function actor(auth: VerifiedMemberAuth, id: string) {
  return { p_workspace_id: auth.workspaceId, p_member_id: auth.memberId, p_agreement_id: id };
}

function currentStatus(row: AgreementRow) {
  return signingClosure(row.status, undefined, undefined, row.expires_at, Boolean(row.completion_event_id))?.status === "expired"
    ? "expired" as const : row.status;
}

export async function readAgreementProgress(id: string, auth: VerifiedMemberAuth, profile: MemberProfile) {
  const row = await visibleAgreementRow(id, auth);
  const db = getSupabaseAdmin();
  const [signers, events, sender] = await Promise.all([
    db.from("agreement_signers").select(publicSignerColumns)
      .eq("workspace_id", auth.workspaceId).eq("agreement_id", id).order("position"),
    db.from("agreement_events").select("at, signer_id, kind, identity_version")
      .eq("workspace_id", auth.workspaceId).eq("agreement_id", id).eq("kind", "opened").order("at"),
    senderProfile(row.sender_id, auth, profile.member),
  ]);
  checkDb(signers.error);
  checkDb(events.error);
  const people = await Promise.all((signers.data ?? []).map(async (signer) =>
    signerView(signer, await legacySignerProfile(signer, sender), events.data ?? [])));
  const status = currentStatus(row);
  const next = signingWindowOpen({ status, completionPending: Boolean(row.completion_event_id), expiresAt: row.expires_at ?? undefined })
    ? people.filter((person) => person.status !== "signed" && !signingTurn(Boolean(row.sign_in_order), people, person.id).length) : [];
  return { row, status, people, next };
}

async function senderProfile(senderId: string, auth: VerifiedMemberAuth, own: Member) {
  if (senderId === auth.memberId) return own;
  const { data, error } = await getSupabaseAdmin().from("workspace_members")
    .select("clerk_user_id").eq("workspace_id", auth.workspaceId).eq("id", senderId).single();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
  return (await getMemberProfile({ ...auth, memberId: senderId, clerkUserId: data.clerk_user_id })).member;
}

function agreementView(
  row: AgreementRow, document: AgreementDocument, sender: Member, people: AgreementSigner[],
  copies: CopyRecipient[] = [], fields: AgreementField[] = [], events: AgreementEvent[] = [],
): Agreement {
  const byId = new Map(people.map((person) => [person.id, person]));
  return {
    id: row.id, code: row.reference, orgId: row.workspace_id,
    title: row.title, status: currentStatus(row),
    revision: row.revision, isSample: row.is_sample,
    signInOrder: row.sign_in_order === true,
    expiresAt: row.expires_at ?? undefined, deadlineDays: row.deadline_days, reminderDays: row.reminder_days,
    completionPending: row.status === "waiting" && Boolean(row.completion_event_id),
    copiedFromId: row.copied_from_id ?? undefined,
    folderId: row.folder_id ?? null,
    sourceTemplateId: row.source_template_id ?? undefined,
    senderValues: row.status === "draft" ? rowSenderValues(row) : undefined,
    libraryDocumentId: row.library_document_id ?? undefined,
    closure: row.closed_at && row.closed_by_name ? { at: row.closed_at, name: row.closed_by_name } : undefined,
    senderId: sender.id, senderName: sender.name, senderFirstName: sender.firstName, senderEmail: sender.email,
    createdAt: row.created_at, sentAt: row.sent_at ?? undefined, completedAt: row.completed_at ?? undefined,
    subject: row.subject, message: row.message, document, signers: people, copyRecipients: copies,
    fields: fields.map((field) => {
      const owner = byId.get(field.signerId);
      return {
        ...field,
        value: field.value ?? (owner && row.status === "waiting" ? getAutoFilledSignerValue(field.type, owner) : undefined),
      };
    }),
    events,
  };
}

function rowSenderValues(row: AgreementRow) {
  return senderValueSchema.array().parse(row.sender_values ?? []);
}

function basicEvents(
  events: Pick<EventRow, "id" | "at" | "kind" | "signer_id">[], sender: Member, people: AgreementSigner[],
) {
  const invited = people.filter((person) => person.memberId !== sender.id);
  return events.map(({ id, at, kind, signer_id }) => {
    const signer = people.find((person) => person.id === signer_id);
    let detail: string = kind;
    if (kind === "created") detail = t("b2.created", { name: sender.name });
    if (kind === "sent") detail = invited.length
      ? t("b2.sentTo", { names: joinNames(invited.map((person) => person.name)) })
      : t("b2.sentSelf");
    if (kind === "emailed" && signer) detail = t("b2.emailed", { name: signer.name });
    if (kind === "emailed" && !signer) detail = t("evidence.emailSent");
    if (kind === "opened" && signer) detail = t("b3.eventOpened", { name: signer.name });
    if (kind === "consented" && signer) detail = t("b3.eventConsented", { name: signer.name });
    if (kind === "field_filled" && signer) detail = t("evidence.fieldFilled", { name: signer.name });
    if (kind === "signed" && signer) detail = t("b3.eventSigned", { name: signer.name });
    if (kind === "completed") detail = t("b3.eventCompleted");
    return { id, kind, at, detail };
  });
}

export async function visibleAgreementRow(
  id: string, auth: VerifiedMemberAuth, permission: Permission = "agreements:read",
) {
  const { agreement } = await requireAgreementAccess(id, auth, permission);
  const { data, error } = await getSupabaseAdmin().from("agreements").select()
    .eq("workspace_id", auth.workspaceId).eq("id", agreement.id).maybeSingle();
  checkDb(error);
  if (!data) throw createNotFoundAuthzError();
  if (data.sender_id !== auth.memberId) {
    if (permission === "agreements:read" && data.sent_at && canReadAllAgreements(auth, data.workspace_id)) return data;
    if (permission !== "agreements:read" || data.status !== "waiting" ||
        !(await invitedAgreementRows(auth, { agreementId: data.id })).length) throw createNotFoundAuthzError();
  }
  return data;
}

async function hydrateAgreement(row: AgreementRow, sender: Member) {
  const db = getSupabaseAdmin();
  const workspace = row.workspace_id;
  const id = row.id;
  const [document, signers, copies, fields, events] = await Promise.all([
    db.from("documents").select().eq("workspace_id", workspace).eq("id", row.document_id).single(),
    db.from("agreement_signers").select(signerAssignmentColumns).eq("workspace_id", workspace).eq("agreement_id", id).order("position"),
    db.from("agreement_copy_recipients").select().eq("workspace_id", workspace).eq("agreement_id", id).order("position"),
    db.from("agreement_fields").select().eq("workspace_id", workspace).eq("agreement_id", id).order("position"),
    db.from("agreement_events").select("id, workspace_id, agreement_id, kind, signer_id, at, identity_version")
      .eq("workspace_id", workspace).eq("agreement_id", id).order("at"),
  ]);
  for (const result of [document, signers, copies, fields, events]) checkDb(result.error);
  if (!document.data) throw createNotFoundAuthzError();
  const people = await Promise.all((signers.data ?? []).map(async (signer) =>
    signerView(signer, await legacySignerProfile(signer, sender), events.data ?? [])));
  return agreementView(row, documentView(document.data), sender, people, (copies.data ?? []).map((copy) => copyRecipientView(copy)),
    await committedFieldViews(row, fields.data ?? []), basicEvents(events.data ?? [], sender, people));
}

async function unconfirmedInvitations(row: AgreementRow) {
  const { data, error } = await getSupabaseAdmin().from("email_outbox").select("id, signer_id, identity_version")
    .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id)
    .eq("kind", "signing_request").eq("status", "failed").eq("last_failure", "delivery_unconfirmed");
  checkDb(error);
  return data ?? [];
}

async function readReminderState(row: AgreementRow): Promise<Agreement["reminderState"]> {
  const db = getSupabaseAdmin();
  const [limits, reminders] = await Promise.all([
    db.from("workspace_agreement_limits").select("pause_reason").eq("workspace_id", row.workspace_id).maybeSingle(),
    db.from("email_outbox").select("signer_id").eq("workspace_id", row.workspace_id).eq("agreement_id", row.id)
      .eq("kind", "signing_reminder").in("status", ["pending", "sending"]),
  ]);
  checkDb(limits.error);
  checkDb(reminders.error);
  return {
    paused: limits.data?.pause_reason != null,
    pendingSignerIds: (reminders.data ?? []).flatMap(({ signer_id }) => signer_id ? [signer_id] : []),
  };
}

export async function readAgreement(id: string, auth: VerifiedMemberAuth, profile: MemberProfile) {
  let row = await visibleAgreementRow(id, auth);
  if (row.sender_id === auth.memberId && row.status === "waiting" && row.completion_started_at &&
      Date.now() - Date.parse(row.completion_started_at) > 60_000) {
    row = await completeAgreement(row).catch(() => row);
    if (row.status === "completed") scheduleAgreementUpdates(row);
  }
  const sender = senderProfile(row.sender_id, auth, profile.member);
  const [evidence, fields, member, unconfirmed, reminderState] = await Promise.all([
    readAgreementEvidence(row, sender.then((member) => ({ member, organization: profile.organization }))),
    getSupabaseAdmin().from("agreement_fields").select().eq("workspace_id", row.workspace_id).eq("agreement_id", row.id).order("position"),
    sender,
    row.sign_in_order && row.status === "waiting" && row.sender_id === auth.memberId ? unconfirmedInvitations(row) : [],
    row.status === "waiting" && (row.reminder_days ?? defaultSigningSchedule.reminderDays) > 0 && row.sender_id === auth.memberId
      ? readReminderState(row) : undefined,
  ]);
  checkDb(fields.error);
  const views = row.status === "completed" ? (fields.data ?? []).map(fieldView) : await committedFieldViews(row, fields.data ?? []);
  const agreement = agreementView(row, evidence.files.original, member, evidence.signers, evidence.copyRecipients, views,
    evidence.events.map((event) => ({ id: event.id, at: event.at, kind: event.kind, detail: evidenceEventText(event) })));
  for (const signer of agreement.signers) {
    if (unconfirmed.some((receipt) => receipt.signer_id === signer.id && receipt.identity_version === signer.identityVersion)) {
      signer.invitationUnconfirmed = true;
    }
  }
  if (agreement.closure && row.sender_id === auth.memberId) {
    agreement.closure.reason = evidence.events.find(({ kind }) => kind === row.status)?.reason;
  }
  if (row.sender_id !== auth.memberId) {
    delete agreement.copiedFromId;
    delete agreement.libraryDocumentId;
  }
  return { ...agreement, evidence, reminderState, hasCertificate: row.certificate_required === true };
}

async function personalAgreementRows(auth: VerifiedMemberAuth, profile: MemberProfile) {
  async function sentByMember() {
    const db = getSupabaseAdmin();
    const rows: AgreementRow[] = [];
    const size = 250;
    for (let offset = 0; ; offset += size) {
      const { data, error } = await db.from("agreements").select().eq("workspace_id", auth.workspaceId)
        .eq("sender_id", auth.memberId).order("id").range(offset, offset + size - 1);
      checkDb(error);
      rows.push(...(data ?? []));
      if (!data || data.length < size) return rows;
    }
  }
  const [own, invited] = await Promise.all([sentByMember(), invitedAgreementRows(auth, undefined, profile)]);
  return [...new Map([...own, ...invited].map((row) => [row.id, row])).values()]
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function listRecentPersonalAgreements(
  auth: VerifiedMemberAuth, profile: MemberProfile, limit: number, status?: Agreement["status"],
) {
  requireWorkspaceAccess(auth.workspaceId, auth, "agreements:read");
  return (await personalAgreementRows(auth, profile)).map((row) => ({ row, status: currentStatus(row) }))
    .filter((entry) => !status || entry.status === status).slice(0, limit);
}

export async function memberViewCounts(auth: VerifiedMemberAuth, profile: MemberProfile): Promise<AgreementViewCounts> {
  requireWorkspaceAccess(auth.workspaceId, auth, "agreements:read");
  const db = getSupabaseAdmin();
  const now = new Date().toISOString();
  const own = () => db.from("agreements").select("id", { count: "exact", head: true })
    .eq("workspace_id", auth.workspaceId).eq("sender_id", auth.memberId);
  const [all, completed, drafts, waiting, assignments] = await Promise.all([
    own(), own().eq("status", "completed"), own().eq("status", "draft"),
    own().eq("status", "waiting").or(`expires_at.is.null,expires_at.gt.${now},completion_event_id.not.is.null`),
    waitingAgreementAssignments(auth, undefined, profile, true, now),
  ]);
  for (const result of [all, completed, drafts, waiting]) checkDb(result.error);
  const invited = assignments.filter(({ row }) => row.sender_id !== auth.memberId).length;
  const needsSignature = assignments.filter(({ signed }) => !signed).length;
  return {
    all: (all.count ?? 0) + invited,
    completed: completed.count ?? 0,
    drafts: drafts.count ?? 0,
    waiting: (waiting.count ?? 0) + invited - needsSignature,
    "needs-signature": needsSignature,
  };
}

async function readListOpens(workspace: string, ids: string[]) {
  const byAgreement = new Map<string, Pick<EventRow, "at" | "signer_id" | "kind" | "identity_version">[]>();
  if (!ids.length) return byAgreement;
  const db = getSupabaseAdmin();
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.from("agreement_events").select("agreement_id, at, signer_id, kind, identity_version")
      .eq("workspace_id", workspace).in("agreement_id", ids).eq("kind", "opened")
      .order("at").order("id").range(offset, offset + pageSize - 1);
    checkDb(error);
    for (const event of data ?? []) {
      const history = byAgreement.get(event.agreement_id) ?? [];
      history.push(event);
      byAgreement.set(event.agreement_id, history);
    }
    if (!data || data.length < pageSize) return byAgreement;
  }
}

export async function listMemberAgreements(
  auth: VerifiedMemberAuth, profile: MemberProfile, view: "personal" | "everyone" | "library" = "personal",
) {
  const db = getSupabaseAdmin();
  requireWorkspaceAccess(auth.workspaceId, auth, view === "everyone" ? "agreements:read_all" : "agreements:read");
  const allSent = view === "everyone" || (view === "library" && canReadAllAgreements(auth, auth.workspaceId));
  let rows: AgreementRow[];
  if (allSent) {
    rows = [];
    const pageSize = 250;
    for (let offset = 0; ; offset += pageSize) {
      const query = db.from("agreements").select().eq("workspace_id", auth.workspaceId);
      if (view === "everyone") query.not("sent_at", "is", null);
      else query.or(`sent_at.not.is.null,sender_id.eq.${auth.memberId}`);
      const { data, error } = await query.order(view === "everyone" ? "sent_at" : "created_at", { ascending: false })
        .order("id").range(offset, offset + pageSize - 1);
      checkDb(error);
      rows.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
    }
  } else {
    rows = await personalAgreementRows(auth, profile);
  }
  const summaries = [];
  const members = new Map<string, Promise<Member>>();
  function memberFor(id: string) {
    const profileRead = members.get(id) ?? senderProfile(id, auth, profile.member);
    members.set(id, profileRead);
    return profileRead;
  }
  for (let offset = 0; offset < rows.length; offset += 50) {
    const batch = rows.slice(offset, offset + 50);
    const scope = auth.workspaceId;
    const closedIds = batch.filter((row) => row.closed_at && row.sender_id === auth.memberId).map((row) => row.id);
    const [docs, signers, copies, closures, companyFields, sentEvents, opens] = await Promise.all([
      db.from("documents").select().eq("workspace_id", scope).in("id", batch.map((row) => row.document_id)),
      db.from("agreement_signers").select(publicSignerColumns).eq("workspace_id", scope).in("agreement_id", batch.map((row) => row.id)).order("position"),
      db.from("agreement_copy_recipients").select().eq("workspace_id", scope).in("agreement_id", batch.map((row) => row.id)).order("position"),
      closedIds.length ? db.from("agreement_events").select("agreement_id, closure_reason")
        .eq("workspace_id", scope).in("agreement_id", closedIds).in("kind", ["declined", "voided"])
        : { data: [], error: null },
      db.from("agreement_fields").select("agreement_id,value")
        .eq("workspace_id", scope).in("agreement_id", batch.map((row) => row.id))
        .eq("type", "company").not("value", "is", null),
      view === "everyone" ? db.from("agreement_events").select("agreement_id, actor_member_id")
        .eq("workspace_id", scope).in("agreement_id", batch.map((row) => row.id)).eq("kind", "sent")
        : { data: [], error: null },
      readListOpens(scope, batch.filter((row) => row.sender_id === auth.memberId && currentStatus(row) === "waiting").map((row) => row.id)),
    ]);
    for (const result of [docs, signers, copies, closures, companyFields, sentEvents]) checkDb(result.error);
    const sentBy = new Map(sentEvents.data?.map((event) => [event.agreement_id, event.actor_member_id]));
    const identities = new Set(batch.flatMap((row) => [row.sender_id, sentBy.get(row.id)]));
    for (const signer of signers.data ?? []) identities.add(signerIdentityMemberId(signer));
    await Promise.all([...identities].flatMap((id) => id ? [memberFor(id)] : []));
    for (const row of batch) {
      const doc = docs.data?.find((item) => item.id === row.document_id);
      if (!doc) throw createNotFoundAuthzError();
      const sender = await memberFor(row.sender_id);
      const people = await Promise.all((signers.data ?? []).filter((item) => item.agreement_id === row.id)
        .map(async (signer) => {
          const memberId = signerIdentityMemberId(signer);
          return signerView(signer, memberId ? await memberFor(memberId) : undefined, opens.get(row.id));
        }));
      const agreement = agreementView(row, documentView(doc), sender,
        people,
        (copies.data ?? []).filter((item) => item.agreement_id === row.id).map((copy) => copyRecipientView(copy)));
      const originalSender = sentBy.get(row.id);
      if (originalSender && originalSender !== row.sender_id) agreement.sentByName = (await memberFor(originalSender)).name;
      const companies = (companyFields.data ?? []).flatMap((field) =>
        field.agreement_id === row.id && typeof field.value === "string" ? [field.value] : []);
      if (companies.length) agreement.companies = [...new Set(companies)];
      if (agreement.closure) agreement.closure.reason = closures.data?.find((event) => event.agreement_id === row.id)?.closure_reason ?? undefined;
      if (row.sender_id !== auth.memberId) {
        delete agreement.copiedFromId;
        if (!allSent) delete agreement.libraryDocumentId;
      }
      summaries.push(agreement);
    }
  }
  return summaries;
}

export async function takeOverMemberAgreement(auth: VerifiedMemberAuth, id: string, previousSender: string, headers: Headers) {
  const { agreement } = await requireAgreementAccess(id, auth, "agreements:take_over");
  const { error } = await getSupabaseAdmin().rpc("take_over_agreement", {
    ...actor(auth, agreement.id), p_org_role: auth.orgRole,
    p_previous_sender_id: previousSender, ...eventContext(headers),
  });
  if (error?.code === "PT409") throw new AgreementInputError(t(
    error.message === "sender_changed" ? "team.senderChanged" : "closure.noLongerWaiting",
  ));
  checkDb(error);
}

function selfSigner(member: Member) {
  return {
    id: randomUUID(), name: member.name, email: member.email, colorSlot: 1 as const,
  };
}

type DraftSendRequest = { id: string; intentHash: string; message: string };
type RenderTemplateSource = Pick<TemplateRow, "id" | "revision">;
type RenderedDraftOptions = DraftSendRequest | { template: RenderTemplateSource; folderId: string | null };

function draftProblemError(problem: DraftProblem) {
  return new AgreementInputError(problem.webMessage, problem.code, undefined, problem.message);
}

function sourceDraftProblem(
  draft: Pick<ParsedDraft, "signers" | "copyRecipients" | "fields">, path: readonly PropertyKey[],
) {
  const [section, index, property] = path;
  const webMessage = t("templates.invalidPeople");
  if ((section === "signers" || section === "copyRecipients") && typeof index === "number") {
    const role = draft[section]?.[index]?.id;
    return new AgreementInputError(webMessage, "invalid_person", undefined,
      `Fix "${String(property ?? "person")}" for role "${role}". Use a printable name and a valid email address.`);
  }
  if (section === "fields" && typeof index === "number") {
    const field = draft.fields?.[index];
    return new AgreementInputError(webMessage, "invalid_field", undefined,
      `Fix "${path.slice(2).join(".")}" on field "${field?.id}" for role "${field?.signerId}".`);
  }
  return new AgreementInputError(webMessage, "invalid_draft_value", undefined,
    `Fix "${path.join(".")}" before sending. Use a short printable title and a plain-text message.`);
}

async function saveDraft(
  auth: VerifiedMemberAuth, member: Member, draft: ParsedDraft,
  headers: Headers, revision: number | null, id: string | null, isSample = false,
  source?: LibraryDocumentRow,
  templateDraft?: { values: SenderValue[]; source?: PdfTemplateRow; replacement?: boolean;
    sendRequest?: DraftSendRequest },
  renderDraft?: { render: McpDocumentRenderRow; sendRequest?: DraftSendRequest; template?: RenderTemplateSource },
) {
  const signers = draft.signers ?? [];
  const copies = draft.copyRecipients ?? [];
  const fields = draft.fields ?? [];
  const signerIds = new Set(signers.map((item) => item.id));
  const problem = checkDraftAssignments(signers, copies, fields);
  if (problem) throw draftProblemError(problem);
  const unassigned = fields.find((item) => !signerIds.has(item.signerId));
  if (unassigned) throw draftProblemError(unknownFieldRole(unassigned));
  const db = getSupabaseAdmin();
  const save = (reference?: string) => {
    const args = {
      p_workspace_id: auth.workspaceId, p_member_id: auth.memberId, p_agreement_id: id, p_revision: revision,
      ...eventContext(headers),
      p_draft: {
        reference, title: draft.title, document_id: draft.documentId,
        sign_in_order: draft.signInOrder,
        subject: draft.subject || t("b2.defaultSubject", { name: member.name, title: draft.title }).slice(0, 255),
        message: draft.message ?? "", is_sample: isSample,
        signers: signers.map((item) => ({
          id: item.id, name: item.name, email: normalizeEmail(item.email), display_email: item.email, color_slot: item.colorSlot,
          self: member.emailVerified === true && normalizeEmail(item.email) === normalizeEmail(member.email),
        })),
        copy_recipients: copies.map((item) => ({
          ...item, email: normalizeEmail(item.email), display_email: item.email, name: item.name || null,
        })),
        fields: fields.map((item) => ({
          id: item.id, signer_id: item.signerId, type: item.type, label: item.label, required: item.required, ...item.rect,
        })),
      },
    };
    if (renderDraft) {
      const { render, sendRequest, template } = renderDraft;
      const rendered = {
        p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
        p_document: {
          file_name: [...render.title].slice(0, 251).join("") + ".pdf", page_count: render.page_count,
          byte_size: render.byte_size, sha256: render.pdf_sha256,
        },
        p_draft: args.p_draft, ...eventContext(headers),
      };
      if (sendRequest) {
        const request = { ...rendered, p_request_id: sendRequest.id, p_intent_hash: sendRequest.intentHash };
        return template ? db.rpc("start_mcp_markdown_template_agreement", {
          ...request, p_template_id: template.id, p_template_version: template.revision,
        }) : db.rpc("start_mcp_render_agreement", request);
      }
      if (!template) throw new Error(t("templates.invalidUse"));
      return db.rpc("start_markdown_template_agreement", {
        ...rendered, p_template_id: template.id, p_template_version: template.revision, p_folder_id: draft.folderId ?? null,
      });
    }
    if (source) return db.rpc("start_library_agreement", {
      p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
      p_source_id: source.id, p_version_id: source.version_id, p_document_id: draft.documentId,
      p_draft: args.p_draft, ...eventContext(headers),
    });
    if (templateDraft?.source && templateDraft.sendRequest) return db.rpc("start_mcp_template_agreement", {
      p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
      p_request_id: templateDraft.sendRequest.id, p_intent_hash: templateDraft.sendRequest.intentHash,
      p_template_id: templateDraft.source.id, p_template_revision: templateDraft.source.revision,
      p_document_id: draft.documentId, p_draft: args.p_draft, p_values: templateDraft.values, ...eventContext(headers),
    });
    if (templateDraft?.source) return db.rpc("start_template_agreement", {
      p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
      p_template_id: templateDraft.source.id, p_template_revision: templateDraft.source.revision,
      p_document_id: draft.documentId, p_replacement: templateDraft.replacement === true,
      p_folder_override: draft.folderId !== undefined, p_folder_id: draft.folderId ?? null,
      p_draft: args.p_draft, p_values: templateDraft.values, ...eventContext(headers),
    });
    if (templateDraft && id !== null && revision !== null) return db.rpc("update_template_agreement_draft", {
      ...args, p_agreement_id: id, p_revision: revision, p_values: templateDraft.values,
      p_folder_override: draft.folderId !== undefined, p_folder_id: draft.folderId ?? null,
    });
    if (draft.folderId !== undefined) {
      return db.rpc("save_filed_agreement_draft", { ...args, p_folder_id: draft.folderId });
    }
    return db.rpc("save_agreement_draft", args);
  };
  const paths = source ? await copyLibraryFile(source, draft.documentId)
    : templateDraft?.source && !templateDraft.replacement ? await copyTemplateFile(templateDraft.source, draft.documentId)
      : renderDraft ? await copyPreparedDocumentFiles(auth.workspaceId, draft.documentId, [{
        source: stagedPath(auth.workspaceId, renderDraft.render.id, "pdf"), leaf: "frozen.pdf",
      }]) : [];
  const { data, error } = await (id === null ? createWithAgreementReference(save) : save());
  if (paths.length && error?.code && /^(?:PT|23|PGRST)/.test(error.code)) {
    await db.storage.from(DOCUMENT_BUCKET).remove(paths).catch(() => undefined);
  }
  if (error?.code === "23503" && draft.folderId !== undefined) {
    throw new AgreementInputError(t("library.folderChanged"));
  }
  if (renderDraft?.template && error?.code === "PT404" && error.message === "template_not_found") {
    throw new AgreementInputError("Not found.", "template_not_found", undefined,
      "This template is unavailable. Use list_templates to get a current template_id you can access.");
  }
  if (renderDraft?.template && !renderDraft.sendRequest && error?.code === "PT409" && error.message === "stale_draft") {
    throw new AgreementInputError(t("templates.stale"));
  }
  checkDb(error);
  if (!data) throw new Error(t("auth.actionFailed"));
  return hydrateAgreement(data, member);
}

export async function createMemberDraft(auth: VerifiedMemberAuth, profile: MemberProfile,
  input: ParsedDraft, headers: Headers, selfOnly = false) {
  const { member } = profile;
  await requireOwnedDocument(auth, input.documentId);
  return saveDraft(auth, member, {
    ...input,
    signers: input.signers ?? (selfOnly || member.addSelfAsSignerByDefault ? [selfSigner(member)] : []),
  }, headers, null, null);
}

export async function startLibraryDraft(auth: VerifiedMemberAuth, profile: MemberProfile, sourceId: string, headers: Headers) {
  const source = await requireLibraryDocument(auth, sourceId);
  const { member } = profile;
  const draft = await saveDraft(auth, member, {
    title: source.name.replace(/\.(pdf|docx?)$/i, "").trim() || source.name,
    documentId: randomUUID(),
    signers: member.addSelfAsSignerByDefault ? [selfSigner(member)] : [],
  }, headers, null, null, false, source);
  return draft.id;
}

function templateValues(
  fields: readonly TemplateDefinition["values"][number][], values: TemplateUse["values"],
) {
  return fields.map((field) => {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : "";
    if (value && !validateFieldTextForPdf({ type: "text", rect: field.rect }, value).ok) {
      throw new AgreementInputError(t("templates.invalidValue", { label: field.label }), "invalid_sender_value",
        undefined, `Shorten or use printable text for sender field "${field.id}" (${field.label}).`);
    }
    return { ...field, value };
  });
}

export async function startTemplateDraft(
  auth: VerifiedMemberAuth, profile: MemberProfile, templateId: string, input: unknown, headers: Headers,
  sendRequest?: DraftSendRequest,
) {
  requireWorkspaceAccess(auth.workspaceId, auth, "agreements:write");
  const template = await requireTemplate(auth, templateId).catch((error: unknown) => {
    if (sendRequest && error instanceof AuthzError && error.status === 404) {
      throw new AgreementInputError("Not found.", "template_not_found", undefined,
        `Template "${templateId}" is unavailable. Use list_templates to get a current template_id.`);
    }
    throw error;
  });
  const parsed = templateUseSchema.safeParse(sendRequest ? { ...(input as object), revision: template.revision } : input);
  if (!parsed.success) {
    const path = parsed.error.issues[0].path;
    throw new AgreementInputError(t("templates.invalidUse"), "invalid_template_input", undefined,
      `Fix "${path.join(".")}" for this template. Supply printable single-line names and values keyed by their IDs.`);
  }
  const params = parsed.data;
  if (params.revision !== template.revision) throw new AgreementInputError(t("templates.stale"));
  const definition = templateDefinitionSchema.parse(template.definition);
  if (sendRequest) {
    if (params.replacementId || params.folderId !== undefined) {
      throw new AgreementInputError(t("templates.invalidUse"), "invalid_template_input", undefined,
        "Remove the replacement document or folder override. The send uses the saved template.");
    }
    const roles = roleAssignmentMessage(definition.roles, params.people);
    if (roles) throw new AgreementInputError(t("templates.invalidUse"), "template_roles_mismatch", undefined, roles);
    const missing = definition.values.filter(({ id }) => !Object.hasOwn(params.values, id) || !params.values[id]);
    if (missing.length) {
      throw new AgreementInputError(t("templates.mcpValuesRequired"), "sender_value_required", undefined,
        `Supply non-empty text for sender field(s) ${missing.map(({ id }) => JSON.stringify(id)).join(", ")}.`);
    }
    const extra = Object.keys(params.values).filter((id) => !definition.values.some((field) => field.id === id));
    if (extra.length) {
      throw new AgreementInputError(t("templates.invalidUse"), "unknown_sender_field", undefined,
        `Remove unknown sender field(s) ${extra.map((id) => JSON.stringify(id)).join(", ")}.`);
    }
  }
  const { fields, values, dropped } = params.replacementId
    ? carryTemplateFields(definition.fields, definition.values, await uploadedTemplatePages(auth, params.replacementId))
    : { ...definition, dropped: [] };
  const acknowledged = new Set(params.droppedIds);
  if (dropped.some(({ id }) => !acknowledged.has(id))) throw new AgreementInputError(t("templates.reviewSwap"));
  const documentId = params.replacementId ?? randomUUID();
  const candidate = {
    ...assignTemplateRoles(definition.roles, params.people),
    title: template.name, documentId, fields, folderId: params.folderId, signInOrder: definition.signInOrder,
    message: sendRequest?.message,
  };
  const draft = draftSchema.safeParse(candidate);
  if (!draft.success) throw sourceDraftProblem(candidate, draft.error.issues[0].path);
  return saveDraft(auth, profile.member, draft.data, headers, null, null, false, undefined, {
    source: template, replacement: Boolean(params.replacementId), values: templateValues(values, params.values), sendRequest,
  });
}

export async function startRenderedDraft(
  auth: VerifiedMemberAuth, profile: MemberProfile, render: McpDocumentRenderRow,
  people: TemplateUse["people"], headers: Headers, options: RenderedDraftOptions, template?: RenderTemplateSource,
) {
  requireWorkspaceAccess(render.workspace_id, auth, "agreements:write");
  const web = "folderId" in options;
  const candidate = {
    ...assignTemplateRoles(render.roles, people),
    title: render.title, documentId: randomUUID(), fields: render.fields,
    signInOrder: render.sign_in_order, message: web ? undefined : options.message,
    folderId: web ? options.folderId : undefined,
  };
  const draft = draftSchema.safeParse(candidate);
  if (!draft.success) throw sourceDraftProblem(candidate, draft.error.issues[0].path);
  return saveDraft(auth, profile.member, draft.data, headers, null, null, false, undefined, undefined, {
    render, sendRequest: web ? undefined : options, template: web ? options.template : template,
  });
}

export async function sentTemplateSource(auth: VerifiedMemberAuth, profile: MemberProfile, id: string) {
  const row = await visibleAgreementRow(id, auth, "agreements:write");
  if (!row.sent_at || row.status === "draft") throw createNotFoundAuthzError();
  const [agreement, document, copies] = await Promise.all([
    hydrateAgreement(row, profile.member),
    requireMemberDocument(row.template_base_document_id ?? row.document_id, auth),
    getSupabaseAdmin().from("agreement_copy_recipients").select("id")
      .eq("workspace_id", auth.workspaceId).eq("agreement_id", row.id).is("requested_by_member_id", null),
  ]);
  checkDb(copies.error);
  const signerRoles = new Map(agreement.signers.map(({ id }, index) => [id, {
    id: randomUUID(), label: t("templates.signerRole", { number: index + 1 }), kind: "signer" as const,
  }]));
  const definition: TemplateDefinition = {
    roles: [...signerRoles.values(), ...(copies.data ?? []).map((_, index) => ({
      id: randomUUID(), label: t("templates.copyRole", { number: index + 1 }), kind: "copy" as const,
    }))],
    fields: agreement.fields.map(({ id, type, label, required, rect, signerId }) => ({
      id, type, label, required, rect, signerId: signerRoles.get(signerId)!.id,
    })),
    values: rowSenderValues(row).map(({ id, label, rect }) => ({ id, label, rect })),
    signInOrder: agreement.signInOrder ?? false,
  };
  return { file: fromAgreementDocument(document), documentId: document.id, folderId: agreement.folderId ?? null,
    name: agreement.title, definition };
}

export async function updateMemberDraft(auth: VerifiedMemberAuth, profile: MemberProfile,
  id: string, revision: number, patch: Partial<ParsedDraft>, headers: Headers, suppliedValues?: TemplateUse["values"]) {
  const row = await visibleAgreementRow(id, auth, "agreements:write");
  if (row.status !== "draft") throw new AgreementInputError(t("b2.sentDraft"));
  if (row.is_sample) throw new AgreementInputError(t("homeFirst.sampleEditUnavailable"));
  if (row.revision !== revision) throw new AgreementInputError(t("b2.staleDraft"));
  if (suppliedValues !== undefined && !row.source_template_id) throw createNotFoundAuthzError();
  const before = await hydrateAgreement(row, profile.member);
  const next = {
    title: before.title, documentId: before.document.id, subject: before.subject, message: before.message,
    signInOrder: before.signInOrder,
    signers: before.signers, copyRecipients: before.copyRecipients, fields: before.fields,
    ...patch,
  };
  let values = before.senderValues ?? [];
  const replaced = next.documentId !== before.document.id;
  if (replaced) {
    await requireOwnedDocument(auth, next.documentId);
    next.fields = [];
    if ((row.copied_from_id || row.source_template_id) && (before.fields.length || values.length)) {
      const pdf = await fetchFrozenDocument(auth.workspaceId, next.documentId);
      const pages = (await PDFDocument.load(await pdf.arrayBuffer())).getPages().map((page) => page.getSize());
      const retained = new Set(next.signers.map(({ id }) => id));
      next.fields = fieldsThatFitReplacement(before.fields.filter(({ signerId }) => retained.has(signerId)), pages);
      values = fieldsThatFitReplacement(values, pages);
    }
  }
  if (suppliedValues !== undefined) values = templateValues(values, suppliedValues);
  const templateDraft = row.source_template_id && (replaced || suppliedValues !== undefined) ? { values } : undefined;
  return saveDraft(auth, profile.member, next, headers, revision, row.id, false, undefined, templateDraft);
}

export async function voidMemberAgreement(auth: VerifiedMemberAuth, profile: MemberProfile, id: string, reason: unknown, headers: Headers) {
  const row = await visibleAgreementRow(id, auth, "agreements:write");
  return commitAgreementClosure({
    p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_kind: "voided", p_signer_id: null,
    p_actor_member_id: auth.memberId, p_actor_name: profile.member.name,
  }, reason, headers);
}

export async function copyMemberAgreement(auth: VerifiedMemberAuth, id: string, headers: Headers) {
  const source = await visibleAgreementRow(id, auth, "agreements:write");
  const state = currentStatus(source);
  if (!copyableAgreementStatuses.includes(state)) throw createNotFoundAuthzError();
  const documentId = randomUUID();
  await admitUpload(source.workspace_id, documentId);
  const db = getSupabaseAdmin();
  if (state === "expired" && source.status === "waiting") {
    const { error } = await db.rpc("expire_due_agreement", { p_workspace_id: source.workspace_id, p_agreement_id: source.id });
    checkDb(error);
  }
  const legacy = await db.from("agreement_signers").select("id, workspace_id, member_id, name, email, display_email")
    .eq("workspace_id", source.workspace_id).eq("agreement_id", source.id).is("name", null)
    .neq("member_id", auth.memberId);
  checkDb(legacy.error);
  const previousSigners = await Promise.all((legacy.data ?? []).map(async (signer) => {
    const member = await legacySignerProfile(signer);
    if (!member) throw createNotFoundAuthzError();
    return { signer_id: signer.id, name: member.name, email: member.email };
  }));
  const sourceDocumentId = source.template_base_document_id ?? source.document_id;
  const path = await copyFrozenDocument(source.workspace_id, sourceDocumentId, documentId);
  const { data, error } = await createWithAgreementReference((reference) => db.rpc("copy_agreement_draft", {
    ...actor(auth, id), ...eventContext(headers), p_document_id: documentId, p_reference: reference,
    ...(previousSigners.length ? {
      p_source_document_id: source.source_template_id ? sourceDocumentId : null,
      p_legacy_signers: previousSigners,
    } : source.source_template_id ? { p_source_document_id: sourceDocumentId } : {}),
  }));
  // Only a database rejection confirms rollback. A lost response can hide a committed draft.
  if (error?.code && /^(?:PT|23|PGRST)/.test(error.code)) await db.storage.from(DOCUMENT_BUCKET).remove([path]);
  checkDb(error);
  if (!data) throw new Error(t("closure.copyFailed"));
  return data.id;
}

async function memberSignerAssignments(draft: Agreement, auth: VerifiedMemberAuth, correctionId?: string) {
  const candidates = draft.signers.filter((signer) => !signer.memberId && (!correctionId || correctionId === signer.id));
  const emails = candidates.map((signer) => normalizeEmail(signer.email));
  const matches = await findWorkspaceMembersByEmail(auth, emails);
  const distinct = new Map<string, string>();
  const self = draft.signers.find((signer) => signer.memberId === auth.memberId);
  if (self) distinct.set(auth.clerkUserId, self.id);
  return candidates.flatMap((signer) => {
    const userId = matches.get(normalizeEmail(signer.email));
    if (!userId) return [];
    const previous = distinct.get(userId);
    if (previous !== undefined) {
      throw new AgreementInputError(t("order.duplicateMember"), "duplicate_member", undefined,
        `Roles "${previous}" and "${signer.id}" belong to the same workspace member. Assign a different signer to one role.`);
    }
    distinct.set(userId, signer.id);
    return [{ signer, userId }];
  });
}

async function bindMemberSigners(draft: Agreement, auth: VerifiedMemberAuth, correctionId: string) {
  const assignments = await memberSignerAssignments(draft, auth, correctionId);
  await Promise.all(assignments.map(async ({ signer, userId }) => {
    const { data, error } = await getSupabaseAdmin().rpc("ensure_workspace_member", {
      p_workspace_id: auth.workspaceId, p_clerk_user_id: userId,
    });
    checkDb(error);
    if (!data) throw new Error(t("auth.actionFailed"));
    signer.memberId = data.id;
    signer.isOrgMember = true;
  }));
}

export async function assertSendingNotPaused(workspace: string) {
  const { data, error } = await getSupabaseAdmin().from("workspace_agreement_limits")
    .select("pause_reason").eq("workspace_id", workspace).maybeSingle();
  checkDb(error);
  if (data?.pause_reason) throw new AgreementInputError(t("organization.sendingPaused"), "workspace_sending_paused");
}

export async function sendMemberDraft(
  auth: VerifiedMemberAuth, profile: MemberProfile, id: string, revision: number, headers: Headers,
  suppliedSchedule: unknown = defaultSigningSchedule,
  sendRequestId?: string,
) {
  const schedule = signingScheduleSchema.safeParse(suppliedSchedule);
  if (!schedule.success) throw new AgreementInputError(t("schedule.invalid"));
  const row = await visibleAgreementRow(id, auth, "agreements:send");
  if (row.status !== "draft") throw new AgreementInputError(t("b2.sentDraft"), "draft_already_sent");
  if (row.revision !== revision) throw new AgreementInputError(t("b2.staleDraft"), "stale_draft",
    undefined, "The draft changed. Review it and use a new request_id.");
  await assertSendingNotPaused(auth.workspaceId);
  const draft = await hydrateAgreement(row, profile.member);
  const pdfResponse = await fetchFrozenDocument(row.workspace_id, row.document_id);
  const frozen = new Uint8Array(await pdfResponse.arrayBuffer());
  verifyDocumentFingerprint(frozen, draft.document.sha256);
  const pdf = await PDFDocument.load(frozen);
  if (pdf.getPageCount() > MAX_PDF_PAGES) {
    throw new AgreementInputError(t("b2.pdfPageLimit", { count: MAX_PDF_PAGES }), "pdf_page_limit");
  }
  const invalid = sendDraftProblem(draft, pdf.getPages().map((page) => page.getSize()));
  if (invalid) throw draftProblemError(invalid);
  const external = new Set<string>();
  if (!profile.member.emailVerified && !row.is_sample) {
    for (const signer of draft.signers) {
      if (signer.memberId !== auth.memberId) continue;
      external.add(signer.id);
      signer.memberId = undefined;
      signer.isOrgMember = false;
    }
  }
  const [assignments, memberCopyEmails] = await Promise.all([
    memberSignerAssignments(draft, auth),
    findWorkspaceMembersByEmail(auth, draft.copyRecipients.map(({ email }) => normalizeEmail(email))),
  ]);
  const memberMatches = new Map(assignments.map(({ signer, userId }) => {
    if (external.has(signer.id) || (!profile.member.emailVerified && userId === auth.clerkUserId &&
        normalizeEmail(signer.email) === normalizeEmail(profile.member.email))) return null;
    signer.isOrgMember = true;
    return [signer.id, { userId, self: userId === auth.clerkUserId }] as const;
  }).filter((entry) => entry !== null));
  if (row.is_sample && (!profile.member.emailVerified || draft.signers.length !== 1 || draft.signers[0].memberId !== auth.memberId)) {
    throw new AgreementInputError(t("homeFirst.sampleMemberRequired"));
  }
  const env = getServerEnv();
  const source = row.copied_from_id ? await visibleAgreementRow(row.copied_from_id, auth, "agreements:send") : null;
  const replaces = source && (source.status === "declined" || source.status === "voided" || source.status === "expired")
    ? { title: source.title, reference: source.reference } : undefined;
  const deliveries = signingDeliveries(draft, profile, env.APP_BASE_URL, new Date().toISOString(), replaces,
    { linkSecret: env.SIGNING_LINK_SECRET, reportSecret: abuseLinkSecret(env), abuseReportEmail: abuseAddress(env), memberMatches });
  if (deliveries.some((delivery) => delivery.message) && !signingEmailAvailable(env)) {
    throw new AgreementInputError(t("b2.mailUnavailable"), "signing_email_unavailable");
  }
  if (deliveries.some((delivery) => delivery.message) && !env.SIGNING_LINK_SECRET && !developmentMailboxEnabled(env)) {
    throw new AgreementInputError(t("b2.mailUnavailable"), "signing_email_unavailable");
  }
  const scope = actor(auth, row.id);
  const db = getSupabaseAdmin();
  const args = {
    ...scope, ...eventContext(headers), p_revision: revision,
    p_deliveries: deliveries.map((delivery, index) => {
      // The Send RPC uses verified Clerk membership to exclude internal copy recipients.
      const copyEmails = index === 0 && memberCopyEmails.size
        ? { verified_member_copy_emails: [...memberCopyEmails.keys()] } : {};
      const signer = external.has(delivery.signer_id)
        ? draft.signers.find(({ id }) => id === delivery.signer_id) : undefined;
      return signer ? {
        ...delivery, ...copyEmails, outside_name: signer.name, outside_email: normalizeEmail(signer.email), outside_display_email: signer.email,
      } : { ...delivery, ...copyEmails };
    }),
    p_deadline_days: schedule.data.deadlineDays, p_reminder_days: schedule.data.reminderDays,
  };
  const values = draft.senderValues ?? [];
  const prepared = values.length ? await stagePdfWithSenderValues(
    await requireOwnedDocument(auth, row.document_id), frozen, values,
  ) : null;
  const { data, error } = sendRequestId ? await db.rpc("send_mcp_template_agreement", {
    ...args, p_request_id: sendRequestId,
    p_pdf_id: prepared?.id ?? null, p_byte_size: prepared?.size ?? null, p_sha256: prepared?.sha256 ?? null,
  }) : prepared ? await db.rpc("send_template_agreement", {
    ...args, p_pdf_id: prepared.id, p_byte_size: prepared.size, p_sha256: prepared.sha256,
  }) : await db.rpc("send_scheduled_agreement", args);
  if (prepared && error?.code && /^(?:PT|23|PGRST)/.test(error.code)) await removeTemplateObjects(prepared.paths);
  checkDb(error);
  if (!data) throw new Error(t("auth.actionFailed"));
  // The committed outbox is authoritative even if this delivery attempt fails.
  after(() => deliverAgreementInvitations(scope, env).catch(() => undefined));
  return hydrateAgreement(data, profile.member);
}

export async function correctMemberSigner(
  auth: VerifiedMemberAuth, profile: MemberProfile, id: string, signerId: string, input: unknown, headers: Headers,
) {
  const parsed = signerCorrectionInput.safeParse(input);
  if (!parsed.success) throw new AgreementInputError(t("schedule.invalidPerson"));
  const row = await visibleAgreementRow(id, auth, "agreements:send");
  if (row.is_sample) throw new AgreementInputError(t("homeFirst.sampleEditUnavailable"));
  await assertSendingNotPaused(auth.workspaceId);
  const agreement = await hydrateAgreement(row, profile.member);
  const previous = agreement.signers.find((signer) => signer.id === signerId);
  if (!previous) throw createNotFoundAuthzError();
  const eligibility = correctionEligibility(agreement, previous);
  if (eligibility !== "eligible") throw new AgreementInputError(t(
    eligibility === "signed" ? "schedule.alreadySigned" : "closure.noLongerWaiting",
  ));
  const { name, email, identityVersion } = parsed.data;
  if (identityVersion !== (previous.identityVersion ?? 0)) throw new AgreementInputError(t("schedule.signerChanged"));
  if (name === previous.name && email === previous.email) throw new AgreementInputError(t("schedule.unchanged"));
  const address = normalizeEmail(email);
  if (agreement.signers.some((signer) => signer.id !== signerId && normalizeEmail(signer.email) === address) ||
      agreement.copyRecipients.some((copy) => normalizeEmail(copy.email) === address)) {
    throw new AgreementInputError(t("schedule.duplicateAddress"));
  }
  const replacement: AgreementSigner = {
    ...previous, name, email, initials: getInitials(name, email), isOrgMember: false, memberId: undefined,
  };
  const overflow = agreement.fields.find((field) => field.signerId === signerId && !signerIdentityFieldFits(field, replacement));
  if (overflow) {
    const emailFit = overflow.type === "email";
    throw new AgreementInputError(t(emailFit ? "schedule.correctEmailFit" :
      overflow.type === "initials" ? "schedule.correctInitialsFit" : "schedule.correctNameFit"),
    emailFit ? "correct_email_fit" : "correct_name_fit");
  }
  if (profile.member.emailVerified && address === normalizeEmail(profile.member.email)) {
    replacement.isOrgMember = true;
    replacement.memberId = auth.memberId;
  }
  agreement.signers = agreement.signers.map((signer) => signer.id === signerId ? replacement : signer);
  await bindMemberSigners(agreement, auth, signerId);
  const env = getServerEnv();
  if (!signingEmailAvailable(env) || (!env.SIGNING_LINK_SECRET && !developmentMailboxEnabled(env))) {
    throw new AgreementInputError(t("b2.mailUnavailable"));
  }
  const [delivery] = signingDeliveries(agreement, profile, env.APP_BASE_URL, new Date().toISOString(), undefined,
    { linkSecret: env.SIGNING_LINK_SECRET, reportSecret: abuseLinkSecret(env), abuseReportEmail: abuseAddress(env), onlySignerId: signerId });
  const scope = actor(auth, id);
  const { error } = await getSupabaseAdmin().rpc("correct_agreement_signer", {
    ...scope, ...eventContext(headers), p_signer_id: signerId, p_identity_version: identityVersion,
    p_name: name, p_email: address, p_display_email: email, p_new_member_id: replacement.memberId ?? null,
    p_old_name: previous.name, p_old_email: previous.email, p_token_hash: delivery.token_hash,
    p_link_seed: delivery.link_seed ?? null, p_message: delivery.message,
  });
  if (error?.code === "PT409") throw new AgreementInputError(t(error.message === "already_signed"
    ? "schedule.alreadySigned" : error.message === "signer_changed" ? "schedule.signerChanged" : "closure.noLongerWaiting"));
  if (error?.code === "23505" || error?.message === "duplicate_signer") {
    throw new AgreementInputError(t("schedule.duplicateAddress"));
  }
  checkDb(error);
  await deliverAgreementInvitations(scope, env).catch(() => undefined);
}

export async function retryUnconfirmedInvitation(
  row: AgreementRow, auth: VerifiedMemberAuth, profile: MemberProfile, signerId: string,
) {
  if (!row.sign_in_order || row.status !== "waiting") return false;
  const db = getSupabaseAdmin();
  const [failed, signerResult] = await Promise.all([
    unconfirmedInvitations(row),
    db.from("agreement_signers").select("identity_version, link_seed")
      .eq("workspace_id", row.workspace_id).eq("agreement_id", row.id).eq("id", signerId).maybeSingle(),
  ]);
  checkDb(signerResult.error);
  const signer = signerResult.data;
  if (!signer) return false;
  const identityVersion = signer.identity_version ?? 0;
  const receipt = failed.find((item) => item.signer_id === signerId && item.identity_version === identityVersion);
  if (!receipt) return false;

  const env = getServerEnv();
  if (!signingEmailAvailable(env) || (signer.link_seed && !env.SIGNING_LINK_SECRET)) return false;
  const agreement = await hydrateAgreement(row, profile.member);
  const source = row.copied_from_id ? await visibleAgreementRow(row.copied_from_id, auth).catch((error: unknown) => {
    if (error instanceof AuthzError && error.status === 404) return null;
    throw error;
  }) : null;
  const replaces = source && (source.status === "declined" || source.status === "voided" || source.status === "expired")
    ? { title: source.title, reference: source.reference } : undefined;
  const [delivery] = signingDeliveries(agreement, profile, env.APP_BASE_URL, row.sent_at ?? row.created_at, replaces, {
    linkSecret: env.SIGNING_LINK_SECRET, reportSecret: abuseLinkSecret(env), abuseReportEmail: abuseAddress(env),
    onlySignerId: signerId, existingSeed: signer.link_seed ?? undefined,
  });
  if (!delivery?.message) return false;
  const { error, data } = await db.rpc("retry_ordered_invitation", {
    ...actor(auth, row.id), p_receipt_id: receipt.id, p_signer_id: signerId, p_identity_version: identityVersion,
    p_message: delivery.message, p_token_hash: delivery.token_hash, p_link_seed: delivery.link_seed ?? null,
  });
  checkDb(error);
  return data === true;
}

export async function sendPracticeAgreement(auth: VerifiedMemberAuth, profile: MemberProfile, headers: Headers) {
  const { member } = profile;
  if (!member.emailVerified) throw new AgreementInputError(t("homeFirst.sampleMemberRequired"));
  const db = getSupabaseAdmin();
  const existing = await db.from("agreements").select().eq("workspace_id", auth.workspaceId)
    .eq("sender_id", auth.memberId).eq("is_sample", true).eq("status", "waiting")
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  checkDb(existing.error);
  if (existing.data) {
    const invitation = await db.from("email_outbox").select("id").eq("workspace_id", auth.workspaceId)
      .eq("agreement_id", existing.data.id).eq("kind", "signing_request").limit(1).maybeSingle();
    checkDb(invitation.error);
    if (invitation.data) return hydrateAgreement(existing.data, member);
  }
  await assertSendingNotPaused(auth.workspaceId);
  const file = await readFile(join(process.cwd(), "public", "samples", "sample-practice-agreement.pdf"));
  const document = await saveUploadedDocument(auth, t("b2.sampleFileName"), new Uint8Array(file));
  const signer = selfSigner(member);
  const draft: CreateDraftInput = {
    title: t("b2.sampleTitle"), documentId: document.id, signers: [{ ...signer, initials: member.initials, isOrgMember: true }],
    fields: [{ id: randomUUID(), type: "signature", signerId: signer.id, required: true,
      rect: { page: 1, x: 56, y: 185, width: 210, height: 46 } }],
  };
  const saved = await saveDraft(auth, member, draftSchema.parse(draft), headers, null, null, true);
  try {
    return await sendMemberDraft(auth, profile, saved.id, saved.revision ?? 0, headers);
  } catch (error) {
    // The sample has no user edits, and the quota refusal rolled Send back.
    if (error instanceof SampleLimitError) await deleteAgreement(auth, saved.id, false).catch(() => undefined);
    throw error;
  }
}
