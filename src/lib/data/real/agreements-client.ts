import {
  copyAgreementDraftAction, createDraftAction, createSelfSampleAgreementAction, deleteAgreementAction, voidAgreementAction,
  correctSignerAction, remindSignerAction, sendAgreementAction, takeOverAgreementAction, updateDraftAction, updateScheduleAction,
} from "@/app/actions/agreements";
import { t } from "@/i18n";
import { ActionError, runClientAction, type ActionResult } from "@/lib/actions/client";
import { summarizeAgreementState } from "@/lib/domain/rules";
import type { AgreementsRepository } from "../interfaces";
import type { Agreement, AgreementDocument, AgreementView, AgreementViewCounts, Member } from "../types";
import { finalizeUpload, putUpload, uploadControl, type UploadGrant } from "./upload-client";

export function filterAgreements(rows: Agreement[], member: Member, filter?: { view?: AgreementView; query?: string }) {
  const q = filter?.query?.trim().toLowerCase();
  return rows.filter((row) => (
    (!filter?.view || filter.view === "all" || filter.view === "everyone" || summarizeAgreementState(row, member.email, member.id).bucket === filter.view) &&
    (!q || [row.title, row.code, row.senderName, row.sentByName, row.senderEmail, ...(row.companies ?? []), ...row.signers.flatMap((person) => [person.name, person.email]),
      ...row.copyRecipients.flatMap((person) => [person.name, person.email])]
      .some((value) => value?.toLowerCase().includes(q)))
  ));
}

export function createAgreementsRepository(member: Member, notify: () => void): AgreementsRepository {
  const workspace = member.orgId;
  const workspaceHeader = { "x-inwitness-workspace": workspace };
  async function read(path: string) {
    return fetch(path, { headers: workspaceHeader, cache: "no-store" });
  }
  const pendingLists = new Map<boolean, Promise<Agreement[]>>();
  let pendingCounts: Promise<AgreementViewCounts> | undefined;
  function list(everyone = false) {
    const pending = pendingLists.get(everyone);
    if (pending) return pending;
    const reading = read(everyone ? "/api/agreements?view=everyone" : "/api/agreements").then((response) => {
      if (!response.ok) throw new Error(t("auth.actionFailed"));
      return response.json() as Promise<Agreement[]>;
    }).finally(() => { if (pendingLists.get(everyone) === reading) pendingLists.delete(everyone); });
    pendingLists.set(everyone, reading);
    return reading;
  }
  async function action<T>(run: () => Promise<ActionResult<T>>): Promise<T> {
    const result = await runClientAction(run, t("auth.actionFailed"));
    if (!result.ok) throw new ActionError(result.error, result.code);
    pendingLists.clear();
    pendingCounts = undefined;
    notify();
    return result.data;
  }
  return {
    deleteAgreement: (id, confirmed) => action(() => deleteAgreementAction(workspace, id, confirmed)),
    listAgreements: async (filter) => filterAgreements(await list(filter?.view === "everyone"), member, filter),
    getViewCounts() {
      if (pendingCounts) return pendingCounts;
      const reading = read("/api/agreements?view=counts").then((response) => {
        if (!response.ok) throw new Error(t("auth.actionFailed"));
        return response.json() as Promise<AgreementViewCounts>;
      }).finally(() => { if (pendingCounts === reading) pendingCounts = undefined; });
      pendingCounts = reading;
      return reading;
    },
    async getAgreement(id) {
      const response = await read("/api/agreements/" + encodeURIComponent(id));
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(t("auth.actionFailed"));
      return response.json() as Promise<Agreement>;
    },
    async uploadDocument(input) {
      const body = input.file ?? (input.bytes && new Blob([new Uint8Array(input.bytes)]));
      if (!body) throw new Error(t("wizard.people.pdfReadError"));
      const grant = await uploadControl<UploadGrant>(
        "/api/documents", { size: body.size },
        { ...workspaceHeader, "x-inwitness-filename": encodeURIComponent(input.fileName) },
      );
      await putUpload(grant, body);
      return finalizeUpload<AgreementDocument>("/api/documents/finalize", grant.ticket, workspaceHeader);
    },
    async getDocumentBytes(id) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}`, { headers: workspaceHeader });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(t("b2.documentReadFailed"));
      return new Uint8Array(await response.arrayBuffer());
    },
    async getSignedPdfBytes(id) {
      const response = await fetch("/api/agreements/" + encodeURIComponent(id) + "/signed-pdf", { cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(t("b3.completionFailed"));
      return new Uint8Array(await response.arrayBuffer());
    },
    createDraft: (input) => action(() => createDraftAction(workspace, input)),
    updateDraft: (id, patch, revision) => action(() => updateDraftAction(workspace, id, patch, revision)),
    sendAgreement: (id, revision, schedule) => action(() => sendAgreementAction(workspace, id, revision, schedule)),
    remindSigner: (id, signerId) => action(() => remindSignerAction(workspace, id, signerId)),
    correctSigner: (id, signerId, input) => action(() => correctSignerAction(workspace, id, signerId, input)),
    updateSchedule: (id, input) => action(() => updateScheduleAction(workspace, id, input)),
    voidAgreement: (id, reason) => action(() => voidAgreementAction(workspace, id, reason)),
    copyAgreementDraft: (id) => action(() => copyAgreementDraftAction(workspace, id)),
    takeOverAgreement: (id, previousSender) => action(() => takeOverAgreementAction(workspace, id, previousSender)),
    createSelfSampleAgreement: () => action(() => createSelfSampleAgreementAction(workspace)),
  };
}
