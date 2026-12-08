"use client";

import {
  ClerkLoaded,
  OrganizationSwitcher,
  UNSAFE_PortalProvider,
  UserButton,
} from "@clerk/nextjs";
import type { RefObject } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";
import { OrganizationSettingsButton, OrganizationSettingsPage, settingsPages } from "./OrganizationSettings";

type ManageAction = "rename" | "settings";

function WorkspaceSettingsControl({ workspace, action, beforeOpen }: {
  workspace: string;
  action: ManageAction;
  beforeOpen?: () => void;
}) {
  const rename = action === "rename";
  return <OrganizationSettingsButton workspace={workspace} page="general" className="hb-btn hb-btn-icon"
    aria-label={t(rename ? "shell.org.renameAriaLabel" : "shell.org.settingsAriaLabel")} beforeOpen={beforeOpen}
  >
    <Icon name={rename ? "pen" : "more"} />
  </OrganizationSettingsButton>;
}

function WorkspaceSwitcher({ workspace }: { workspace?: string }) {
  return <OrganizationSwitcher
    hidePersonal
    appearance={clerkAppearance}
    afterCreateOrganizationUrl="/agreements"
    afterSelectOrganizationUrl="/agreements"
  >
    {workspace && (Object.keys(settingsPages) as (keyof typeof settingsPages)[]).map((page) => {
      const { path, title, icon } = settingsPages[page];
      return <OrganizationSwitcher.OrganizationProfilePage key={path} url={path} label={t(title)} labelIcon={<Icon name={icon} />}>
        <OrganizationSettingsPage workspace={workspace} page={page} />
      </OrganizationSwitcher.OrganizationProfilePage>;
    })}
  </OrganizationSwitcher>;
}

export function ClerkDesktopOrgControls({
  canManageOrg,
  manageAction,
  workspace,
}: {
  canManageOrg: boolean;
  manageAction?: ManageAction;
  workspace?: string;
}) {
  return (
    <ClerkLoaded>
      <div className="hb-org-desktop">
        <span className="hb-slash" aria-hidden="true">
          /
        </span>
        <WorkspaceSwitcher workspace={canManageOrg ? workspace : undefined} />
        {manageAction && canManageOrg && workspace ? (
          <WorkspaceSettingsControl workspace={workspace} action={manageAction} />
        ) : null}
      </div>
    </ClerkLoaded>
  );
}

export function ClerkDrawerOrgControls({
  drawerRef,
  canManageOrg,
  manageAction,
  onAfterOpenModal,
  workspace,
}: {
  drawerRef: RefObject<HTMLDialogElement | null>;
  canManageOrg: boolean;
  manageAction?: ManageAction;
  onAfterOpenModal?: () => void;
  workspace?: string;
}) {
  return (
    <div className="hb-drawer-org">
      <div className="hb-row">
        <UNSAFE_PortalProvider getContainer={() => drawerRef.current}>
          <WorkspaceSwitcher workspace={canManageOrg ? workspace : undefined} />
        </UNSAFE_PortalProvider>
        {manageAction && canManageOrg && workspace ? (
          <WorkspaceSettingsControl workspace={workspace} action={manageAction} beforeOpen={onAfterOpenModal} />
        ) : null}
      </div>
    </div>
  );
}

export function ClerkTopbarUserControl() {
  return <UserButton appearance={clerkAppearance} />;
}
