"use client";

import { SiteFooter } from "@/components/shell/SiteFooter";
import { useState, type ReactNode } from "react";
import { ActionMenu } from "@/components/ui/ActionMenu";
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
  const [helpOpen, setHelpOpen] = useState(false);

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
        {showTools && <ActionMenu label={t("common.menu")} trigger={{
          variant: "icon",
          "aria-label": t(decline ? "closure.signerMenu" : downloadPdf ? "sign.menuAriaLabel" : "common.menu"),
          children: <Icon name="more" />,
        }}>
          {downloadPdf && <button type="button" className="hb-menu-item" role="menuitem" tabIndex={-1}
            disabled={downloadPdf.disabled} onClick={downloadPdf.run}>
            <Icon name="download" />{t("sign.menuDownloadPdf")}
          </button>}
          {decline && <button type="button" className="hb-menu-item hb-menu-item-danger" role="menuitem" tabIndex={-1}
            onClick={decline}>
            <Icon name="close" />{t("closure.declineMenu")}
          </button>}
          <button type="button" className="hb-menu-item" role="menuitem" tabIndex={-1} onClick={() => setHelpOpen(true)}>
            <Icon name="help" />{t("sign.menuHelp")}
          </button>
        </ActionMenu>}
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

export function SignerFooter({ newTab }: { newTab?: boolean } = {}) {
  return <SiteFooter variant="signer" newTab={newTab} />;
}
