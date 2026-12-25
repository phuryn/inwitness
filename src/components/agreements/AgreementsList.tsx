"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { DocThumb, EmptyState, StateTag, Tag } from "@/components/ui/Primitives";
import { AgreementStatusTag } from "./AgreementStatusTag";
import { formatDateTime, formatShortDate, t } from "@/i18n";
import { useDataStore } from "@/lib/data";
import type {
  Agreement,
  AgreementSigner,
  AgreementView,
  AgreementViewCounts,
  Member,
  Organization,
} from "@/lib/data";
import { summarizeAgreementState } from "@/lib/domain/rules";
import { deadlineWithinWeek, signingLinkState, signingWindowOpen } from "@/lib/domain/agreement-schedule";
import { folderDestinations, libraryHref, type Folder } from "@/lib/domain/library";

export interface AgreementsListProps {
  member: Member;
  organization: Organization;
  view: AgreementView;
  onSelectView: (view: AgreementView) => void;
  query: string;
  onQueryChange: (next: string) => void;
  agreements: Agreement[];
  counts: AgreementViewCounts;
  topBanner?: ReactNode;
  folders?: readonly Folder[];
}

function getViewCopy(
  view: AgreementView,
  orgName: string
): { heading: string; subtitle: string } {
  switch (view) {
    case "needs-signature":
      return {
        heading: t("agreements.view.needsSignature.heading"),
        subtitle: t("agreements.view.needsSignature.subtitle", { orgName }),
      };
    case "waiting":
      return {
        heading: t("agreements.view.waiting.heading"),
        subtitle: t("agreements.view.waiting.subtitle"),
      };
    case "completed":
      return {
        heading: t("agreements.view.completed.heading"),
        subtitle: t("agreements.view.completed.subtitle"),
      };
    case "drafts":
      return { heading: t("library.draftHeading"), subtitle: t("library.draftSubtitle") };
    case "everyone":
      return { heading: t("shell.nav.everyone"), subtitle: t("team.everyoneHelp", { orgName }) };
    case "all":
    default:
      return {
        heading: t("agreements.view.all.heading"),
        subtitle: t("agreements.view.all.subtitle", { orgName }),
      };
  }
}

function getEmptyCopy(view: AgreementView): { title: string; body: string } {
  switch (view) {
    case "needs-signature":
      return {
        title: t("agreements.empty.needsSignature.title"),
        body: t("agreements.empty.needsSignature.body"),
      };
    case "waiting":
      return {
        title: t("agreements.empty.waiting.title"),
        body: t("agreements.empty.waiting.body"),
      };
    case "completed":
      return {
        title: t("agreements.empty.completed.title"),
        body: t("agreements.empty.completed.body"),
      };
    case "drafts":
      return { title: t("library.draftEmpty"), body: t("library.draftEmptyHelp") };
    case "everyone":
      return { title: t("team.everyoneEmpty"), body: t("team.everyoneEmptyHelp") };
    case "all":
    default:
      return {
        title: t("agreements.empty.all.title"),
        body: t("agreements.empty.all.body"),
      };
  }
}

function agreementHref(agreement: Agreement) {
  const id = encodeURIComponent(agreement.id);
  return agreement.status === "draft" ? `/agreements/new?draft=${id}` : `/agreements/${id}`;
}

export function AgreementsList({
  member,
  organization,
  view,
  onSelectView,
  query,
  onQueryChange,
  agreements: allAgreements,
  counts,
  topBanner,
  folders,
}: AgreementsListProps) {
  const { isSampleData } = useDataStore();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [deadlineOnly, setDeadlineOnly] = useState(false);
  const [folderFilter, setFolderFilter] = useState("*");
  const [senderFilter, setSenderFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [clock, setClock] = useState(() => Date.now());
  const canFilterDeadline = view === "waiting" || view === "all" || view === "needs-signature";
  useEffect(() => {
    if (!canFilterDeadline) return;
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [canFilterDeadline]);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const statusFilterId = useId();
  const searchInputId = useId();

  useEffect(() => {
    if (!newMenuOpen) return;
    function handleOutside(event: MouseEvent) {
      if (
        newMenuRef.current &&
        !newMenuRef.current.contains(event.target as Node)
      ) {
        setNewMenuOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setNewMenuOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [newMenuOpen]);

  const { heading, subtitle } = getViewCopy(view, organization.name);
  const trimmedQuery = query.trim();
  const deadlineFilter = canFilterDeadline && deadlineOnly;
  const filtersActive = folderFilter !== "*" || Boolean(senderFilter || dateFilter);
  const paths = folderDestinations(folders ?? []);
  const folderLabels = new Map(paths.map(({ id, path }) => [id, path]));
  const senders = [...new Map(allAgreements.map((row) => [row.senderId, row.senderName])).entries()]
    .sort(([, first], [, second]) => first.localeCompare(second));
  const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: organization.timezone ?? "UTC" });
  const agreements = allAgreements.filter((row) => {
    const date = view === "drafts" ? row.createdAt : row.sentAt;
    return (!deadlineFilter || (signingWindowOpen(row, clock) && deadlineWithinWeek(row.expiresAt, clock))) &&
      (folderFilter === "*" || (row.folderId ?? "") === folderFilter) &&
      (!senderFilter || row.senderId === senderFilter) &&
      (!dateFilter || (date && localDate.format(new Date(date)) >= dateFilter));
  });

  function renderDeadline(agreement: Agreement) {
    if (!agreement.expiresAt || (agreement.status !== "waiting" && agreement.status !== "expired")) return null;
    return (
      <span className="hb-act hb-meta">
        <Icon name="clock" size="sm" />
        <span>
          {t("schedule.deadlineDate")} · <time dateTime={agreement.expiresAt}>{formatDateTime(agreement.expiresAt, organization.timezone)}</time>
        </span>
      </span>
    );
  }

  function renderWaitingSummary(agreement: Agreement) {
    const summary = summarizeAgreementState(agreement, member.email, member.id);
    if (summary.bucket === "drafts") return null;
    if (summary.bucket === "all") return agreement.closure?.reason
      ? <span className="hb-meta hb-reason">{agreement.closure.reason}</span> : null;
    if (summary.bucket === "completed") return null;
    const bounce = agreement.senderId === member.id && signingWindowOpen(agreement, clock)
      ? agreement.signers.find((signer) => signer.bouncedAt && signer.status !== "signed") : undefined;
    if (bounce) {
      return <div className="hb-stack-xs">
        <StateTag state="bad" icon="alertCircle">{t("schedule.bounced")}</StateTag>
        <span className="hb-meta">{bounce.email}</span>
        <div className="hb-row"><ButtonLink href={`/agreements/${encodeURIComponent(agreement.id)}?correct=${encodeURIComponent(bounce.id)}`}>
          <Icon name="pen" />{t("schedule.correctEmail")}
        </ButtonLink></div>
      </div>;
    }
    const signedText = t("agreements.row.signedCount", {
      signed: summary.signedCount,
      total: summary.totalSigners,
    });
    const predecessor = summary.signedSigners.at(-1);
    if (summary.currentTurn && summary.needsCurrentMemberSignature && predecessor) {
      return <span className="hb-meta">{t("order.predecessorSigned", { name: predecessor.name })} · {signedText}</span>;
    }
    if (summary.needsCurrentMemberSignature || !summary.waitingSigners.length) {
      return <span className="hb-meta">{signedText}</span>;
    }
    function signerLabel(signer: AgreementSigner) {
      const state = !isSampleData && agreement.senderId === member.id ? signingLinkState(agreement, signer, clock) : undefined;
      return state ? t(state === "opened" ? "agreements.row.linkOpened" : "agreements.row.linkUnopened", { name: signer.name })
        : signer.name;
    }
    const waitingNames = (summary.currentTurn ? [summary.currentTurn] : summary.waitingSigners).map(signerLabel).join(", ");
    if (summary.currentTurn && waitingNames === summary.currentTurn.name) {
      return <span className="hb-meta">{t("order.waitingFor", { name: summary.currentTurn.name })} · {signedText}</span>;
    }
    return (
      <span className="hb-meta">
        {t("agreements.row.waitingForNames", {
          names: waitingNames,
          signed: summary.signedCount,
          total: summary.totalSigners,
        })}
      </span>
    );
  }

  return (
    <div className="hb-stack">
      {topBanner}
      <div className="hb-head">
        <div className="hb-head-text">
          <h1 className="hb-h1">{heading}</h1>
          <p className="hb-sub">{subtitle}</p>
        </div>

        <div className="hb-menu-anchor" ref={newMenuRef}>
          <Button
            variant="primary"
            aria-haspopup="menu"
            aria-expanded={newMenuOpen}
            onClick={() => setNewMenuOpen((prev) => !prev)}
          >
            <Icon name="plus" />
            <span>{t("agreements.newAgreement")}</span>
            <Icon name="chevronDown" size="sm" />
          </Button>

          {newMenuOpen ? (
            <div
              className="hb-menu hb-menu-floating hb-menu-floating-end"
              role="menu"
              aria-label={t("agreements.newMenu.label")}
            >
              <Link
                href="/agreements/new"
                role="menuitem"
                className="hb-menu-item"
                onClick={() => setNewMenuOpen(false)}
              >
                <Icon name="send" size="sm" />
                <span>{t("agreements.newMenu.sendForSignature")}</span>
              </Link>
              <Link
                href="/agreements/new?mode=self"
                role="menuitem"
                className="hb-menu-item"
                onClick={() => setNewMenuOpen(false)}
              >
                <Icon name="pen" size="sm" />
                <span className="hb-stack-xs">
                  <span>{t("agreements.newMenu.signMyself")}</span>
                  <span className="hb-meta">
                    {t("agreements.newMenu.signMyselfHelp")}
                  </span>
                </span>
              </Link>
              {folders && <Link href="/templates" role="menuitem" className="hb-menu-item" onClick={() => setNewMenuOpen(false)}>
                <Icon name="copy" size="sm" /><span>{t("templates.useTemplate")}</span>
              </Link>}
            </div>
          ) : null}
        </div>
      </div>

      {/* Phone quick view switcher (scr-inbox-phone) */}
      <div className="hb-mobile-only">
        <div
          className="hb-seg hb-seg-fill hb-seg-three"
          role="group"
          aria-label={t("agreements.mobileViewsAriaLabel")}
        >
          <button
            type="button"
            className="hb-seg-item"
            aria-label={t("shell.nav.needsSignature")}
            aria-pressed={view === "needs-signature"}
            onClick={() => onSelectView("needs-signature")}
          >
            <span>{t("agreements.mobileTab.needsSignature")}</span>
            {counts["needs-signature"] > 0 ? (
              <span className="hb-count">{counts["needs-signature"]}</span>
            ) : null}
          </button>
          <button
            type="button"
            className="hb-seg-item"
            aria-label={t("shell.nav.waiting")}
            aria-pressed={view === "waiting"}
            onClick={() => onSelectView("waiting")}
          >
            <span>{t("agreements.mobileTab.waiting")}</span>
          </button>
          <button
            type="button"
            className="hb-seg-item"
            aria-pressed={view === "completed"}
            onClick={() => onSelectView("completed")}
          >
            <span>{t("agreements.mobileTab.completed")}</span>
          </button>
        </div>
      </div>

      <div className="hb-toolbar">
        <div className="hb-search">
          <span className="hb-search-icon">
            <Icon name="search" />
          </span>
          <label className="hb-sr" htmlFor={searchInputId}>
            {t("agreements.searchAriaLabel")}
          </label>
          <input
            id={searchInputId}
            className="hb-input"
            type="search"
            placeholder={t("agreements.searchPlaceholder")}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>

        {view !== "everyone" && <><label className="hb-sr" htmlFor={statusFilterId}>
          {t("agreements.statusFilterLabel")}
        </label>
        <select
          id={statusFilterId}
          className="hb-select hb-desktop-only"
          value={view}
          onChange={(event) =>
            onSelectView(event.target.value as AgreementView)
          }
        >
          <option value="all">{t("agreements.statusFilter.all")}</option>
          <option value="needs-signature">
            {t("agreements.statusFilter.needsSignature")}
          </option>
          <option value="waiting">
            {t("agreements.statusFilter.waiting")}
          </option>
          <option value="completed">
            {t("agreements.statusFilter.completed")}
          </option>
          <option value="drafts">{t("library.draftHeading")}</option>
        </select></>}
        {folders && <>
          <select className="hb-select" aria-label={t("library.folder")} value={folderFilter}
            onChange={(event) => setFolderFilter(event.target.value)}>
            <option value="*">{t("library.anyFolder")}</option>
            <option value="">{t("library.top")}</option>
            {paths.map(({ id, path }) => <option key={id} value={id}>{path}</option>)}
          </select>
          <select className="hb-select" aria-label={t("agreements.table.sender")} value={senderFilter}
            onChange={(event) => setSenderFilter(event.target.value)}>
            <option value="">{t("library.anySender")}</option>
            {senders.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <label className="hb-row hb-meta">{t(view === "drafts" ? "library.createdSince" : "library.date")}
            <input className="hb-input hb-input-auto" type="date" value={dateFilter} onChange={(event) => setDateFilter(event.target.value)} />
          </label>
        </>}
      </div>

      {canFilterDeadline && <label className="hb-check">
        <input type="checkbox" checked={deadlineOnly} onChange={(event) => {
          setClock(Date.now());
          setDeadlineOnly(event.target.checked);
        }} />
        {t("schedule.filterWeek")}
      </label>}
      {agreements.length === 0 ? (
        filtersActive ? (
          <EmptyState icon="search" title={t("library.noMatchingAgreements")}
            action={<Button onClick={() => { setFolderFilter("*"); setSenderFilter(""); setDateFilter(""); }}>
              {t("library.clearFilters")}
            </Button>} />
        ) : deadlineFilter ? (
          <EmptyState icon="clock" title={t("schedule.noDeadlines")} body={t("schedule.noDeadlinesBody")}
            action={<Button onClick={() => setDeadlineOnly(false)}>{t("schedule.clearFilter")}</Button>} />
        ) : trimmedQuery ? (
          <EmptyState
            icon="search"
            title={t("agreements.emptySearch.title", { query: trimmedQuery })}
            body={t("agreements.emptySearch.body")}
            action={
              <Button variant="secondary" onClick={() => onQueryChange("")}>
                {t("agreements.emptySearch.clear")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={view === "needs-signature" ? "checkCircle" : "file"}
            title={getEmptyCopy(view).title}
            body={getEmptyCopy(view).body}
          />
        )
      ) : (
        <>
          {/* Desktop table view (scr-agreements) */}
          <div className="hb-panel hb-desktop-only">
            <div className="hb-table-wrap">
              <table className="hb-table">
                <thead>
                  <tr>
                    <th scope="col">{t("agreements.table.title")}</th>
                    <th scope="col">{t("agreements.table.status")}</th>
                    <th scope="col">{t("agreements.table.sent")}</th>
                    <th scope="col">{t("agreements.table.sender")}</th>
                    <th scope="col">
                      <span className="hb-sr">
                        {t("agreements.table.actions")}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {agreements.map((agreement) => {
                    const summary = summarizeAgreementState(
                      agreement,
                      member.email,
                      member.id
                    );
                    const dateIso = agreement.sentAt ?? agreement.createdAt;
                    return (
                      <tr key={agreement.id}>
                        <td>
                          <div className="hb-doc">
                            <DocThumb />
                            <div className="hb-doc-text">
                              <Link
                                href={agreementHref(agreement)}
                                className="hb-row-title"
                              >
                                {agreement.title}
                              </Link>
                              <span className="hb-row-sub">
                                {agreement.isSample && <Tag>{t("sign.sampleTag")}</Tag>}
                                <span className="hb-mono hb-token">
                                  {agreement.code}
                                </span>
                                {agreement.folderId && <Link className="hb-link hb-row" href={libraryHref(agreement.folderId)}>
                                  <Icon name="folder" size="sm" />{folderLabels.get(agreement.folderId)}
                                </Link>}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="hb-cell-stack">
                            <AgreementStatusTag agreement={agreement} member={member} timezone={organization.timezone} />
                            {renderWaitingSummary(agreement)}
                            {renderDeadline(agreement)}
                          </div>
                        </td>
                        <td>
                          <span className="hb-token">
                            {agreement.status === "draft" ? t("agreements.row.notSent") : formatShortDate(dateIso, organization.timezone)}
                          </span>
                        </td>
                        <td>{view === "everyone" ? <div className="hb-cell-stack">
                          <span>{agreement.senderName}</span>
                          {agreement.sentByName && <span className="hb-meta">{t("team.originalSender", { name: agreement.sentByName })}</span>}
                        </div> : agreement.senderFirstName}</td>
                        <td className="hb-cell-end">
                          <div className="hb-row-actions">
                            {summary.needsCurrentMemberSignature &&
                            (isSampleData || summary.currentMemberSigner?.isOrgMember || member.emailVerified) ? (
                              <ButtonLink
                                href={`/agreements/${encodeURIComponent(agreement.id)}/sign`}
                                variant="primary"
                              >
                                <Icon name="pen" />
                                <span>{t("agreements.row.signAction")}</span>
                              </ButtonLink>
                            ) : (
                              <ButtonLink
                                href={agreementHref(agreement)}
                                variant="secondary"
                              >
                                {t("agreements.row.openAction")}
                              </ButtonLink>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Phone single-column list view (scr-inbox-phone) */}
          <div className="hb-mobile-only">
            <ul className="hb-mobile-list" aria-label={heading}>
              {agreements.map((agreement) => {
                const summary = summarizeAgreementState(
                  agreement,
                  member.email,
                  member.id
                );
                const latestSigned =
                  summary.signedSigners[summary.signedSigners.length - 1];
                return (
                  <li key={agreement.id} className="hb-mobile-row">
                    <div className="hb-doc">
                      <DocThumb />
                      <div className="hb-mobile-row-text">
                        <Link
                          href={agreementHref(agreement)}
                          className="hb-row-title"
                        >
                          {agreement.title}
                        </Link>
                        <span className="hb-row-sub">
                          {t("agreements.row.fromSender", {
                            name: view === "everyone" ? agreement.senderName : agreement.senderFirstName,
                          })}
                        </span>
                        {agreement.sentByName && <span className="hb-row-sub">{t("team.originalSender", { name: agreement.sentByName })}</span>}
                        <div className="hb-cell-stack">
                          {agreement.isSample && <Tag>{t("sign.sampleTag")}</Tag>}
                          <AgreementStatusTag agreement={agreement} member={member} timezone={organization.timezone} />
                          {renderWaitingSummary(agreement)}
                          {renderDeadline(agreement)}
                        </div>
                        {summary.bucket !== "completed" && latestSigned && !(agreement.signInOrder && summary.needsCurrentMemberSignature) ? (
                          <span className="hb-act">
                            <Icon name="check" size="sm" />
                            <span>
                              {t("agreements.row.signerSignedNote", {
                                name: latestSigned.name,
                              })}
                            </span>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {summary.needsCurrentMemberSignature &&
                    (isSampleData || summary.currentMemberSigner?.isOrgMember || member.emailVerified) ? (
                      <ButtonLink
                        href={`/agreements/${encodeURIComponent(agreement.id)}/sign`}
                        variant="primary"
                      >
                        <Icon name="pen" />
                        <span>{t("agreements.row.signAction")}</span>
                      </ButtonLink>
                    ) : (
                      <ButtonLink
                          href={agreementHref(agreement)}
                        variant="secondary"
                      >
                        {t("agreements.row.openAction")}
                      </ButtonLink>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
