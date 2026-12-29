import "server-only";

import { t } from "@/i18n";
import { AuthzError } from "@/lib/auth/errors";
import { findWorkspaceMembersByEmail, getMemberProfile } from "@/lib/auth/session";
import { normalizeEmail } from "@/lib/domain/rules";
import { listMemberAgreements, memberViewCounts, readAgreement } from "./agreements";
import { requireCurrentWorkspace } from "./request";

export async function memberAgreementResponse(request: Request, id?: string) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const workspace = request.headers.get("x-inwitness-workspace") ?? "";
    const view = new URL(request.url).searchParams.get("view");
    if (id !== undefined) {
      const auth = await requireCurrentWorkspace(workspace, view === "review" ? "agreements:send" : "agreements:read");
      const agreement = await readAgreement(id, auth, await getMemberProfile(auth));
      if (view === "review" && agreement.status === "draft" && agreement.senderId === auth.memberId) {
        const typed = agreement.signers.filter((signer) => !signer.memberId);
        // This lookup only informs the wording. Send resolves membership independently.
        const matches = await findWorkspaceMembersByEmail(auth, typed.map(({ email }) => normalizeEmail(email)))
          .catch(() => null);
        if (matches) {
          for (const signer of typed) signer.isOrgMember = matches.has(normalizeEmail(signer.email));
        }
      }
      return Response.json(agreement, { headers });
    }
    const everyone = view === "everyone";
    const auth = await requireCurrentWorkspace(workspace, everyone ? "agreements:read_all" : "agreements:read");
    const profile = await getMemberProfile(auth);
    const data = view === "counts" ? await memberViewCounts(auth, profile)
      : await listMemberAgreements(auth, profile, everyone ? "everyone" : "personal");
    return Response.json(data, { headers });
  } catch (error) {
    const status = error instanceof AuthzError ? error.status : 500;
    return Response.json({ error: error instanceof AuthzError ? error.message : t("auth.actionFailed") }, { status, headers });
  }
}
