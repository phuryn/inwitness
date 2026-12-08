"use client";

import { declineInvitationAction, declineMemberSigningAction, openInvitationAction, openMemberSigningAction, recordInvitationOpenedAction, recordMemberSigningOpenedAction, signingStylesAction, updateInvitationAction, updateMemberSigningAction } from "@/app/actions/signing";
import { t } from "@/i18n";
import { runClientAction, type ActionResult } from "@/lib/actions/client";
import type { SigningRepository } from "../interfaces";
import type { SigningAccess, SigningFieldSave } from "../types";

async function result<T>(call: () => Promise<ActionResult<T>>) {
  const outcome = await runClientAction(call, t("auth.actionFailed"));
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.data;
}

function change(access: SigningAccess, operation: unknown) {
  return result(() => access.kind === "token"
    ? updateInvitationAction(access.token, operation)
    : updateMemberSigningAction(access.agreementId, operation));
}

async function sessionChange(access: SigningAccess, operation: unknown) {
  const updated = await change(access, operation);
  if ("fieldId" in updated) throw new Error(t("auth.actionFailed"));
  return updated;
}

export const realSigningRepository: SigningRepository = {
  decline(access, reason) {
    return result(() => access.kind === "token"
      ? declineInvitationAction(access.token, reason) : declineMemberSigningAction(access.agreementId, reason));
  },
  getSession(access) {
    return result(() => access.kind === "token"
      ? openInvitationAction(access.token) : openMemberSigningAction(access.agreementId));
  },
  async recordOpened(access) {
    await result(() => access.kind === "token"
      ? recordInvitationOpenedAction(access.token) : recordMemberSigningOpenedAction(access.agreementId));
  },
  async getDocumentBytes(access) {
    const path = access.kind === "token"
      ? "/sign/" + encodeURIComponent(access.token) + "/pdf"
      : "/api/agreements/" + encodeURIComponent(access.agreementId) + "/signing-pdf";
    const response = await fetch(path, { cache: "no-store" });
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  },
  recordConsent(access) {
    return sessionChange(access, { kind: "consent" });
  },
  getTypingStyles(access) {
    return result(() => signingStylesAction(access));
  },
  async saveFieldValue(access, fieldId, value, revision): Promise<SigningFieldSave> {
    const updated = await change(access, { kind: "field", fieldId, value, revision });
    if (!("fieldId" in updated)) throw new Error(t("auth.actionFailed"));
    return updated;
  },
  adoptSignature(access, style, revision) {
    return sessionChange(access, { kind: "style", style, revision });
  },
  adoptDrawnSignature(access, { signature, initials }, revision) {
    return sessionChange(access, { kind: "drawn", signature, initials, revision });
  },
  completeSigning(access, revision) {
    return sessionChange(access, { kind: "finish", revision });
  },
};
