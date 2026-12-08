import { beforeEach, describe, expect, it } from "vitest";
import { AuthzError } from "@/lib/auth/errors";
import {
  registerResourceLookups,
  requireAgreementAccess,
  requireDocumentAccess,
  requireSigner,
  requireWorkspaceAccess,
  resolveAgreement,
  resolveDocument,
} from "@/lib/auth/guards";
import {
  getMemberCapabilities,
  hasPermission,
  PERMISSIONS,
  permissionsForRole,
} from "@/lib/auth/permissions";
import type { VerifiedMemberAuth } from "@/lib/auth/session";
import {
  constantTimeEqualHex,
  generateSignerToken,
  hashSignerToken,
  isPlausibleSignerToken,
} from "@/lib/auth/signer-token";

const WORKSPACE_A = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_B = "22222222-2222-4222-8222-222222222222";

const adminInA: VerifiedMemberAuth = {
  kind: "active",
  clerkUserId: "user_adminA123",
  clerkOrgId: "org_workspaceA123",
  orgRole: "org:admin",
  workspaceId: WORKSPACE_A,
  workspaceTimezone: "Europe/Warsaw",
  memberId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

const memberInA: VerifiedMemberAuth = {
  ...adminInA,
  clerkUserId: "user_memberA456",
  orgRole: "org:member",
  memberId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};

const adminInB: VerifiedMemberAuth = {
  kind: "active",
  clerkUserId: "user_adminB789",
  clerkOrgId: "org_workspaceB789",
  orgRole: "org:admin",
  workspaceId: WORKSPACE_B,
  workspaceTimezone: "UTC",
  memberId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};

describe("Permission map (role -> permission strings)", () => {
  it("reserves Everyone and sender takeover for the active organization's admin", () => {
    expect(getMemberCapabilities("org:admin")["agreements:read_all"]).toBe(true);
    expect(getMemberCapabilities("org:admin")["agreements:take_over"]).toBe(true);
    expect(getMemberCapabilities("org:member")["agreements:read_all"]).toBe(false);
    expect(getMemberCapabilities("org:member")["agreements:take_over"]).toBe(false);
  });
  it("grants org:admin every permission including organization:manage", () => {
    for (const perm of PERMISSIONS) {
      expect(hasPermission("org:admin", perm)).toBe(true);
    }
    expect(permissionsForRole("org:admin")).toEqual(PERMISSIONS);
    expect(getMemberCapabilities("org:admin")["organization:manage"]).toBe(
      true
    );
  });

  it("grants org:member agreement and document permissions but NOT organization:manage", () => {
    expect(hasPermission("org:member", "agreements:read")).toBe(true);
    expect(hasPermission("org:member", "agreements:write")).toBe(true);
    expect(hasPermission("org:member", "agreements:send")).toBe(true);
    expect(hasPermission("org:member", "documents:read")).toBe(true);
    expect(hasPermission("org:member", "documents:write")).toBe(true);
    expect(hasPermission("org:member", "organization:manage")).toBe(false);
    expect(getMemberCapabilities("org:member")["organization:manage"]).toBe(
      false
    );
  });

  it("grants nothing to unknown, empty, or null roles", () => {
    for (const badRole of [null, undefined, "", "admin", "org:owner", "member"]) {
      expect(permissionsForRole(badRole)).toEqual([]);
      for (const perm of PERMISSIONS) {
        expect(hasPermission(badRole, perm)).toBe(false);
      }
    }
  });
});

describe("The three authorization functions", () => {
  beforeEach(() => {
    registerResourceLookups({
      agreement: async (publicId) =>
        publicId === "agr_public_in_A"
          ? { id: "agr-uuid-1", publicId, workspaceId: WORKSPACE_A }
          : null,
      document: async (publicId) =>
        publicId === "doc_public_in_A"
          ? { id: "doc-uuid-1", publicId, workspaceId: WORKSPACE_A }
          : null,
      signerToken: async () => null,
    });
  });

  it("requireWorkspaceAccess refuses unauthenticated callers with 401", () => {
    expect(() =>
      requireWorkspaceAccess(WORKSPACE_A, null, "agreements:read")
    ).toThrow(AuthzError);
    try {
      requireWorkspaceAccess(WORKSPACE_A, null, "agreements:read");
    } catch (err) {
      expect(err).toBeInstanceOf(AuthzError);
      expect((err as AuthzError).status).toBe(401);
      expect((err as AuthzError).code).toBe("UNAUTHENTICATED");
    }
  });

  it("requireWorkspaceAccess refuses cross-tenant access with the exact same 404 as not-found", async () => {
    let missingErr: AuthzError | null = null;
    let crossTenantErr: AuthzError | null = null;

    try {
      await requireAgreementAccess("agr_does_not_exist", adminInB, "agreements:read");
    } catch (err) {
      missingErr = err as AuthzError;
    }

    try {
      await requireAgreementAccess("agr_public_in_A", adminInB, "agreements:read");
    } catch (err) {
      crossTenantErr = err as AuthzError;
    }

    expect(missingErr).toBeInstanceOf(AuthzError);
    expect(crossTenantErr).toBeInstanceOf(AuthzError);
    expect(crossTenantErr?.status).toBe(404);
    expect(crossTenantErr?.code).toBe(missingErr?.code);
    expect(crossTenantErr?.message).toBe(missingErr?.message);

    // Same guarantee for documents
    await expect(
      requireDocumentAccess("doc_public_in_A", adminInB, "documents:read")
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("requireWorkspaceAccess refuses missing permission with 403 inside the same workspace", () => {
    expect(() =>
      requireWorkspaceAccess(WORKSPACE_A, memberInA, "organization:manage")
    ).toThrow(AuthzError);
    try {
      requireWorkspaceAccess(WORKSPACE_A, memberInA, "organization:manage");
    } catch (err) {
      expect((err as AuthzError).status).toBe(403);
      expect((err as AuthzError).code).toBe("FORBIDDEN");
    }
  });

  it("resolveAgreement and resolveDocument allow authorized callers in the owning workspace", async () => {
    expect(await resolveAgreement("   ")).toBeNull();
    expect(await resolveDocument("   ")).toBeNull();

    const agrRes = await requireAgreementAccess(
      "agr_public_in_A",
      memberInA,
      "agreements:read"
    );
    expect(agrRes.agreement.workspaceId).toBe(WORKSPACE_A);
    expect(agrRes.auth.clerkUserId).toBe(memberInA.clerkUserId);

    const docRes = await requireDocumentAccess(
      "doc_public_in_A",
      adminInA,
      "documents:write"
    );
    expect(docRes.document.workspaceId).toBe(WORKSPACE_A);
  });
});

describe("Signer link token hashing and requireSigner", () => {
  it("generates at least 128-bit random tokens and hashes them deterministically", () => {
    const t1 = generateSignerToken();
    const t2 = generateSignerToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(22); // 16 bytes base64url = 22 chars
    expect(isPlausibleSignerToken(t1)).toBe(true);
    expect(isPlausibleSignerToken("short")).toBe(false);
    expect(isPlausibleSignerToken("has spaces inside token")).toBe(false);

    const h1 = hashSignerToken(t1);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(hashSignerToken(t1));
    expect(constantTimeEqualHex(h1, hashSignerToken(t1))).toBe(true);
    expect(constantTimeEqualHex(h1, hashSignerToken(t2))).toBe(false);
  });

  it("requireSigner resolves active tokens by hash and refuses missing, completed, or voided agreements", async () => {
    const activeToken = generateSignerToken();
    const completedToken = generateSignerToken();
    const voidedToken = generateSignerToken();

    const activeHash = hashSignerToken(activeToken);
    const completedHash = hashSignerToken(completedToken);
    const voidedHash = hashSignerToken(voidedToken);

    registerResourceLookups({
      signerToken: async (tokenHash) => {
        if (tokenHash === activeHash) {
          return {
            signerId: "signer-1",
            agreementId: "agr-1",
            workspaceId: WORKSPACE_A,
            agreementStatus: "waiting",
          };
        }
        if (tokenHash === completedHash) {
          return {
            signerId: "signer-2",
            agreementId: "agr-2",
            workspaceId: WORKSPACE_A,
            agreementStatus: "completed",
          };
        }
        if (tokenHash === voidedHash) {
          return {
            signerId: "signer-3",
            agreementId: "agr-3",
            workspaceId: WORKSPACE_A,
            agreementStatus: "voided",
          };
        }
        return null;
      },
    });

    const verified = await requireSigner(activeToken);
    expect(verified).toEqual({
      kind: "signer",
      signerId: "signer-1",
      agreementId: "agr-1",
      workspaceId: WORKSPACE_A,
    });

    await expect(requireSigner("bad")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(requireSigner(generateSignerToken())).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(requireSigner(completedToken)).rejects.toMatchObject({
      status: 410,
      code: "AGREEMENT_CLOSED",
    });
    await expect(requireSigner(voidedToken)).rejects.toMatchObject({
      status: 410,
      code: "AGREEMENT_CLOSED",
    });
  });
});
