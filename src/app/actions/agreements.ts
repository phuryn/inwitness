"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions/client";
import { t } from "@/i18n";
import { scheduleAgreementUpdates } from "@/lib/email/signing-outbox";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { AuthzError, createNotFoundAuthzError } from "@/lib/auth/errors";
import type { Permission } from "@/lib/auth/permissions";
import { getInvitationSenderProfile, getMemberProfile, type MemberProfile } from "@/lib/auth/session";
import type { CreateDraftInput, UpdateDraftInput } from "@/lib/data/types";
import { signingScheduleSchema } from "@/lib/domain/agreement-schedule";
import { deleteAgreement } from "@/lib/data/real/erasure";
import {
  assertSendingNotPaused, copyMemberAgreement, correctMemberSigner, createMemberDraft, visibleAgreementRow, voidMemberAgreement,
  retryUnconfirmedInvitation, sendMemberDraft, sendPracticeAgreement, sentTemplateSource, startLibraryDraft,
  startTemplateDraft, takeOverMemberAgreement, updateMemberDraft,
} from "@/lib/data/real/agreements";
import { copyRecipientInput, draftSchema, patchSchema } from "@/lib/data/real/draft-validation";
import { AgreementInputError, checkDb, eventContext, requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";
import { checkedFolderId, checkedId, editFolder, editLibraryDocument, requireLibraryDocument } from "@/lib/data/real/library";
import { templateSourceSchema, templateUseSchema } from "@/lib/domain/templates";
import { startMarkdownTemplateDraft } from "@/lib/data/real/web-markdown-templates";
import {
  createTemplate, deleteTemplate, editTemplate, fromAgreementDocument, fromLibraryDocument, requireOwnedDocument,
  uploadedTemplatePages,
} from "@/lib/data/real/templates";

async function memberAction<T>(
  workspaceId: string, permission: Permission,
  run: (auth: Awaited<ReturnType<typeof requireCurrentWorkspace>>,
    profile: MemberProfile, incoming: Headers) => Promise<T>,
  resolveProfile = getMemberProfile,
  reportedCodes: readonly string[] = [],
): Promise<ActionResult<T>> {
  try {
    const incoming = await headers();
    requireMutationOrigin(incoming);
    const auth = await requireCurrentWorkspace(workspaceId, permission);
    return { ok: true, data: await run(auth, await resolveProfile(auth), incoming) };
  } catch (error) {
    if (error instanceof AgreementInputError && reportedCodes.includes(error.code)) {
      return { ok: false, error: error.message, code: error.code };
    }
    if (error instanceof AuthzError || error instanceof AgreementInputError) return { ok: false, error: error.message };
    return { ok: false, error: t("auth.actionFailed") };
  }
}

export async function createDraftAction(workspace: string, input: CreateDraftInput) {
  return memberAction(workspace, "agreements:write", async (auth, profile, incoming) => {
    const parsed = draftSchema.safeParse(input);
    if (!parsed.success) throw new AgreementInputError(t("b2.invalidDraft"));
    return createMemberDraft(auth, profile, parsed.data, incoming, input.selfOnly === true);
  });
}

export async function deleteAgreementAction(workspace: string, id: string, confirmed: boolean) {
  return memberAction(workspace, "agreements:write", async (auth) => {
    const finished = await deleteAgreement(auth, checkedId(id), confirmed === true);
    revalidatePath("/agreements");
    revalidatePath("/library/[folder]", "page");
    return finished;
  });
}

export async function startLibraryDraftAction(workspace: string, sourceId: string) {
  return memberAction(workspace, "agreements:write", (auth, profile, incoming) => startLibraryDraft(auth, profile, sourceId, incoming));
}

export async function createTemplateAction(workspace: string, inputSource: unknown, input: unknown) {
  return memberAction(workspace, "documents:write", async (auth, profile) => {
    const source = templateSourceSchema.safeParse(inputSource);
    if (!source.success) throw createNotFoundAuthzError();
    const { id } = source.data;
    const library = source.data.kind === "library" ? await requireLibraryDocument(auth, id) : null;
    if (source.data.kind === "library" && library?.version_id !== source.data.version) {
      throw new AgreementInputError(t("templates.stale"));
    }
    const file = library ? fromLibraryDocument(library)
      : source.data.kind === "agreement" ? (await sentTemplateSource(auth, profile, id)).file
      : fromAgreementDocument(await requireOwnedDocument(auth, id));
    return createTemplate(auth, profile.member.name, file, input);
  });
}

export async function editTemplateAction(workspace: string, id: string, revision: number, input: unknown) {
  return memberAction(workspace, "documents:write", (auth, profile) => editTemplate(auth, profile.member.name, id, revision, input));
}

export async function deleteTemplateAction(workspace: string, id: string, revision: number) {
  return memberAction(workspace, "documents:write", (auth) => deleteTemplate(auth, id, revision));
}

export async function startTemplateDraftAction(workspace: string, id: string, input: unknown) {
  return memberAction(workspace, "agreements:write", (auth, profile, incoming) => startTemplateDraft(auth, profile, id, input, incoming));
}

export async function startMarkdownTemplateDraftAction(workspace: string, id: string, input: unknown) {
  return memberAction(workspace, "agreements:write", (auth, profile, incoming) => startMarkdownTemplateDraft(auth, profile, id, input, incoming));
}

export async function replacementPagesAction(workspace: string, id: string) {
  return memberAction(workspace, "agreements:write", (auth) => uploadedTemplatePages(auth, id));
}

export async function updateSenderValuesAction(workspace: string, id: string, revision: number, values: unknown) {
  return memberAction(workspace, "agreements:write", async (auth, profile, incoming) => {
    const parsed = templateUseSchema.shape.values.safeParse(values);
    if (!parsed.success) throw new AgreementInputError(t("templates.invalidUse"));
    return updateMemberDraft(auth, profile, id, revision, {}, incoming, parsed.data);
  });
}

export async function editFolderAction(
  workspace: string, operation: "create" | "rename" | "move" | "delete",
  id: string | null, parent: string | null, name: string | null,
) {
  return memberAction(workspace, "documents:write", (auth) => editFolder(auth, operation, id, parent, name));
}

export async function editLibraryDocumentAction(workspace: string, id: string, edit: Parameters<typeof editLibraryDocument>[2]) {
  return memberAction(workspace, "documents:write", (auth) => editLibraryDocument(auth, id, edit));
}

export async function moveAgreementAction(workspace: string, id: string, folderId: string | null) {
  return memberAction(workspace, "agreements:write", async (auth) => {
    const { error } = await getSupabaseAdmin().rpc("move_filed_agreement", {
      p_workspace_id: auth.workspaceId, p_member_id: auth.memberId,
      p_agreement_id: checkedId(id), p_folder_id: checkedFolderId(folderId),
    });
    if (error?.code === "23503") throw new AgreementInputError(t("library.folderChanged"));
    checkDb(error);
  });
}

export async function takeOverAgreementAction(workspace: string, id: string, previousSender: string) {
  return memberAction(workspace, "agreements:take_over", (auth, _, incoming) =>
    takeOverMemberAgreement(auth, id, checkedId(previousSender), incoming));
}

export async function updateDraftAction(workspace: string, id: string, patch: UpdateDraftInput, revision?: number) {
  return memberAction(workspace, "agreements:write", async (auth, profile, incoming) => {
    const parsed = patchSchema.safeParse(patch);
    if (!parsed.success) throw new AgreementInputError(t("b2.invalidDraft"));
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      throw new AgreementInputError(t("b2.staleDraft"));
    }
    return updateMemberDraft(auth, profile, id, revision, parsed.data, incoming);
  });
}

export async function sendAgreementAction(workspace: string, id: string, revision?: number, schedule?: unknown) {
  return memberAction(workspace, "agreements:send", (auth, profile, incoming) => {
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      throw new AgreementInputError(t("b2.staleDraft"));
    }
    return sendMemberDraft(auth, profile, id, revision, incoming, schedule);
  }, getInvitationSenderProfile, ["daily_agreement_limit", "workspace_sending_paused"]);
}

export async function remindSignerAction(workspace: string, id: string, signerId: string) {
  return memberAction(workspace, "agreements:send", async (auth, profile) => {
    const row = await visibleAgreementRow(id, auth, "agreements:send");
    const { data, error } = await getSupabaseAdmin().rpc("queue_signer_reminder", {
      p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_member_id: auth.memberId,
      p_signer_id: signerId, p_manual: true,
    });
    checkDb(error);
    if (!data && !await retryUnconfirmedInvitation(row, auth, profile, signerId)) {
      throw new AgreementInputError(t("schedule.remindUnavailable"));
    }
    scheduleAgreementUpdates(row);
    return null;
  }, getInvitationSenderProfile);
}

export async function correctSignerAction(workspace: string, id: string, signerId: string, input: unknown) {
  return memberAction(workspace, "agreements:send", async (auth, profile, incoming) => {
    await correctMemberSigner(auth, profile, id, signerId, input, incoming);
    return null;
  }, getInvitationSenderProfile, ["correct_email_fit", "correct_name_fit"]);
}

export async function updateScheduleAction(workspace: string, id: string, input: unknown) {
  return memberAction(workspace, "agreements:send", async (auth) => {
    const schedule = signingScheduleSchema.safeParse(input);
    if (!schedule.success) throw new AgreementInputError(t("schedule.invalid"));
    const row = await visibleAgreementRow(id, auth, "agreements:send");
    const { error } = await getSupabaseAdmin().rpc("update_agreement_schedule", {
      p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_member_id: auth.memberId,
      p_deadline_days: schedule.data.deadlineDays, p_reminder_days: schedule.data.reminderDays,
    });
    if (error?.code === "PT400") throw new AgreementInputError(t("schedule.invalidExtension"));
    if (error?.code === "PT409") throw new AgreementInputError(t("closure.noLongerWaiting"));
    checkDb(error);
    return null;
  });
}

export async function createSelfSampleAgreementAction(workspace: string) {
  return memberAction(workspace, "agreements:send", async (auth, profile, incoming) => {
    await requireCurrentWorkspace(workspace, "documents:write");
    await requireCurrentWorkspace(workspace, "agreements:write");
    return { agreement: await sendPracticeAgreement(auth, profile, incoming) };
  }, getInvitationSenderProfile);
}

export async function sendCompletedCopyAction(workspace: string, id: string, form: FormData) {
  return memberAction(workspace, "agreements:write", async (auth, _, incoming) => {
    const recipient = copyRecipientInput.safeParse({ name: form.get("name") ?? undefined, email: form.get("email") });
    if (!recipient.success) throw new AgreementInputError(t("proof.copyInvalid"));
    const row = await visibleAgreementRow(id, auth, "agreements:write");
    await assertSendingNotPaused(auth.workspaceId);
    const { error, data } = await getSupabaseAdmin().rpc("queue_completed_agreement_copy", {
      p_workspace_id: row.workspace_id, p_agreement_id: row.id, p_member_id: auth.memberId,
      p_email: recipient.data.email, p_name: recipient.data.name || null, ...eventContext(incoming),
    });
    checkDb(error);
    if (!data) throw new AgreementInputError(t("proof.copyCap"));
    scheduleAgreementUpdates(row);
    return null;
  });
}

export async function voidAgreementAction(workspace: string, id: string, reason: unknown) {
  return memberAction(workspace, "agreements:write", async (auth, profile, incoming) => {
    const row = await voidMemberAgreement(auth, profile, id, reason, incoming);
    scheduleAgreementUpdates(row);
    return null;
  });
}

export async function copyAgreementDraftAction(workspace: string, id: string) {
  return memberAction(workspace, "agreements:write", async (auth, _, incoming) => {
    await requireCurrentWorkspace(workspace, "documents:write");
    return copyMemberAgreement(auth, id, incoming);
  });
}
