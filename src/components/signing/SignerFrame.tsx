"use client";

import { LegalLinks } from "@/components/shell/LegalLinks";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { t } from "@/i18n";
import type { SigningHeaderDetails } from "@/lib/data/types";
import { SigningCompanyDetails, SigningOrganizationMark } from "./SigningOrganization";

type SignerFrameProps = Partial<SigningHeaderDetails> & {
  children: ReactNode;
  sampleData?: boolean;
  showTools?: boolean;
  downloadPdf?: { run: () => void; disabled: boolean };
  decline?: () => void;
};

export function SignerFrame({ children, title, senderName, organization, sampleData, showTools = true, downloadPdf, decline }: SignerFrameProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function dismissOutside(event: MouseEvent) {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("mousedown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [menuOpen]);

  const senderLine = organization && senderName
    ? organization.name.trim().toLowerCase() === senderName.trim().toLowerCase()
      ? t("sign.fromSenderOnly", { senderName })
      : t("sign.fromSenderWithOrg", { senderName, orgName: organization.name })
    : undefined;

  return (
    <div className="hb-sign-shell">
      <header className="hb-appbar">
        {organization ? (
          <SigningOrganizationMark organization={organization} fallbackName={senderName ?? organization.name} />
        ) : <Icon name="brand" />}
        <span className="hb-appbar-title">
          <span className="hb-appbar-doc">{title ?? t("app.name")}</span>
          {senderLine && <span className="hb-meta">{senderLine}</span>}
          {organization && <SigningCompanyDetails organization={organization} />}
        </span>
        {sampleData && <span className="hb-tag">{t("app.sampleDataTag")}</span>}
        {showTools && <ThemeToggle />}
        {showTools && <div className="hb-menu-anchor" ref={menuRef}>
          <Button
            variant="icon"
            aria-label={t(decline ? "closure.signerMenu" : downloadPdf ? "sign.menuAriaLabel" : "common.menu")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <Icon name="more" />
          </Button>
          {menuOpen && (
            <div className="hb-menu hb-menu-floating hb-menu-floating-end" role="menu" aria-label={t("common.menu")}>
              {downloadPdf && (
                <button
                  type="button"
                  className="hb-menu-item"
                  role="menuitem"
                  disabled={downloadPdf.disabled}
                  onClick={() => {
                    setMenuOpen(false);
                    downloadPdf.run();
                  }}
                >
                  <Icon name="download" />
                  <span>{t("sign.menuDownloadPdf")}</span>
                </button>
              )}
              {decline && (
                <button type="button" className="hb-menu-item hb-menu-item-danger" role="menuitem"
                  onClick={() => {
                    menuRef.current?.querySelector("button")?.focus();
                    setMenuOpen(false);
                    decline();
                  }}>
                  <Icon name="close" />{t("closure.declineMenu")}
                </button>
              )}
              <button
                type="button"
                className="hb-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setHelpOpen(true);
                }}
              >
                <Icon name="help" />
                <span>{t("sign.menuHelp")}</span>
              </button>
            </div>
          )}
        </div>}
      </header>
      {children}
      <Dialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title={t("sign.help.title")}
        footer={
          <Button variant="primary" onClick={() => setHelpOpen(false)}>
            {t("common.close")}
          </Button>
        }
      >
        <div className="hb-stack-sm">
          <p>{t("sign.help.body1")}</p>
          <p>{t("sign.help.body2")}</p>
          <p>{t("sign.help.body3")}</p>
        </div>
      </Dialog>
    </div>
  );
}

export function SignerFooter({ fullPage = false }: { fullPage?: boolean } = {}) {
  return (
    <footer className="hb-sign-foot" aria-label={t("sign.footerAriaLabel")}>
      <span className="hb-inline">
        <Icon name="brand" size="sm" />
        <span>{t("app.name")}</span>
      </span>
      <LegalLinks fullPage={fullPage} />
    </footer>
  );
}
