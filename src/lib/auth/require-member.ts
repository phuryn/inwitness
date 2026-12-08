import "server-only";

import { redirect } from "next/navigation";
import type { Member, Organization } from "@/lib/data/types";
import { requireWorkspaceAccess } from "./guards";
import {
  getMemberCapabilities,
  type MemberCapabilities,
  type Permission,
} from "./permissions";
import {
  getMemberProfile,
  verifySession,
  type VerifiedMemberAuth,
} from "./session";

export type MemberPageContext =
  | {
      readonly state: "ready";
      readonly auth: VerifiedMemberAuth;
      readonly member: Member;
      readonly organization: Organization;
      readonly capabilities: MemberCapabilities;
    }
  | {
      readonly state: "pending-organization";
      readonly limitReached?: boolean;
    };

/**
 * Per-page authorization check for member routes. Every protected page calls
 * this itself (never relying on a layout check alone).
 */
export async function requireMemberPage(
  returnPath: string,
  permission: Permission = "agreements:read"
): Promise<MemberPageContext> {
  const session = await verifySession();

  if (session.kind === "unauthenticated") {
    const safeReturn = returnPath.startsWith("/") ? returnPath : "/agreements";
    redirect(`/sign-in?redirect_url=${encodeURIComponent(safeReturn)}`);
  }

  if (session.kind === "pending-organization") {
    return { state: "pending-organization", limitReached: session.limitReached };
  }

  requireWorkspaceAccess(session.workspaceId, session, permission);

  const [{ member, organization }, capabilities] = await Promise.all([
    getMemberProfile(session),
    Promise.resolve(getMemberCapabilities(session.orgRole)),
  ]);

  return {
    state: "ready",
    auth: session,
    member,
    organization,
    capabilities,
  };
}
