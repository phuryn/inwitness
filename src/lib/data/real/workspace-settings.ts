import "server-only";

import { readClerkSetupProgress, type VerifiedMemberAuth } from "@/lib/auth/session";
import { requireWorkspaceAccess } from "@/lib/auth/guards";
import { companyDetailsInput } from "@/lib/domain/workspace-identity";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { t } from "@/i18n";
import { AgreementInputError, checkDb } from "./request";

export async function readWorkspaceUsage(auth: VerifiedMemberAuth) {
  const { data, error } = await getSupabaseAdmin().rpc("read_workspace_agreement_usage", { p_workspace_id: auth.workspaceId });
  checkDb(error);
  if (!data) throw new Error(t("auth.actionFailed"));
  return data;
}

export async function readCompanyDetails(auth: VerifiedMemberAuth) {
  requireWorkspaceAccess(auth.workspaceId, auth, "organization:manage");
  const { data, error } = await getSupabaseAdmin().from("workspaces").select("company_address, company_number")
    .eq("id", auth.workspaceId).single();
  checkDb(error);
  return { address: data?.company_address ?? "", number: data?.company_number ?? "" };
}

export async function saveCompanyDetails(auth: VerifiedMemberAuth, input: unknown) {
  requireWorkspaceAccess(auth.workspaceId, auth, "organization:manage");
  const details = companyDetailsInput.safeParse(input);
  if (!details.success) throw new AgreementInputError(t("organization.companyInvalid"));
  const { address, number } = details.data;
  const { error } = await getSupabaseAdmin().from("workspaces")
    .update({ company_address: address || null, company_number: number || null }).eq("id", auth.workspaceId);
  checkDb(error);
  return details.data;
}

export async function readSetupProgress(auth: VerifiedMemberAuth) {
  const db = getSupabaseAdmin();
  const [library, clerk] = await Promise.all([
    db.from("library_documents").select("id").eq("workspace_id", auth.workspaceId)
      .is("deleted_at", null).limit(1).maybeSingle(),
    readClerkSetupProgress(auth),
  ]);
  checkDb(library.error);
  return { ...clerk, hasLibraryDocument: Boolean(library.data) };
}
