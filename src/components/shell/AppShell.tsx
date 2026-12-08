"use client";

import Link from "next/link";
import { LegalLinks } from "./LegalLinks";
import { ProductLogoLink } from "./ProductLogoLink";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { t } from "@/i18n";
import {
  useAgreementsRepository,
  useDataStore,
  useDataStoreVersion,
  useMemberCapabilities,
  useMemberRepository,
  type AgreementView,
  type AgreementViewCounts,
  type Member,
  type Organization,
  type SampleWorkspaceId,
  type SampleWorkspaceOption,
} from "@/lib/data";
import {
  ClerkDesktopOrgControls,
  ClerkDrawerOrgControls,
  ClerkTopbarUserControl,
} from "./ClerkShellControls";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon, type IconName } from "../ui/Icon";
import { Avatar, OrgMark, SampleDataTag } from "../ui/Primitives";
import { ThemeToggle } from "../ui/ThemeToggle";
import { folderDestinations, libraryHref, type Folder } from "@/lib/domain/library";

interface NavItemDef {
  view: AgreementView;
  labelKey:
    | "shell.nav.needsSignature"
    | "shell.nav.waiting"
    | "shell.nav.completed"
    | "library.draftHeading"
    | "shell.nav.all"
    | "shell.nav.everyone";
  icon: IconName;
  href: string;
}

const AGREEMENT_NAV_ITEMS: NavItemDef[] = [
  {
    view: "needs-signature",
    labelKey: "shell.nav.needsSignature",
    icon: "pen",
    href: "/agreements?view=needs-signature",
  },
  {
    view: "waiting",
    labelKey: "shell.nav.waiting",
    icon: "hourglass",
    href: "/agreements?view=waiting",
  },
  {
    view: "completed",
    labelKey: "shell.nav.completed",
    icon: "checkCircle",
    href: "/agreements?view=completed",
  },
  {
    view: "drafts",
    labelKey: "library.draftHeading",
    icon: "file",
    href: "/agreements?view=drafts",
  },
  {
    view: "all",
    labelKey: "shell.nav.all",
    icon: "list",
    href: "/agreements",
  },
  {
    view: "everyone",
    labelKey: "shell.nav.everyone",
    icon: "user",
    href: "/agreements?view=everyone",
  },
];

export interface AppShellProps {
  activeView?: AgreementView;
  onSelectView?: (view: AgreementView) => void;
  onWorkspaceSwitched?: (id: SampleWorkspaceId) => void;
  onNavigateHome?: () => void;
  hideRail?: boolean;
  allowRenameOrg?: boolean;
  allowOrganizationSettings?: boolean;
  folders?: readonly Folder[];
  activeFolder?: string | null;
  activeTemplates?: boolean;
  children: ReactNode;
}

export function AppShell({
  activeView = "all",
  onSelectView,
  onWorkspaceSwitched,
  onNavigateHome,
  hideRail = false,
  allowRenameOrg = false,
  allowOrganizationSettings = false,
  folders,
  activeFolder,
  activeTemplates = false,
  children,
}: AppShellProps) {
  const store = useDataStore();
  const capabilities = useMemberCapabilities();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();
  const version = useDataStoreVersion();

  const [member, setMember] = useState<Member | null>(null);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [workspaces, setWorkspaces] = useState<SampleWorkspaceOption[]>([]);
  const [counts, setCounts] = useState<AgreementViewCounts>({
    "needs-signature": 0,
    waiting: 0,
    completed: 0,
    drafts: 0,
    all: 0,
  });

  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);

  const orgMenuRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const renameInputId = useId();
  const renameErrId = useId();
  const manageAction = allowRenameOrg ? "rename" : allowOrganizationSettings ? "settings" : undefined;

  useEffect(() => {
    let active = true;
    async function load() {
      const [current, nextCounts, sampleList] = await Promise.all([
        memberRepo.getCurrentMember(),
        hideRail ? Promise.resolve(null) : agreementsRepo.getViewCounts().catch(() => null),
        memberRepo.listSampleWorkspaces
          ? memberRepo.listSampleWorkspaces()
          : Promise.resolve([]),
      ]);
      if (!active) return;
      setMember(current.member);
      setOrganization(current.organization);
      if (nextCounts) setCounts(nextCounts);
      setWorkspaces(sampleList);
    }
    void load();
    return () => {
      active = false;
    };
  }, [memberRepo, agreementsRepo, hideRail, version]);

  useEffect(() => {
    if (!orgMenuOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (
        orgMenuRef.current &&
        !orgMenuRef.current.contains(event.target as Node)
      ) {
        setOrgMenuOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOrgMenuOpen(false);
    }
    document.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("keydown", handleKey);
    };
  }, [orgMenuOpen]);

  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    if (drawerOpen) {
      if (!el.open && typeof el.showModal === "function") {
        el.showModal();
      } else if (!el.open) {
        el.setAttribute("open", "");
      }
    } else if (el.open) {
      if (typeof el.close === "function") {
        el.close();
      } else {
        el.removeAttribute("open");
      }
    }
  }, [drawerOpen]);

  const activeWorkspaceId: SampleWorkspaceId | undefined =
    memberRepo.getActiveSampleWorkspaceId
      ? memberRepo.getActiveSampleWorkspaceId()
      : undefined;

  async function handleSwitchWorkspace(id: SampleWorkspaceId) {
    if (memberRepo.switchSampleWorkspace) {
      await memberRepo.switchSampleWorkspace(id);
    }
    onWorkspaceSwitched?.(id);
    setOrgMenuOpen(false);
  }

  async function handleResetSample() {
    if (agreementsRepo.resetSampleData) {
      await agreementsRepo.resetSampleData();
    }
    setOrgMenuOpen(false);
  }

  async function handleRenameSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError(t("shell.org.renameEmptyError"));
      return;
    }
    await memberRepo.renameOrganization(trimmed);
    setRenameOpen(false);
    setRenameError(null);
  }

  function renderNavLinks(onAfterNavigate?: () => void) {
    return (
      <>
      <div className="hb-nav">
        <p className="hb-nav-group">{t("shell.nav.agreementsGroup")}</p>
        {AGREEMENT_NAV_ITEMS.filter((item) => item.view !== "everyone" || capabilities["agreements:read_all"]).map((item) => {
          const isCurrent = !activeTemplates && activeFolder === undefined && activeView === item.view;
          const badgeCount =
            item.view === "needs-signature" ? counts["needs-signature"] : 0;

          if (onSelectView) {
            return (
              <a
                key={item.view}
                href={item.href}
                className="hb-nav-item"
                aria-current={isCurrent ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  onSelectView(item.view);
                  onAfterNavigate?.();
                }}
              >
                <Icon name={item.icon} />
                <span className="hb-nav-label">{t(item.labelKey)}</span>
                {badgeCount > 0 ? (
                  <span className="hb-count">{badgeCount}</span>
                ) : null}
              </a>
            );
          }

          return (
            <Link
              key={item.view}
              href={item.href}
              className="hb-nav-item"
              aria-current={isCurrent ? "page" : undefined}
              onClick={() => onAfterNavigate?.()}
            >
              <Icon name={item.icon} />
              <span className="hb-nav-label">{t(item.labelKey)}</span>
              {badgeCount > 0 ? (
                <span className="hb-count">{badgeCount}</span>
              ) : null}
            </Link>
          );
        })}
      </div>
      {folders && <div className="hb-nav">
        <p className="hb-nav-group">{t("library.files")}</p>
        <Link href="/library" className="hb-nav-item" aria-current={activeFolder === null ? "page" : undefined}
          onClick={onAfterNavigate}>
          <Icon name="library" /><span className="hb-nav-label">{t("library.title")}</span>
        </Link>
        {folderDestinations(folders).map((folder) => (
          <Link key={folder.id} href={libraryHref(folder.id)}
            className={`hb-nav-item ${folder.depth === 0 ? "hb-nav-sub" : "hb-nav-sub2"}`}
            aria-current={activeFolder === folder.id ? "page" : undefined}
            title={folder.path} onClick={onAfterNavigate}>
            <Icon name="folder" /><span className="hb-nav-label">{folder.name}</span>
          </Link>
        ))}
        <Link href="/templates" className="hb-nav-item" aria-current={activeTemplates ? "page" : undefined}
          onClick={onAfterNavigate}>
          <Icon name="copy" /><span className="hb-nav-label">{t("templates.title")}</span>
        </Link>
      </div>}
      </>
    );
  }

  return (
    <div className="hb-app">
      <header className="hb-topbar">
        {!hideRail ? (
          <Button
            variant="icon"
            className="hb-mobile-menu-btn"
            aria-label={t("common.openMenu")}
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          >
            <Icon name="menu" />
          </Button>
        ) : null}

        <ProductLogoLink href="/agreements" onNavigate={onNavigateHome && ((event) => {
          event.preventDefault();
          onNavigateHome();
        })} />

        {!store.isSampleData ? (
          <ClerkDesktopOrgControls
            workspace={organization?.id}
            canManageOrg={capabilities["organization:manage"]}
            manageAction={manageAction}
          />
        ) : organization ? (
          <div className="hb-org-desktop">
            <span className="hb-slash" aria-hidden="true">
              /
            </span>
            <div className="hb-menu-anchor" ref={orgMenuRef}>
              <button
                type="button"
                className="hb-org"
                aria-label={t("shell.org.switchAriaLabel", {
                  name: organization.name,
                })}
                aria-haspopup="menu"
                aria-expanded={orgMenuOpen}
                onClick={() => setOrgMenuOpen((prev) => !prev)}
              >
                <OrgMark
                  logoKind={organization.logoKind}
                  initials={organization.initials}
                  name={organization.name}
                  decorative
                />
                <span className="hb-org-name">{organization.name}</span>
                <Icon name="chevronDown" size="sm" />
              </button>

              {orgMenuOpen && workspaces.length > 0 ? (
                <div
                  className="hb-menu hb-menu-floating"
                  role="menu"
                  aria-label={t("shell.org.menuLabel")}
                >
                  {workspaces.map((ws) => {
                    const isSelected = ws.id === activeWorkspaceId;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        className="hb-menu-item"
                        onClick={() => void handleSwitchWorkspace(ws.id)}
                      >
                        <OrgMark
                          logoKind={ws.organization.logoKind}
                          initials={ws.organization.initials}
                          name={ws.organization.name}
                          decorative
                        />
                        <span className="hb-stack-xs hb-grow">
                          <span className="hb-strong">
                            {ws.organization.name}
                          </span>
                          <span className="hb-meta">
                            {ws.id === "first-run"
                              ? t("shell.org.firstRunHint")
                              : t("shell.org.activeListHint")}
                          </span>
                        </span>
                        {isSelected ? <Icon name="check" size="sm" /> : null}
                      </button>
                    );
                  })}
                  <div className="hb-menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="hb-menu-item"
                    onClick={() => void handleResetSample()}
                  >
                    <Icon name="refresh" size="sm" />
                    <span>{t("common.resetSampleData")}</span>
                  </button>
                </div>
              ) : null}
            </div>

            {allowRenameOrg && capabilities["organization:manage"] ? (
              <Button
                variant="icon"
                aria-label={t("shell.org.renameAriaLabel")}
                onClick={() => {
                  setRenameValue(organization.name);
                  setRenameError(null);
                  setRenameOpen(true);
                }}
              >
                <Icon name="pen" />
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="hb-topbar-end">
          <SampleDataTag visible={store.isSampleData} />
          <ThemeToggle />
          {!store.isSampleData ? (
            <ClerkTopbarUserControl />
          ) : member ? (
            <Avatar
              initials={member.initials}
              ariaLabel={t("common.signedInAs", { name: member.name })}
            />
          ) : null}
        </div>
      </header>

      <div className={hideRail ? "hb-body hb-body-norail" : "hb-body"}>
        {!hideRail ? (
          <nav className="hb-rail" aria-label={t("shell.nav.ariaLabel")}>
            {renderNavLinks()}
          </nav>
        ) : null}

        <main className="hb-main">
          <div className="hb-main-inner">
            {children}
            <footer className="hb-app-foot"><LegalLinks /></footer>
          </div>
        </main>
      </div>

      {!hideRail ? (
        <dialog
          ref={drawerRef}
          className="hb-drawer"
          aria-label={t("shell.nav.ariaLabel")}
          onCancel={(event) => {
            event.preventDefault();
            setDrawerOpen(false);
          }}
          onClick={(event) => {
            if (event.target === drawerRef.current) {
              setDrawerOpen(false);
            }
          }}
        >
          <div className="hb-drawer-head">
            <span className="hb-product">
              <Icon name="brand" />
              <span>{t("app.name")}</span>
            </span>
            <Button
              variant="icon"
              aria-label={t("common.closeMenu")}
              onClick={() => setDrawerOpen(false)}
            >
              <Icon name="close" />
            </Button>
          </div>
          <div className="hb-drawer-scroll">
            {!store.isSampleData ? (
              <ClerkDrawerOrgControls
                workspace={organization?.id}
                drawerRef={drawerRef}
                canManageOrg={capabilities["organization:manage"]}
                manageAction={manageAction}
                onAfterOpenModal={() => setDrawerOpen(false)}
              />
            ) : organization ? (
              <div className="hb-drawer-org">
                <div className="hb-row">
                  <OrgMark
                    logoKind={organization.logoKind}
                    initials={organization.initials}
                    name={organization.name}
                    decorative
                  />
                  <span className="hb-org-name hb-grow">
                    {organization.name}
                  </span>
                  {allowRenameOrg && capabilities["organization:manage"] ? (
                    <Button
                      variant="icon"
                      aria-label={t("shell.org.renameAriaLabel")}
                      onClick={() => {
                        setDrawerOpen(false);
                        setRenameValue(organization.name);
                        setRenameError(null);
                        setRenameOpen(true);
                      }}
                    >
                      <Icon name="pen" />
                    </Button>
                  ) : null}
                </div>
                {workspaces.length > 0 ? (
                  <div className="hb-nav">
                    <p className="hb-nav-group">{t("shell.org.menuLabel")}</p>
                    {workspaces.map((ws) => {
                      const isSelected = ws.id === activeWorkspaceId;
                      return (
                        <button
                          key={ws.id}
                          type="button"
                          className="hb-menu-item"
                          aria-pressed={isSelected}
                          onClick={() => {
                            void handleSwitchWorkspace(ws.id);
                            setDrawerOpen(false);
                          }}
                        >
                          <OrgMark
                            logoKind={ws.organization.logoKind}
                            initials={ws.organization.initials}
                            name={ws.organization.name}
                            decorative
                          />
                          <span className="hb-grow">
                            {ws.organization.name}
                          </span>
                          {isSelected ? <Icon name="check" size="sm" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
            {renderNavLinks(() => setDrawerOpen(false))}
          </div>
        </dialog>
      ) : null}

      {store.isSampleData ? (
        <Dialog
          open={renameOpen}
          onClose={() => setRenameOpen(false)}
          title={t("shell.org.renameDialogTitle")}
          footer={
            <>
              <Button variant="secondary" onClick={() => setRenameOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                type="submit"
                form="rename-org-form"
              >
                {t("shell.org.renameSave")}
              </Button>
            </>
          }
        >
          <form
            id="rename-org-form"
            className="hb-stack"
            onSubmit={(event) => void handleRenameSubmit(event)}
            noValidate
          >
            <div className="hb-field">
              <label className="hb-label" htmlFor={renameInputId}>
                {t("shell.org.renameLabel")}
              </label>
              <input
                id={renameInputId}
                className="hb-input"
                type="text"
                value={renameValue}
                onChange={(event) => {
                  setRenameValue(event.target.value);
                  if (renameError) setRenameError(null);
                }}
                aria-invalid={renameError ? "true" : undefined}
                aria-describedby={renameError ? renameErrId : undefined}
              />
              {renameError ? (
                <p className="hb-error" id={renameErrId}>
                  <Icon name="alertCircle" size="sm" />
                  <span>{renameError}</span>
                </p>
              ) : null}
            </div>
          </form>
        </Dialog>
      ) : null}
    </div>
  );
}
