import "server-only";

import { t } from "@/i18n";
import { AuthzError } from "@/lib/auth/errors";
import { getMemberProfile } from "@/lib/auth/session";
import { listMemberAgreements, memberViewCounts, readAgreement } from "./agreements";
import { requireCurrentWorkspace } from "./request";

export async function memberAgreementResponse(request: Request, id?: string) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const workspace = request.headers.get("x-inwitness-workspace") ?? "";
    const view = id === undefined ? new URL(request.url).searchParams.get("view") : null;
    const everyone = view === "everyone";
    const auth = await requireCurrentWorkspace(workspace, everyone ? "agreements:read_all" : "agreements:read");
    const profile = await getMemberProfile(auth);
    const data = view === "counts" ? await memberViewCounts(auth, profile)
      : id === undefined ? await listMemberAgreements(auth, profile, everyone ? "everyone" : "personal")
      : await readAgreement(id, auth, profile);
    return Response.json(data, { headers });
  } catch (error) {
    const status = error instanceof AuthzError ? error.status : 500;
    return Response.json({ error: error instanceof AuthzError ? error.message : t("auth.actionFailed") }, { status, headers });
  }
}
