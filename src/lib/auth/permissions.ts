export const PERMISSIONS = [
  "agreements:read",
  "agreements:read_all",
  "agreements:write",
  "agreements:send",
  "agreements:take_over",
  "documents:read",
  "documents:write",
  "organization:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export type OrgRole = "org:admin" | "org:member";

export type MemberCapabilities = Record<Permission, boolean>;

const ROLE_PERMISSION_LISTS: Record<OrgRole, readonly Permission[]> = {
  "org:admin": [
    "agreements:read",
    "agreements:read_all",
    "agreements:write",
    "agreements:send",
    "agreements:take_over",
    "documents:read",
    "documents:write",
    "organization:manage",
  ],
  "org:member": [
    "agreements:read",
    "agreements:write",
    "agreements:send",
    "documents:read",
    "documents:write",
  ],
};

const ROLE_PERMISSION_SETS: Record<string, ReadonlySet<Permission>> = {
  "org:admin": new Set(ROLE_PERMISSION_LISTS["org:admin"]),
  "org:member": new Set(ROLE_PERMISSION_LISTS["org:member"]),
};

export function permissionsForRole(
  role: string | null | undefined
): readonly Permission[] {
  if (!role) return [];
  if (role === "org:admin" || role === "org:member") {
    return ROLE_PERMISSION_LISTS[role];
  }
  return [];
}

export function hasPermission(
  role: string | null | undefined,
  permission: Permission
): boolean {
  if (!role) return false;
  const set = ROLE_PERMISSION_SETS[role];
  return set ? set.has(permission) : false;
}

export function getMemberCapabilities(
  role: string | null | undefined
): MemberCapabilities {
  return {
    "agreements:read": hasPermission(role, "agreements:read"),
    "agreements:read_all": hasPermission(role, "agreements:read_all"),
    "agreements:write": hasPermission(role, "agreements:write"),
    "agreements:send": hasPermission(role, "agreements:send"),
    "agreements:take_over": hasPermission(role, "agreements:take_over"),
    "documents:read": hasPermission(role, "documents:read"),
    "documents:write": hasPermission(role, "documents:write"),
    "organization:manage": hasPermission(role, "organization:manage"),
  };
}

export function canReadAllAgreements(actor: { orgRole: string; workspaceId: string }, workspaceId: string) {
  return actor.workspaceId === workspaceId && hasPermission(actor.orgRole, "agreements:read_all");
}

export function canEditTemplate(
  actor: { orgRole: string; workspaceId: string; memberId: string },
  template: { workspace_id: string; author_id: string },
) {
  return actor.workspaceId === template.workspace_id && hasPermission(actor.orgRole, "documents:write") &&
    (actor.memberId === template.author_id || hasPermission(actor.orgRole, "organization:manage"));
}
