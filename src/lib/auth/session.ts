import "server-only";

import { auth, clerkClient, createClerkClient } from "@clerk/nextjs/server";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { cache } from "react";
import { t } from "@/i18n";
import { signingFromName } from "@/lib/email/sender";
import type { Member, Organization, SignatureStyle } from "@/lib/data/types";
import { isSignatureStyle } from "@/lib/domain/signature-styles";
import { matchVerifiedMemberEmails } from "@/lib/domain/rules";
import { clerkLogoUrl } from "@/lib/domain/workspace-identity";
import { getServerEnv } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import type { WorkspaceMemberRow, WorkspaceRow } from "@/lib/supabase/types";
import { ensureWorkspace } from "./workspace";
import { normalizeSignupSource } from "./signup-source";

/** The OAuth endpoint uses the configured instance without reading browser session data. */
export function getOAuthClerkClient() {
  return createClerkClient({ secretKey: getServerEnv().CLERK_SECRET_KEY, telemetry: { disabled: true } });
}

export interface VerifiedMemberAuth {
  readonly kind: "active";
  readonly clerkUserId: string;
  readonly clerkOrgId: string;
  readonly orgRole: string;
  readonly workspaceId: string;
  readonly workspaceTimezone: string;
  readonly workspaceTimezoneInitialized?: boolean;
  readonly memberId: string;
}

export type SessionResult =
  | VerifiedMemberAuth
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "pending-organization"; readonly clerkUserId: string; readonly limitReached?: boolean };

export interface MemberProfile {
  readonly member: Member;
  readonly organization: Organization;
  readonly signingFromName?: string;
}

type ClerkProfileFreshness = { freshClerkUser?: boolean; freshClerkOrganization?: boolean };

export interface SessionVerifier {
  verifySession(signupSource?: string): Promise<SessionResult>;
  getMemberProfile(verified: VerifiedMemberAuth, freshness?: ClerkProfileFreshness): Promise<MemberProfile>;
}

const memberColumns = "id, saved_signature_style, saved_signature_picked_at, add_self_as_signer_by_default";
const workspaceColumns = "id, clerk_org_id, timezone, timezone_initialized_at, company_address, company_number";
type MemberPreferences = Pick<WorkspaceMemberRow,
  "id" | "saved_signature_style" | "saved_signature_picked_at" | "add_self_as_signer_by_default">;
type Workspace = Pick<WorkspaceRow, "id" | "clerk_org_id" | "timezone" | "timezone_initialized_at" | "company_address" | "company_number">;
const preferences = new WeakMap<VerifiedMemberAuth, MemberPreferences>();
const company = new WeakMap<VerifiedMemberAuth, Workspace>();

const PROFILE_TTL_MS = 60_000;
const PROFILE_CACHE_LIMIT = 1024;

function cacheClerkLookup<T>(load: (id: string) => Promise<T>) {
  const entries = new Map<string, { value: Promise<T>; expires: number }>();
  return (id: string, fresh = false) => {
    const now = Date.now();
    const existing = entries.get(id);
    if (!fresh && existing && existing.expires > now) return existing.value;
    entries.delete(id);
    const value = load(id);
    entries.set(id, { value, expires: now + PROFILE_TTL_MS });
    if (entries.size > PROFILE_CACHE_LIMIT) entries.delete(entries.keys().next().value!);
    void value.catch(() => {
      if (entries.get(id)?.value === value) entries.delete(id);
    });
    return value;
  };
}

function computeInitials(name: string, fallback: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length >= 2) {
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
  }
  if (words.length === 1 && words[0].length >= 2) {
    return words[0].slice(0, 2).toUpperCase();
  }
  if (words.length === 1) {
    return words[0][0].toUpperCase();
  }
  return fallback;
}

async function resolveWorkspaceAndMember(
  clerkOrgId: string,
  clerkUserId: string,
  signupSource: string,
) {
  const supabase = getSupabaseAdmin();

  const lookup = await supabase.from("workspaces")
    .select(`${workspaceColumns}, workspace_members(${memberColumns})`)
    .eq("clerk_org_id", clerkOrgId).eq("workspace_members.clerk_user_id", clerkUserId).maybeSingle();
  if (lookup.error) throw new Error("Failed to resolve workspace.");
  let workspace: Workspace | null = lookup.data;
  let member = lookup.data?.workspace_members[0];
  if (!workspace) {
    const org = await getClerkOrganization(clerkOrgId);
    const result = await ensureWorkspace(supabase, clerkOrgId, org.createdBy ?? null, signupSource);
    if (result === "closing") return null;
    if (result === "limit-reached") return result;
    workspace = result;
  }
  if (!member) {
    const result = await supabase.rpc("ensure_workspace_member", {
      p_workspace_id: workspace.id,
      p_clerk_user_id: clerkUserId,
    });
    if (result.error || !result.data) throw new Error("Failed to resolve workspace member.");
    member = result.data;
  }

  return { workspace, member };
}

class ClerkSessionVerifier implements SessionVerifier {
  async verifySession(signupSource?: string): Promise<SessionResult> {
    const session = await auth();
    if (!session.userId) {
      return { kind: "unauthenticated" };
    }

    // Refuse pending sessions (missing active organization) plainly rather than looping.
    if (
      session.sessionStatus === "pending" ||
      !session.orgId ||
      !session.orgRole
    ) {
      return {
        kind: "pending-organization",
        clerkUserId: session.userId,
      };
    }

    const resolved = await resolveWorkspaceAndMember(session.orgId, session.userId, normalizeSignupSource(signupSource) ?? "direct");
    if (!resolved || resolved === "limit-reached") {
      return { kind: "pending-organization", clerkUserId: session.userId, limitReached: resolved === "limit-reached" };
    }
    const { workspace, member } = resolved;
    const verified: VerifiedMemberAuth = {
      kind: "active",
      clerkUserId: session.userId,
      clerkOrgId: session.orgId,
      orgRole: session.orgRole,
      workspaceId: workspace.id,
      workspaceTimezone: workspace.timezone,
      workspaceTimezoneInitialized: workspace.timezone_initialized_at !== null || workspace.timezone !== "UTC",
      memberId: member.id,
    };

    preferences.set(verified, member);
    company.set(verified, workspace);
    return verified;
  }

  async getMemberProfile(verified: VerifiedMemberAuth, { freshClerkUser, freshClerkOrganization }: ClerkProfileFreshness = {}): Promise<MemberProfile> {
    const [clerkUser, org, memberRow] = await Promise.all([
      getClerkMember(verified.clerkUserId, freshClerkUser),
      getClerkOrganization(verified.clerkOrgId, freshClerkOrganization),
      preferences.get(verified) ?? getSupabaseAdmin()
        .from("workspace_members")
        .select(memberColumns)
        .eq("workspace_id", verified.workspaceId)
        .eq("clerk_user_id", verified.clerkUserId)
        .single().then(({ data }) => data),
    ]);

    const { name: fullName, email: primaryEmail } = clerkIdentity(clerkUser);

    const firstName =
      clerkUser.firstName?.trim() ||
      fullName.split(/\s+/)[0] ||
      "Member";

    const savedStyle: SignatureStyle | null =
      isSignatureStyle(memberRow?.saved_signature_style)
        ? memberRow.saved_signature_style
        : null;

    return {
      signingFromName: signingFromName([clerkUser.firstName, clerkUser.lastName].join(" ")),
      member: {
        id: verified.memberId,
        name: fullName,
        firstName,
        email: primaryEmail,
        emailVerified: clerkUser.emailAddresses.some(
          (address) => address.emailAddress === primaryEmail && address.verification?.status === "verified"
        ),
        initials: computeInitials(fullName, "M"),
        orgId: verified.workspaceId,
        savedSignatureStyle: savedStyle,
        savedSignaturePickedAt: memberRow?.saved_signature_picked_at ?? null,
        addSelfAsSignerByDefault:
          memberRow?.add_self_as_signer_by_default ?? true,
      },
      organization: {
        id: verified.workspaceId,
        name: org.name,
        initials: computeInitials(org.name, "O"),
        logoKind: "monogram",
        logoUrl: org.logoUrl,
        companyAddress: company.get(verified)?.company_address,
        companyNumber: company.get(verified)?.company_number,
        timezone: verified.workspaceTimezone,
        timezoneInitialized: verified.workspaceTimezoneInitialized,
      },
    };
  }
}

const getClerkMember = cacheClerkLookup(async (userId) => {
  const { firstName, lastName, primaryEmailAddressId, emailAddresses } = await (await clerkClient()).users.getUser(userId);
  return {
    firstName, lastName, primaryEmailAddressId,
    emailAddresses: emailAddresses.map(({ id, emailAddress, verification }) => ({
      id, emailAddress, verification: verification ? { status: verification.status } : null,
    })),
  };
});

function clerkIdentity(user: Awaited<ReturnType<typeof getClerkMember>>) {
  const email = user.emailAddresses.find((address) =>
    address.id === user.primaryEmailAddressId && address.verification?.status === "verified")?.emailAddress
    ?? user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId)?.emailAddress
    ?? user.emailAddresses[0]?.emailAddress ?? "";
  const name = [user.firstName, user.lastName].filter((part) => part?.trim()).join(" ").trim()
    || email.split("@")[0] || t("evidence.memberUnavailable");
  return { name, email };
}

export async function getClerkMemberIdentity(clerkUserId: string) {
  return clerkIdentity(await getClerkMember(clerkUserId));
}

export const getClerkOrganization = cacheClerkLookup(async (organizationId) => {
  const org = await (await clerkClient()).organizations.getOrganization({ organizationId });
  return {
    name: org.name?.trim() || "My Organization",
    logoUrl: org.hasImage ? clerkLogoUrl(org.imageUrl) : undefined,
    createdBy: org.createdBy,
  };
});

export async function readClerkSetupProgress(auth: VerifiedMemberAuth) {
  const clerk = await clerkClient();
  const org = await clerk.organizations.getOrganization({ organizationId: auth.clerkOrgId, includeMembersCount: true });
  let hasColleague = (org.membersCount ?? 0) > 1;
  if (!hasColleague && auth.orgRole === "org:admin") {
    const pending = await clerk.organizations.getOrganizationInvitationList({
      organizationId: auth.clerkOrgId, status: ["pending"], limit: 1,
    }).catch(() => undefined);
    hasColleague = Boolean(pending?.data.length);
  }
  return { hasLogo: org.hasImage, hasColleague };
}

export async function* clerkUsageNoticeRecipients(organizationId: string) {
  const clerk = await clerkClient();
  const limit = 25;
  for (let offset = 0; ; offset += limit) {
    const page = await clerk.organizations.getOrganizationMembershipList({ organizationId, role: ["org:admin"], limit, offset });
    const ids = new Set(page.data.flatMap((membership) =>
      membership.role === "org:admin" && membership.publicUserData?.userId ? [membership.publicUserData.userId] : []));
    if (ids.size) {
      const users = await clerk.users.getUserList({ userId: [...ids], limit });
      yield users.data.flatMap((user) => {
        const primary = user.emailAddresses.find((address) =>
          address.id === user.primaryEmailAddressId && address.verification?.status === "verified");
        return primary && ids.has(user.id) ? [{ userId: user.id, address: primary.emailAddress }] : [];
      });
    }
    if (!page.data.length || offset + page.data.length >= page.totalCount) return;
  }
}

const defaultVerifier: SessionVerifier = new ClerkSessionVerifier();

export async function deleteClerkOrganization(organizationId: string) {
  try {
    await (await clerkClient()).organizations.deleteOrganization(organizationId);
  } catch (error) {
    if (!isClerkAPIResponseError(error) || error.status !== 404) throw error;
  }
}
let activeVerifier: SessionVerifier = defaultVerifier;

export function setSessionVerifierForTesting(
  verifier: SessionVerifier | null
): void {
  activeVerifier = verifier ?? defaultVerifier;
}

export const verifySession = cache((signupSource?: string) => activeVerifier.verifySession(signupSource));

export const getMemberProfile = cache((verified: VerifiedMemberAuth) => activeVerifier.getMemberProfile(verified));

export const getInvitationSenderProfile = cache((verified: VerifiedMemberAuth) =>
  activeVerifier.getMemberProfile(verified, { freshClerkUser: true, freshClerkOrganization: true }));

export async function findWorkspaceMembersByEmail(auth: Pick<VerifiedMemberAuth, "clerkOrgId">, emails: string[]) {
  const matches = new Map<string, string>();
  if (!emails.length) return matches;
  const clerk = await clerkClient();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await clerk.users.getUserList({
      organizationId: [auth.clerkOrgId], emailAddress: emails, limit, offset,
    });
    for (const [email, userId] of matchVerifiedMemberEmails(emails, page.data)) matches.set(email, userId);
    if (offset + page.data.length >= page.totalCount || page.data.length === 0) return matches;
  }
}

/** Resolve the sender from the stored workspace and member IDs. Email delivery requests a fresh address. */
export async function getStoredMemberProfile(
  workspaceId: string, memberId: string, freshness: ClerkProfileFreshness = {},
): Promise<MemberProfile> {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("workspace_members")
    .select(`clerk_user_id, ${memberColumns}, workspaces!inner(${workspaceColumns})`)
    .eq("workspace_id", workspaceId).eq("id", memberId).single();
  if (error || !data) throw new Error("Could not resolve agreement sender.");
  const verified: VerifiedMemberAuth = {
    kind: "active", orgRole: "org:member", workspaceId, memberId,
    clerkOrgId: data.workspaces.clerk_org_id, clerkUserId: data.clerk_user_id,
    workspaceTimezone: data.workspaces.timezone,
    workspaceTimezoneInitialized: data.workspaces.timezone_initialized_at !== null,
  };
  preferences.set(verified, data);
  company.set(verified, data.workspaces);
  return freshness.freshClerkUser || freshness.freshClerkOrganization
    ? activeVerifier.getMemberProfile(verified, freshness) : getMemberProfile(verified);
}
