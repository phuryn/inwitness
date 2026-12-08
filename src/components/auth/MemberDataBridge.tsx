"use client";

import { useEffect, useMemo, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import { initializeTimezoneAction } from "@/app/actions/member";
import { MemberLoadingShell } from "@/components/shell/MemberLoading";
import type { MemberCapabilities } from "@/lib/auth/permissions";
import { DataProvider } from "@/lib/data/provider";
import { createRealDataStore } from "@/lib/data/real/store";
import type { Member, Organization } from "@/lib/data/types";

export interface MemberDataBridgeProps {
  member: Member;
  organization: Organization;
  capabilities: MemberCapabilities;
  serverContent?: boolean;
  children: ReactNode;
}

/**
 * Hydrates the real-mode data store on the client from the server-verified
 * member profile and permission booleans.
 */
export function MemberDataBridge({
  member,
  organization,
  capabilities,
  serverContent = false,
  children,
}: MemberDataBridgeProps) {
  const { isLoaded, isSignedIn } = useAuth();
  const store = useMemo(
    () => createRealDataStore({ member, organization }),
    [member, organization]
  );
  useEffect(() => {
    if (!isSignedIn || organization.timezone !== "UTC" || organization.timezoneInitialized) return;
    let active = true;
    void initializeTimezoneAction(organization.id, Intl.DateTimeFormat().resolvedOptions().timeZone)
      .then((timezone) => { if (timezone && active) store.setWorkspaceTimezone(timezone); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [isSignedIn, organization.id, organization.timezone, organization.timezoneInitialized, store]);

  return (
    <DataProvider store={store} capabilities={capabilities}>
      {(isLoaded ? isSignedIn : serverContent) ? children : <MemberLoadingShell />}
    </DataProvider>
  );
}
