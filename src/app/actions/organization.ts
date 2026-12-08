"use server";

import { headers } from "next/headers";
import type { ActionResult } from "@/lib/actions/client";
import { AuthzError } from "@/lib/auth/errors";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import { AgreementInputError, requireCurrentWorkspace, requireMutationOrigin } from "@/lib/data/real/request";
import { readCompanyDetails, readWorkspaceUsage, saveCompanyDetails } from "@/lib/data/real/workspace-settings";
import { closeOrganization } from "@/lib/data/real/erasure";
import { t } from "@/i18n";

async function organizationAction<T>(workspace: string, operation: (auth: VerifiedMemberAuth) => Promise<T>): Promise<ActionResult<T>> {
  try {
    requireMutationOrigin(await headers());
    const auth = await requireCurrentWorkspace(workspace, "organization:manage");
    return { ok: true, data: await operation(auth) };
  } catch (error) {
    return { ok: false, error: error instanceof AuthzError || error instanceof AgreementInputError ? error.message : t("auth.actionFailed") };
  }
}

export async function readUsageAction(workspace: string) {
  return organizationAction(workspace, readWorkspaceUsage);
}

export async function readCompanyDetailsAction(workspace: string) {
  return organizationAction(workspace, readCompanyDetails);
}

export async function saveCompanyDetailsAction(workspace: string, details: unknown) {
  return organizationAction(workspace, (auth) => saveCompanyDetails(auth, details));
}

export async function closeOrganizationAction(workspace: string, saved: boolean) {
  return organizationAction(workspace, (auth) => {
    if (saved !== true) throw new AgreementInputError(t("erase.exportRequired"));
    return closeOrganization(auth);
  });
}
