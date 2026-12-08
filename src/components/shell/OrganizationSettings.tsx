"use client";

import { useClerk } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { readCompanyDetailsAction, readUsageAction, saveCompanyDetailsAction } from "@/app/actions/organization";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Banner, Tag } from "@/components/ui/Primitives";
import { formatDateTime, t } from "@/i18n";
import { runClientAction, type ActionResult } from "@/lib/actions/client";
import { clerkAppearance } from "@/lib/auth/clerk-appearance";
import { companyAddressLength, companyNumberLength } from "@/lib/domain/workspace-identity";
import type { AgreementUsageRow } from "@/lib/supabase/types";
import { CloseOrganizationPage } from "./CloseOrganizationPage";

export const settingsPages = {
  usage: { path: "usage-and-limits", title: "organization.usage", icon: "clock" },
  company: { path: "company-details", title: "organization.company", icon: "building" },
  close: { path: "close-organization", title: "erase.closeOrganization", icon: "trash" },
} as const;
type CustomSettingsPage = keyof typeof settingsPages;
type SettingsPage = CustomSettingsPage | "members" | "general";

function useSettings<T>(workspace: string, load: (workspace: string) => Promise<ActionResult<T>>) {
  const [result, setResult] = useState<ActionResult<T>>();
  useEffect(() => {
    let active = true;
    void runClientAction(() => load(workspace), t("auth.actionFailed")).then((data) => {
      if (active) setResult(data);
    });
    return () => { active = false; };
  }, [workspace, load]);
  return result;
}

function UsagePeriod({ label, count, limit, reset, timezone }: {
  label: string; count: number; limit: number; reset: string; timezone: string;
}) {
  return <div className="hb-stack-sm">
    <div className="hb-card-head">
      <strong>{label}</strong>
      <span className="hb-token">{t("organization.ofLimit", { count, limit })}</span>
    </div>
    <meter className="hb-usage-meter" aria-label={label} max={limit || 1} value={limit ? Math.min(count, limit) : 1} />
    <p className="hb-meta">{t("organization.resetsAt", { date: formatDateTime(reset, timezone) })}</p>
  </div>;
}

function Usage({ usage }: { usage: AgreementUsageRow }) {
  return <>
    <p className="hb-meta">{t("organization.usageTimezone", { timezone: usage.timezone })}</p>
    <UsagePeriod label={t("organization.today")} count={usage.daily_count} limit={usage.daily_limit}
      reset={usage.daily_reset_at} timezone={usage.timezone} />
    <UsagePeriod label={t("organization.month")} count={usage.monthly_count} limit={usage.monthly_limit}
      reset={usage.monthly_reset_at} timezone={usage.timezone} />
    <p className="hb-help">{t("organization.usageHelp")}</p>
    <p className="hb-help">{t("organization.recipientAllowance")}</p>
  </>;
}

function UsagePage({ workspace }: { workspace: string }) {
  const result = useSettings(workspace, readUsageAction);
  return <section className="hb-org-settings hb-stack">
    <div className="hb-card-head">
      <h2 className="hb-h2">{t("organization.usage")}</h2>
      <Tag>{t("organization.free")}</Tag>
    </div>
    {!result ? <p role="status">{t("common.loading")}</p> : result.ok
      ? <Usage usage={result.data} /> : <Banner tone="bad">{result.error}</Banner>}
  </section>;
}

function CompanyForm({ workspace, initial }: { workspace: string; initial: { address: string; number: string } }) {
  const router = useRouter();
  const [address, setAddress] = useState(initial.address);
  const [number, setNumber] = useState(initial.number);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ActionResult<{ address: string; number: string }>>();

  return <form className="hb-stack" onSubmit={(event) => {
    event.preventDefault();
    setBusy(true);
    setStatus(undefined);
    void runClientAction(() => saveCompanyDetailsAction(workspace, { address, number }), t("auth.actionFailed"))
      .then((result) => {
        setStatus(result);
        if (result.ok) {
          setAddress(result.data.address);
          setNumber(result.data.number);
          router.refresh();
        }
      }).finally(() => setBusy(false));
  }}>
    <label className="hb-field">
      <span className="hb-label">{t("organization.address")}</span>
      <textarea className="hb-input" rows={3} maxLength={companyAddressLength}
        value={address} disabled={busy} onChange={(event) => { setAddress(event.target.value); setStatus(undefined); }} />
    </label>
    <label className="hb-field">
      <span className="hb-label">{t("organization.number")}</span>
      <input className="hb-input" maxLength={companyNumberLength}
        value={number} disabled={busy} onChange={(event) => { setNumber(event.target.value); setStatus(undefined); }} />
    </label>
    <div className="hb-row">
      <Button variant="primary" type="submit" disabled={busy}>{t("organization.saveDetails")}</Button>
    </div>
    {status && <Banner tone={status.ok ? "good" : "bad"}>{status.ok ? t("organization.companySaved") : status.error}</Banner>}
  </form>;
}

function CompanyPage({ workspace }: { workspace: string }) {
  const result = useSettings(workspace, readCompanyDetailsAction);
  return <section className="hb-org-settings hb-stack">
    <div className="hb-stack-sm">
      <h2 className="hb-h2">{t("organization.company")}</h2>
      <p className="hb-help">{t("organization.companyHelp")}</p>
    </div>
    {!result ? <p role="status">{t("common.loading")}</p> : result.ok
      ? <CompanyForm workspace={workspace} initial={result.data} /> : <Banner tone="bad">{result.error}</Banner>}
  </section>;
}

export function OrganizationSettingsPage({ workspace, page }: { workspace: string; page: CustomSettingsPage }) {
  if (page === "close") return <CloseOrganizationPage key={workspace} workspace={workspace} />;
  return page === "usage" ? <UsagePage key={workspace} workspace={workspace} /> : <CompanyPage key={workspace} workspace={workspace} />;
}

export function OrganizationSettingsButton({ workspace, page, children, className, beforeOpen, ...props }: {
  workspace: string; page: SettingsPage; children: ReactNode; beforeOpen?: () => void;
} & Pick<ButtonProps, "className" | "aria-label">) {
  const clerk = useClerk();
  const router = useRouter();
  const observer = useRef<MutationObserver | null>(null);
  const [portals, setPortals] = useState<Record<string, HTMLDivElement>>({});
  useEffect(() => () => observer.current?.disconnect(), []);

  function open() {
    beforeOpen?.();
    const portal = (key: string) => ({
      mount: (node: HTMLDivElement) => setPortals((current) => ({ ...current, [key]: node })),
      unmount: (node?: HTMLDivElement) => setPortals((current) => {
        if (node && current[key] !== node) return current;
        const remaining = { ...current };
        delete remaining[key];
        return remaining;
      }),
    });
    const customPages = (Object.keys(settingsPages) as CustomSettingsPage[]).map((key) => {
      const { mount, unmount } = portal(key);
      const { mount: mountIcon, unmount: unmountIcon } = portal(`icon-${key}`);
      return { label: t(settingsPages[key].title), url: settingsPages[key].path, mount, unmount, mountIcon, unmountIcon };
    });
    const path = page === "members" ? "organization-members" : page === "general" ? "organization-general" : settingsPages[page].path;
    clerk.openOrganizationProfile({ appearance: clerkAppearance, customPages, __experimental_startPath: `/${path}` });

    observer.current?.disconnect();
    let dialog = document.querySelector(".cl-organizationProfile-root");
    observer.current = new MutationObserver(() => {
      if (dialog && !dialog.isConnected) {
        observer.current?.disconnect();
        router.refresh();
      } else {
        dialog ??= document.querySelector(".cl-organizationProfile-root");
      }
    });
    observer.current.observe(document.body, { childList: true, subtree: true });
  }

  return <>
    <button type="button" className={className ?? "hb-btn"} onClick={open} {...props}>{children}</button>
    {(Object.keys(settingsPages) as CustomSettingsPage[]).map((key) => portals[key]
      ? createPortal(<OrganizationSettingsPage workspace={workspace} page={key} />, portals[key], `page-${key}`) : null)}
    {(Object.keys(settingsPages) as CustomSettingsPage[]).map((key) => portals[`icon-${key}`]
      ? createPortal(<Icon name={settingsPages[key].icon} />, portals[`icon-${key}`], `icon-${key}`) : null)}
  </>;
}
