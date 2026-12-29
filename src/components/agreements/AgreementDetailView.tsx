"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { ReadonlyPdfField } from "@/components/pdf/ReadonlyPdfField";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { AppShell } from "@/components/shell/AppShell";
import { CompletionDownloadLinks } from "@/components/agreements/CompletionDownloadLinks";
import { SendCompletedCopy } from "@/components/agreements/SendCompletedCopy";
import { AgreementFingerprints } from "@/components/agreements/AgreementFingerprints";
import { AgreementClosureDialog } from "@/components/agreements/AgreementClosureDialog";
import { AgreementClosedTag } from "@/components/agreements/AgreementClosedTag";
import { AgreementScheduleCard } from "@/components/agreements/AgreementScheduleCard";
import { CorrectSignerDialog } from "@/components/agreements/CorrectSignerDialog";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { Button, ButtonLink } from "@/components/ui/Button";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Dialog } from "@/components/ui/Dialog";
import { Icon, type IconName } from "@/components/ui/Icon";
import {
  Avatar,
  Banner,
  Card,
  CardHead,
  DocThumb,
  EmptyState,
  StateTag,
} from "@/components/ui/Primitives";
import {
  formatDate,
  formatDateTime,
  formatShortDateTime,
  joinNames,
  t,
} from "@/i18n";
import {
  useAgreementsRepository,
  useDataStore,
  useDataStoreVersion,
  useMemberCapabilities,
  useMemberRepository,
  type Agreement,
  type AgreementEventKind,
  type AgreementSigner,
  type Member,
  type SampleWorkspaceId,
} from "@/lib/data";
import {
  collapseEvidenceActivity, EVIDENCE_TIME_ZONE, evidenceDateTime, evidenceEventText, evidenceTimezoneLabel, identificationLabel,
  type EvidenceSigner,
} from "@/lib/data/agreement-evidence";
import {
  isOnlySelfSigning,
  normalizeEmail,
  summarizeAgreementState,
} from "@/lib/domain/rules";
import {
  A4_PAGE_SIZE_PT,
  type PdfPageSize,
} from "@/lib/pdf/geometry";
import { computeFieldTextFit } from "@/lib/pdf/fit";
import { formatStampedFieldText } from "@/lib/pdf/format";
import type { RenderedPageMetrics } from "@/lib/pdf/viewer";
import { copyableAgreementStatuses } from "@/lib/domain/agreement-closure";
import { DeleteAgreementButton } from "./DeleteAgreementButton";
import { correctionEligibility, reminderTiming, signingLinkState, signingWindowOpen } from "@/lib/domain/agreement-schedule";
import { FolderBreadcrumbs, FolderPicker, SavedFolder } from "@/components/library/FolderPicker";
import { moveAgreementAction } from "@/app/actions/agreements";
import { runClientAction } from "@/lib/actions/client";
import type { Folder } from "@/lib/domain/library";

const SignatureStampPreview = dynamic(() => import("@/components/pdf/SignatureStampPreview")
  .then((module) => module.SignatureStampPreview));

const EVENT_ICONS: Record<AgreementEventKind, IconName> = {
  created: "file",
  sent: "send",
  delivered: "mail",
  opened: "eye",
  consented: "checkCircle",
  field_filled: "pen",
  signed: "signature",
  completed: "checkCircle",
  emailed: "mail",
  copy_requested: "mail",
  order_set: "list",
  declined: "close",
  voided: "close",
  expired: "clock",
  reminded: "bell",
  bounced: "alertCircle",
  corrected: "pen",
  sender_taken_over: "user",
};

function triggerPdfDownload(bytes: Uint8Array, fileName: string) {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface AgreementDetailViewProps {
  agreementId: string;
  initial?: { agreement: Agreement; member: Member; timezone: string };
  folders?: readonly Folder[];
}

export function AgreementDetailView({ agreementId, initial, folders }: AgreementDetailViewProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const store = useDataStore();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();
  const version = useDataStoreVersion();
  const capabilities = useMemberCapabilities();
  const [moveOpen, setMoveOpen] = useState(false);

  const justSent = searchParams.get("justSent") === "1";
  const rawWorkspace = searchParams.get("workspace");
  const workspaceParam: SampleWorkspaceId | null =
    rawWorkspace === "brightline" || rawWorkspace === "first-run"
      ? rawWorkspace
      : null;

  useEffect(() => {
    if (
      workspaceParam &&
      memberRepo.switchSampleWorkspace &&
      memberRepo.getActiveSampleWorkspaceId &&
      memberRepo.getActiveSampleWorkspaceId() !== workspaceParam
    ) {
      void memberRepo.switchSampleWorkspace(workspaceParam);
    }
  }, [workspaceParam, memberRepo]);

  const [member, setMember] = useState<Member | null>(initial?.member ?? null);
  const [workspaceTimezone, setTimezone] = useState(initial?.timezone ?? "UTC");
  const [agreement, setAgreement] = useState<Agreement | null>(initial?.agreement ?? null);
  const [loaded, setLoaded] = useState(Boolean(initial));
  const [loadError, setLoadError] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [takeOverFrom, setTakeOverFrom] = useState<{ id: string; name: string } | null>(null);
  const [takeOverBusy, setTakeOverBusy] = useState(false);
  const [takeOverError, setTakeOverError] = useState<string | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [correctId, setCorrectId] = useState(() => searchParams.get("correct"));
  const [reminding, setReminding] = useState<string | null>(null);
  const [scheduleMessage, setScheduleMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (agreement?.status !== "waiting") return;
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [agreement?.status]);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [viewerPage, setViewerPage] = useState(initial?.agreement.document.pageCount ?? 1);
  const [pageSizes, setPageSizes] = useState<Record<number, PdfPageSize>>({});
  const [renderScale, setRenderScale] = useState(1);
  const [previewTokens, setPreviewTokens] = useState<Record<string, string>>(
    {}
  );

  const downloadHeadingId = useId();
  const signedPdfHeadingId = useId();
  const signersHeadingId = useId();
  const activityHeadingId = useId();
  const sealHeadingId = useId();
  const docHeadingId = useId();

  useEffect(() => {
    let active = true;
    async function load() {
      const [{ member: currentMember, organization }, found] = await Promise.all([
        memberRepo.getCurrentMember(),
        initial && version === 0 ? Promise.resolve(initial.agreement) : agreementsRepo.getAgreement(agreementId),
      ]);
      if (!active) return;
      setMember(currentMember);
      setTimezone(organization.timezone);
      setAgreement(found);
      setLoadError(false);
      if (found) {
        setViewerPage(found.document.pageCount);

        // Sample-only preview links for non-self signers (never implemented in Phase 1b).
        if (store.isSampleData && agreementsRepo.getSamplePreviewToken) {
          const entries = await Promise.all(
            found.signers
              .filter(
                (s) =>
                  s.status !== "signed" &&
                  normalizeEmail(s.email) !==
                    normalizeEmail(currentMember.email)
              )
              .map(async (s) => {
                const tok = await agreementsRepo.getSamplePreviewToken?.(
                  found.id,
                  s.id
                );
                return [s.id, tok] as const;
              })
          );
          if (!active) return;
          const map: Record<string, string> = {};
          for (const [signerId, tok] of entries) {
            if (tok) map[signerId] = tok;
          }
          setPreviewTokens(map);
        } else {
          setPreviewTokens({});
        }
      } else {
        setPreviewTokens({});
      }
      setLoaded(true);
    }
    void load().catch(() => {
      if (active) {
        setLoadError(true);
        setLoaded(true);
      }
    });
    return () => {
      active = false;
    };
  }, [agreementId, initial, memberRepo, agreementsRepo, store.isSampleData, version]);

  // Single shared PDF.js document instance loaded strictly via workspace-authorized document id.
  const shouldLoadPdf = Boolean(
    agreement && (agreement.status === "completed" || previewOpen)
  );
  const pdf = useSharedPdfDocument(
    shouldLoadPdf && agreement ? agreement.document.id + ":" + agreement.status : null,
    () =>
      agreement
        ? agreement.status === "completed" && agreementsRepo.getSignedPdfBytes
          ? agreementsRepo.getSignedPdfBytes(agreement.id)
          : agreementsRepo.getDocumentBytes(agreement.document.id)
        : Promise.resolve(null)
  );

  async function openPreview() {
    setPreviewLoading(true);
    setPreviewError(false);
    try {
      const current = await agreementsRepo.getAgreement(agreementId);
      if (!current) throw new Error(t("pdf.loadError"));
      setAgreement(current);
      setPageSizes({});
      setViewerPage(1);
      setPreviewOpen(true);
    } catch {
      setPreviewError(true);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleDownloadSignedPdf() {
    if (!agreement) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const sourceBytes = pdf.bytes ?? await (agreementsRepo.getSignedPdfBytes
        ? agreementsRepo.getSignedPdfBytes(agreement.id)
        : agreementsRepo.getDocumentBytes(agreement.document.id));
      if (!sourceBytes) {
        throw new Error(t("pdf.loadError"));
      }
      const stamped = agreementsRepo.getSignedPdfBytes ? sourceBytes
        : await (await import("@/lib/pdf/stamp")).stampAgreementPdf(sourceBytes, agreement);
      const safeName = agreement.document.fileName.replace(/\.pdf$/i, "");
      triggerPdfDownload(stamped, `${safeName}_signed.pdf`);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : t("pdf.loadError")
      );
    } finally {
      setDownloading(false);
    }
  }

  async function handleDownloadOriginalPdf() {
    if (!agreement) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const sourceBytes =
        pdf.bytes ??
        (await agreementsRepo.getDocumentBytes(agreement.document.id));
      if (!sourceBytes) {
        throw new Error(t("pdf.loadError"));
      }
      triggerPdfDownload(sourceBytes, agreement.document.fileName);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : t("pdf.loadError")
      );
    } finally {
      setDownloading(false);
    }
  }

  const handlePageRendered = useCallback((metrics: RenderedPageMetrics) => {
    setPageSizes((prev) => {
      const existing = prev[metrics.pageNumber];
      if (
        existing &&
        existing.width === metrics.widthPt &&
        existing.height === metrics.heightPt
      ) {
        return prev;
      }
      return {
        ...prev,
        [metrics.pageNumber]: {
          width: metrics.widthPt,
          height: metrics.heightPt,
        },
      };
    });
    setRenderScale((prev) => (prev === metrics.scale ? prev : metrics.scale));
  }, []);

  const summary = agreement && member ? summarizeAgreementState(agreement, member.email, member.id) : null;
  const otherSigners = agreement && member
    ? agreement.signers.filter((signer) => normalizeEmail(signer.email) !== normalizeEmail(member.email)) : [];
  const evidence = agreement?.evidence;
  const justSentAndWaiting = justSent && agreement?.status === "waiting";
  const showJustSentBanner = justSentAndWaiting && !bannerDismissed;
  const invitationsPending = agreement && (agreement.signInOrder
    ? Boolean(summary?.currentTurn && !evidence?.signers.find((signer) => signer.id === summary.currentTurn?.id)?.sentAt)
    : evidence ? evidence.signers.some((signer) => signer.memberId !== agreement.senderId && !signer.sentAt)
    : !store.isSampleData && otherSigners.length > agreement.events.filter((event) => event.kind === "emailed").length);
  const refreshInvitations = justSentAndWaiting && !store.isSampleData && agreement?.senderId === member?.id && invitationsPending;

  useEffect(() => {
    if (!refreshInvitations) return;
    let active = true;
    let reading = false;
    let checks = 0;
    const timer = window.setInterval(() => {
      checks += 1;
      if (checks === 4) window.clearInterval(timer);
      if (reading) return;
      reading = true;
      void agreementsRepo.getAgreement(agreementId).then((found) => {
        if (active && found) setAgreement(found);
      }).catch(() => undefined).finally(() => { reading = false; });
    }, 1_500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [agreementId, agreementsRepo, refreshInvitations]);

  if (!loaded) {
    return (
      <AppShell activeView="all">
        <MemberLoading />
      </AppShell>
    );
  }

  if (loadError) {
    return <AppShell activeView="all"><Banner tone="bad">{t("auth.actionFailed")}</Banner></AppShell>;
  }

  if (!agreement || !member || !summary) {
    return (
      <AppShell activeView="all">
        <EmptyState
          icon="file"
          title={t("detail.notFoundTitle")}
          body={t("detail.notFoundBody")}
          action={
            <ButtonLink href="/agreements" variant="primary">
              {t("detail.backToAgreements")}
            </ButtonLink>
          }
        />
      </AppShell>
    );
  }

  const seal = evidence?.events.find((event) => event.kind === "completed")?.seal;
  const decline = evidence?.events.find((event) => event.kind === "declined");
  const timezone = evidence ? EVIDENCE_TIME_ZONE : workspaceTimezone;
  const activity = evidence ? collapseEvidenceActivity(evidence.events) : null;
  const activityCount = evidence?.events.length ?? agreement.events.length;
  const dateTime = (at: string) => formatDateTime(at, timezone, !evidence);
  const shortDateTime = (at: string) => formatShortDateTime(at, timezone, !evidence);
  const workspaceShortTime = (at: string, showZone = false) => formatShortDateTime(at, workspaceTimezone, showZone);
  const windowOpen = signingWindowOpen(agreement, clock);
  const canSign = windowOpen && summary.needsCurrentMemberSignature &&
    (store.isSampleData || summary.currentMemberSigner?.isOrgMember || member.emailVerified);
  const isCompleted = summary.bucket === "completed";
  const stopped = agreement.status === "declined" || agreement.status === "voided" || agreement.status === "expired";
  const isSender = agreement.senderId === member.id;
  const sentBy = evidence?.events.find((event) => event.kind === "sent")?.actor;
  const canTakeOver = !isSender && windowOpen && capabilities["agreements:take_over"] && agreementsRepo.takeOverAgreement;
  const canCopy = isSender && copyableAgreementStatuses.includes(agreement.status) && agreementsRepo.copyAgreementDraft;
  const canManage = isSender && windowOpen;
  const canVoid = canManage && agreementsRepo.voidAgreement;
  const canDelete = (isSender || capabilities["organization:manage"]) && (stopped || isCompleted);
  const hasDownloads = isCompleted && agreement.hasCertificate;
  const correctionSigner = canManage ? agreement.signers.find((signer) => signer.id === correctId && signer.status !== "signed") : undefined;
  const downloadBase = `/api/agreements/${encodeURIComponent(agreement.id)}/signed-pdf`;
  const onlySelf = isOnlySelfSigning(agreement.signers, member.email);
  const externalHandoff = isSender && !invitationsPending && agreement.signers.some((signer) => !signer.isOrgMember && signer.invitedAt);
  const signerMap = new Map(agreement.signers.map((s) => [s.id, s]));
  const currentPageSize = pageSizes[viewerPage] ?? A4_PAGE_SIZE_PT;
  const completedPageFields = agreement.fields.filter(
    (f) =>
      f.rect.page === viewerPage &&
      f.value !== undefined &&
      f.value !== "" &&
      f.value !== false
  );

  async function copyDraft() {
    if (!agreementsRepo.copyAgreementDraft || copyBusy) return;
    setCopyBusy(true);
    setCopyError(null);
    try {
      const id = await agreementsRepo.copyAgreementDraft(agreementId);
      router.push(`/agreements/new?draft=${encodeURIComponent(id)}`);
    } catch (error) {
      setCopyError(error instanceof Error ? error.message : t("closure.copyFailed"));
    } finally {
      setCopyBusy(false);
    }
  }

  async function remind(signer: AgreementSigner) {
    if (!agreementsRepo.remindSigner || reminding) return;
    setReminding(signer.id);
    setScheduleMessage(null);
    try {
      await agreementsRepo.remindSigner(agreementId, signer.id);
      setScheduleMessage({
        text: t(signer.invitationUnconfirmed ? "schedule.invitationQueued" : "schedule.remindQueued"), error: false,
      });
    } catch (error) {
      setScheduleMessage({ text: error instanceof Error ? error.message : t("auth.actionFailed"), error: true });
    } finally {
      setReminding(null);
    }
  }

  function renderMore(deleteItem?: ReactNode) {
    if (!canVoid && !deleteItem && !hasDownloads) return null;
    return <ActionMenu label={t("proof.more")} trigger={{ children: <><Icon name="chevronDown" />{t("proof.more")}</> }}>
      {hasDownloads && <>
        <a className="hb-menu-item" role="menuitem" tabIndex={-1} href={downloadBase} download>
          <Icon name="download" size="sm" />{t("proof.signed")}
        </a>
        {agreement?.document.hasUploadedOriginal && (
          <a className="hb-menu-item" role="menuitem" tabIndex={-1} href={downloadBase + "?file=original"} download>
            <Icon name="file" size="sm" />{t("proof.original")}
          </a>
        )}
      </>}
      {canVoid && <button type="button" className="hb-menu-item hb-menu-item-danger" role="menuitem" tabIndex={-1}
        onClick={() => setVoidOpen(true)}>
        <Icon name="close" />{t("closure.void")}
      </button>}
      {deleteItem}
    </ActionMenu>;
  }

  return (
    <AppShell activeView={summary.bucket} folders={folders}>
      <div className="hb-stack">
        {folders && agreement.folderId ?
          <FolderBreadcrumbs folders={folders} folderId={agreement.folderId} current={agreement.code} /> :
          <nav className="hb-crumbs" aria-label={t("detail.breadcrumbAriaLabel")}>
          <Link href="/agreements" className="hb-link hb-tap-link">
            {t("detail.breadcrumbHome")}
          </Link>
          <span aria-hidden="true">/</span>
          <span className="hb-mono hb-token">{agreement.code}</span>
          </nav>}

        <div className="hb-head">
          <div className="hb-head-text">
            <h1 className="hb-h1">{agreement.title}</h1>
            {agreement.isSample && <span className="hb-tag">{t("sign.sampleTag")}</span>}
            <p className="hb-row hb-head-meta">
              {isCompleted ? (
                <StateTag state="good" icon="check">
                  {t("detail.statusCompleted", {
                    dateTime: dateTime(
                      agreement.completedAt ??
                        agreement.sentAt ??
                        agreement.createdAt
                    ),
                  })}
                </StateTag>
              ) : stopped ? (
                <AgreementClosedTag agreement={agreement} />
              ) : summary.needsCurrentMemberSignature ? (
                <StateTag state="wait" icon="pen">
                  {t("detail.statusNeedsMe", {
                    signed: summary.signedCount,
                    total: summary.totalSigners,
                  })}
                </StateTag>
              ) : (
                <StateTag state="wait" icon="hourglass">
                  {t("detail.statusWaiting", {
                    signed: summary.signedCount,
                    total: summary.totalSigners,
                  })}
                </StateTag>
              )}
              {summary.currentTurn && !summary.needsCurrentMemberSignature && (
                <span className="hb-meta">{t("order.waitingFor", { name: summary.currentTurn.name })}</span>
              )}
              <span className="hb-mono hb-token">{agreement.code}</span>
              {agreement.status === "expired" && agreement.expiresAt && (
                <time className="hb-meta" dateTime={agreement.expiresAt}>
                  {t("schedule.expiredOn", { date: formatDateTime(agreement.expiresAt, workspaceTimezone) })}
                </time>
              )}
              <span className="hb-meta">
                {t("detail.sentByMeta", {
                  date: formatDate(agreement.sentAt ?? agreement.createdAt, timezone),
                  name: sentBy?.name ?? agreement.senderName,
                })}
              </span>
              {sentBy?.id && sentBy.id !== agreement.senderId && <span className="hb-meta">
                {t("team.currentSender", { name: agreement.senderName })}
              </span>}
            </p>
            {folders && <SavedFolder folders={folders} folderId={agreement.folderId ?? null}
              onMove={isSender ? () => setMoveOpen(true) : undefined} />}
            {folders && moveOpen && <FolderPicker folders={folders}
              folderId={agreement.folderId ?? null}
              title={t("library.moveTo")} action={t("library.move")} onClose={() => setMoveOpen(false)}
              onSave={async (folderId) => {
                const result = await runClientAction(() => moveAgreementAction(agreement.orgId, agreement.id, folderId), t("auth.actionFailed"));
                if (!result.ok) throw new Error(result.error);
                setAgreement((previous) => previous ? { ...previous, folderId } : previous);
                router.refresh();
              }} />}
          </div>
          <div className="hb-row">
            {canTakeOver && <Button onClick={() => {
              setTakeOverError(null);
              setTakeOverFrom({ id: agreement.senderId, name: agreement.senderName });
            }}><Icon name="user" />{t("team.takeOver")}</Button>}
            {isSender && agreement.sentAt && folders && <ButtonLink href={`/templates/new?agreement=${agreement.id}`}>
              <Icon name="copy" />{t("templates.saveFromAgreement")}
            </ButtonLink>}
            {canCopy && <Button variant={stopped ? "primary" : "secondary"} disabled={copyBusy}
              onClick={() => void copyDraft()}>
              <Icon name="copy" />{t("closure.copyEdit")}
            </Button>}
            {hasDownloads && isSender && !agreement.isSample &&
              <SendCompletedCopy agreementId={agreement.id} workspace={agreement.orgId} />}
            <DeleteAgreementButton agreement={agreement} allowDelete={canDelete} renderMenu={renderMore} />
          </div>
        </div>

        {copyError && <Banner tone="bad">{copyError}</Banner>}
        {takeOverFrom && agreementsRepo.takeOverAgreement && <Dialog open mobileSheet busy={takeOverBusy}
          title={t("team.takeOver")} description={t("team.takeOverHelp")} onClose={() => setTakeOverFrom(null)}
          footer={<>
            <Button data-dialog-initial-focus disabled={takeOverBusy} onClick={() => setTakeOverFrom(null)}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={takeOverBusy} onClick={async () => {
              if (!agreementsRepo.takeOverAgreement) return;
              setTakeOverBusy(true);
              setTakeOverError(null);
              try {
                await agreementsRepo.takeOverAgreement(agreement.id, takeOverFrom.id);
                setTakeOverFrom(null);
              } catch (error) {
                setTakeOverError(error instanceof Error ? error.message : t("auth.actionFailed"));
              } finally {
                setTakeOverBusy(false);
              }
            }}>{t("team.takeOver")}</Button>
          </>}>
          <p>{t("team.previousSender", { name: takeOverFrom.name })}</p>
          {takeOverError && <p className="hb-error" role="alert">{takeOverError}</p>}
        </Dialog>}
        {voidOpen && agreementsRepo.voidAgreement && (
          <AgreementClosureDialog kind="void" onClose={() => setVoidOpen(false)} onConfirm={async (reason, copy) => {
            if (!agreementsRepo.voidAgreement) return;
            await agreementsRepo.voidAgreement(agreementId, reason);
            setVoidOpen(false);
            if (copy) await copyDraft();
          }} />
        )}

        {/* Post-send confirmation banner */}
        {showJustSentBanner ? (
          <Banner
            tone="good"
            title={
              agreement.signInOrder && summary.currentTurn
                ? invitationsPending ? t("b2.invitationsQueued")
                  : t("detail.justSentTitle", { names: summary.currentTurn.name })
                : onlySelf
                ? t("detail.justSentSelfOnlyTitle")
                : invitationsPending ? t("b2.invitationsQueued") : t("detail.justSentTitle", {
                    names: joinNames(otherSigners.map((s) => s.name)),
                  })
            }
            actions={
              canSign ? (
                <>
                  <ButtonLink
                    href={`/agreements/${encodeURIComponent(agreement.id)}/sign`}
                    variant="primary"
                  >
                    <Icon name="pen" />
                    <span>{t("detail.signNowButton")}</span>
                  </ButtonLink>
                  <Button
                    variant="secondary"
                    onClick={() => setBannerDismissed(true)}
                  >
                    {t("common.later")}
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => setBannerDismissed(true)}
                >
                  {t("common.dismiss")}
                </Button>
              )
            }
          >
            {onlySelf && !agreement.signInOrder
              ? t("detail.justSentSelfOnlyBody")
              : summary.needsCurrentMemberSignature
                ? t("detail.justSentSelfBody")
                : t("detail.sentByMeta", {
                    date: formatDate(agreement.sentAt ?? agreement.createdAt, timezone),
                    name: agreement.senderName,
                  })}
            {externalHandoff && <span className="hb-line">{t("detail.justSentCheckJunk")}</span>}
          </Banner>
        ) : null}

        {/* Completed agreement downloads and preview */}
        {isCompleted ? (
          <>
            <Card labelledBy={downloadHeadingId}>
              <h2 className="hb-h2" id={downloadHeadingId}>
                {t("detail.downloadHeading")}
              </h2>
              <div className="hb-row">
                {!store.isSampleData ? (
                  <CompletionDownloadLinks base={downloadBase} hasCertificate={agreement.hasCertificate === true} />
                ) : <Button
                  variant="primary"
                  disabled={downloading}
                  onClick={() => void handleDownloadSignedPdf()}
                >
                  <Icon name="download" />
                  <span>
                    {downloading
                      ? t("detail.downloadGenerating")
                      : t("detail.downloadSignedPdf")}
                  </span>
                </Button>}
              </div>
              {downloadError ? (
                <p className="hb-error">
                  <Icon name="alertCircle" size="sm" />
                  <span>{downloadError}</span>
                </p>
              ) : null}
              <p className="hb-help">{t(store.isSampleData ? "detail.downloadHelp"
                : agreement.hasCertificate ? "proof.certificateHelp" : "proof.legacy")}</p>
            </Card>

            <Card labelledBy={signedPdfHeadingId}>
              <CardHead>
                <h2 className="hb-h2" id={signedPdfHeadingId}>
                  {t("detail.signedPdfHeading")}
                </h2>
                <div className="hb-pager">
                  {agreement.document.pageCount > 1 ? (
                    <>
                      <Button
                        variant="secondary"
                        aria-label={t("pdf.prevPage")}
                        disabled={viewerPage <= 1}
                        onClick={() =>
                          setViewerPage((p) => Math.max(1, p - 1))
                        }
                      >
                        <Icon name="arrowLeft" />
                        <span className="hb-pager-text">
                          {t("pdf.prevPage")}
                        </span>
                      </Button>
                      <span className="hb-meta hb-token">
                        {t("pdf.pageOfTotal", {
                          page: viewerPage,
                          total: agreement.document.pageCount,
                        })}
                      </span>
                      <Button
                        variant="secondary"
                        aria-label={t("pdf.nextPage")}
                        disabled={viewerPage >= agreement.document.pageCount}
                        onClick={() =>
                          setViewerPage((p) =>
                            Math.min(agreement.document.pageCount, p + 1)
                          )
                        }
                      >
                        <span className="hb-pager-text">
                          {t("pdf.nextPage")}
                        </span>
                        <Icon name="arrowRight" />
                      </Button>
                    </>
                  ) : (
                    <span className="hb-meta hb-token">
                      {t("pdf.pageOfTotal", {
                        page: viewerPage,
                        total: agreement.document.pageCount,
                      })}
                    </span>
                  )}
                </div>
              </CardHead>

              <div className="hb-pdf-stage">
                <div
                  className="hb-pdf-page-box"
                  style={
                    {
                      "--hb-pdf-scale": String(renderScale),
                    } as React.CSSProperties
                  }
                >
                  <PdfPageCanvas
                    pdfDoc={pdf.doc}
                    docStatus={pdf.status}
                    docError={pdf.error}
                    pageNumber={viewerPage}
                    scale={1}
                    lazy={false}
                    onPageRendered={handlePageRendered}
                  />
                  <div className="hb-pdf-overlay" aria-hidden="true">
                    {!agreementsRepo.getSignedPdfBytes && completedPageFields.map((field) => {
                      const owner = signerMap.get(field.signerId);
                      const style = owner?.adoptedStyle ?? "script";
                      const sigClass =
                        style === "serif"
                          ? "hb-sig hb-sig-sm hb-sig-serif"
                          : style === "print"
                            ? "hb-sig hb-sig-sm hb-sig-print"
                            : "hb-sig hb-sig-sm";
                      const displayText = formatStampedFieldText(field);
                      const fit =
                        field.type !== "signature" &&
                        field.type !== "initials" &&
                        field.type !== "checkbox"
                          ? computeFieldTextFit(field, displayText)
                          : null;

                      return (
                        <ReadonlyPdfField key={field.id} rect={field.rect} pageSize={currentPageSize}
                          scale={renderScale} colorSlot={owner?.colorSlot ?? 1}>
                          {field.type === "signature" ||
                          field.type === "initials" ? (
                            field.committedStrokes
                              ? <SignatureStampPreview rect={field.rect} type={field.type}
                                  text={displayText} strokes={field.committedStrokes}
                                  mark={t("pdf.auditMark", { code: agreement.code })} />
                              : <span className={sigClass}>{displayText}</span>
                          ) : (
                            <span
                              style={
                                fit
                                  ? {
                                      fontSize: `${(fit.fontSizePt * renderScale).toFixed(2)}px`,
                                    }
                                  : undefined
                              }
                            >
                              {displayText}
                            </span>
                          )}
                        </ReadonlyPdfField>
                      );
                    })}
                  </div>
                </div>
              </div>
            </Card>
          </>
        ) : null}

        <div className="hb-cols-main">
          <div className="hb-stack">
            {agreement.closure?.reason && (
              <Card>
                <h2 className="hb-h2">{t("closure.reasonHeading", { name: agreement.closure.name })}</h2>
                <blockquote className="hb-email-note hb-reason">{agreement.closure.reason}</blockquote>
                <p className="hb-meta">{dateTime(agreement.closure.at)}</p>
              </Card>
            )}
            {/* Signers & copy recipients */}
            <Card labelledBy={signersHeadingId}>
              <h2 className="hb-h2" id={signersHeadingId}>
                {t("detail.signersHeading")}
              </h2>
              {scheduleMessage && <p className={scheduleMessage.error ? "hb-error" : "hb-meta"}
                role={scheduleMessage.error ? "alert" : "status"}>{scheduleMessage.text}</p>}

              <ol className="hb-plist">
                {(evidence?.signers ?? agreement.signers).map((signer: AgreementSigner | EvidenceSigner, index) => {
                  const identification = "identification" in signer ? signer.identification
                    : signer.isOrgMember ? "member" : "email_link";
                  const sentAt = "sentAt" in signer ? signer.sentAt : undefined;
                  const isMe = summary.currentMemberSigner?.id === signer.id;
                  const linkState = store.isSampleData ? undefined : signingLinkState(agreement, signer, clock);
                  const firstName = signer.name.trim().split(/\s+/, 1)[0];
                  const timing = canManage && agreementsRepo.remindSigner ? reminderTiming(agreement, signer, clock) : null;
                  const canCorrect = canManage && !agreement.isSample && agreementsRepo.correctSigner &&
                    correctionEligibility(agreement, signer, clock) === "eligible";
                  const reminderAfter = timing?.canRemind ? undefined : timing?.manualAt;
                  const reminderHelp = reminderAfter ? `remind-after-${signer.id}` : undefined;
                  return (
                    <li key={signer.id} className={agreement.signInOrder ? "hb-prow hb-prow-numbered" : "hb-prow"}>
                      {agreement.signInOrder && <span className="hb-step-n">{index + 1}</span>}
                      <Avatar
                        initials={signer.initials}
                        signerSlot={signer.colorSlot}
                      />
                      <span className="hb-who">
                        <span className="hb-strong">
                          {signer.name}
                          {isMe ? ` ${t("wizard.people.youTag")}` : ""}
                        </span>
                        <span className="hb-meta hb-line">{signer.email}</span>
                        <span className="hb-status">
                          {signer.status === "signed" && signer.signedAt ? (
                            <StateTag state="good" icon="check">
                              {t("detail.signerSigned", {
                                dateTime: shortDateTime(signer.signedAt),
                              })}
                            </StateTag>
                          ) : decline?.signerId === signer.id ? (
                            <StateTag state="bad" icon="close">
                              {t("closure.signerDeclinedAt", { dateTime: shortDateTime(decline.at) })}
                            </StateTag>
                          ) : stopped ? (
                            <span className="hb-tag">{t(agreement.status === "declined" ? "closure.noSignatureNeeded" : "closure.notSigned")}</span>
                          ) : signer.bouncedAt ? (
                            <StateTag state="bad" icon="alertCircle">{t("schedule.bounced")}</StateTag>
                          ) : canManage && timing && signer.invitationUnconfirmed ? (
                            <StateTag state="bad" icon="alertCircle">{t("schedule.invitationUnconfirmed")}</StateTag>
                          ) : summary.currentTurn?.id === signer.id ? (
                            <StateTag state="wait" icon="pen">{t(isMe ? "order.yourTurn" : "order.currentTurn")}</StateTag>
                          ) : agreement.signInOrder ? (
                            <StateTag state="wait" icon="hourglass">{t("order.after", { name: agreement.signers[index - 1]?.name ?? "" })}</StateTag>
                          ) : linkState === "opened" ? (
                            <StateTag state="wait" icon="eye">{t("detail.signingLinkOpened")}</StateTag>
                          ) : signer.status === "opened" && signer.openedAt ? (
                            <StateTag state="wait" icon="eye">
                              {t("detail.signerOpened", {
                                dateTime: shortDateTime(signer.openedAt),
                              })}
                            </StateTag>
                          ) : sentAt ? (
                            <StateTag state="wait" icon="send">
                              {t("detail.signerSent", { dateTime: shortDateTime(sentAt) })}
                            </StateTag>
                          ) : (
                            <StateTag state="wait" icon="hourglass">
                              {t("detail.signerWaiting")}
                            </StateTag>
                          )}
                          <span className="hb-meta">
                            {t(identification === "member" && signer.status !== "signed"
                              ? "detail.signerRouteMember" : identificationLabel[identification])}
                          </span>
                        </span>
                        {sentAt && linkState !== "opened" && (signer.status !== "waiting" || summary.currentTurn?.id === signer.id) && (
                          <span className="hb-meta hb-line">{t("detail.signerSent", { dateTime: shortDateTime(sentAt) })}</span>
                        )}
                        {linkState === "opened" && signer.openedAt && (
                          <span className="hb-meta hb-line">
                            {agreement.signInOrder ? t("detail.signingLinkOpened") : null}
                            {agreement.signInOrder ? " · " : null}
                            <time dateTime={signer.openedAt}>{workspaceShortTime(signer.openedAt, true)}</time>
                            {!agreement.signInOrder ? ` · ${t("detail.signerWaiting")}` : null}
                          </span>
                        )}
                        {linkState !== "opened" && evidence && (signer.status === "signed" || summary.currentTurn?.id === signer.id) && signer.openedAt && (
                          <span className="hb-meta hb-line">{t("detail.signerOpenedTime", { dateTime: shortDateTime(signer.openedAt) })}</span>
                        )}
                        {canManage && linkState === "unopened" && <span className="hb-meta hb-line">
                          {t("detail.signingLinkUnopened", { name: firstName })}
                        </span>}
                        {(timing || canCorrect) && (
                          <div className="hb-row hb-subhead">
                            {timing && <Button disabled={!timing.canRemind || reminding !== null} aria-describedby={reminderHelp}
                              onClick={() => void remind(signer)}><Icon name="bell" />{t("schedule.remind")}</Button>}
                            {canCorrect && <Button onClick={() => setCorrectId(signer.id)}>
                              <Icon name="pen" />{t(signer.bouncedAt ? "schedule.correctEmail" : "schedule.correct")}
                            </Button>}
                          </div>
                        )}
                        {reminderAfter && <span className="hb-meta" id={reminderHelp}>
                          {t(signer.lastManualReminderAt ? "schedule.remindAfter" : "schedule.firstReminderAfter",
                            { name: firstName, dateTime: workspaceShortTime(reminderAfter) })}
                        </span>}
                        {signer.status !== "signed" &&
                        ((isMe && canSign) ||
                          (store.isSampleData &&
                            Boolean(previewTokens[signer.id]))) ? (
                          <div className="hb-row hb-subhead">
                            {isMe ? (
                              <ButtonLink
                                href={`/agreements/${encodeURIComponent(agreement.id)}/sign`}
                                variant={
                                  showJustSentBanner ? "secondary" : "primary"
                                }
                              >
                                <Icon name="pen" />
                                <span>{t("detail.signNowButton")}</span>
                              </ButtonLink>
                            ) : (
                              <>
                                <span className="hb-tag hb-tag-dashed">
                                  {t("sign.sampleTag")}
                                </span>
                                <ButtonLink
                                  href={`/sign/${encodeURIComponent(previewTokens[signer.id])}`}
                                  variant="secondary"
                                >
                                  <Icon name="eye" />
                                  <span>
                                    {t("detail.previewAsSigner", {
                                      name: signer.name,
                                    })}
                                  </span>
                                </ButtonLink>
                              </>
                            )}
                          </div>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ol>

              {agreement.copyRecipients.length > 0 ? (
                <>
                  <p className="hb-label hb-subhead">
                    {t("detail.copiesHeading")}
                  </p>
                  <ul className="hb-plist">
                    {agreement.copyRecipients.map((copy) => (
                      <li key={copy.id} className="hb-prow">
                        <Avatar initials={copy.initials} />
                        <span className="hb-who">
                          <span className="hb-strong">
                            {copy.name ?? copy.email}
                          </span>
                          {copy.name ? (
                            <span className="hb-meta hb-line">
                              {copy.email}
                            </span>
                          ) : null}
                          <span className="hb-status">
                            <span className="hb-act">
                              <Icon name="mail" size="sm" />
                              <span>
                                {copy.sentAt
                                  ? t(agreement.hasCertificate ? "detail.proofCopySentAt" : "detail.copySentAt", {
                                      dateTime: dateTime(copy.sentAt),
                                    })
                                  : t(stopped ? "closure.copyDeliveryClosed" : isCompleted ? "detail.copyEmailPending" : "detail.copyPending")}
                              </span>
                            </span>
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </Card>
            {windowOpen && agreement.expiresAt && <AgreementScheduleCard agreement={agreement} timeZone={workspaceTimezone} now={clock}
              onSave={canManage && agreementsRepo.updateSchedule
                ? (input) => agreementsRepo.updateSchedule!(agreementId, input) : undefined} />}
            {correctionSigner && agreementsRepo.correctSigner && (
              <CorrectSignerDialog key={correctionSigner.id} signer={correctionSigner} onClose={() => setCorrectId(null)}
                onSave={async (input) => {
                  await agreementsRepo.correctSigner!(agreementId, correctionSigner.id, input);
                  setCorrectId(null);
                  setScheduleMessage({ text: t("schedule.correctionSaved"), error: false });
                }} />
            )}

            {evidence && <AgreementFingerprints files={evidence.files} />}

            <Card labelledBy={activityHeadingId}>
              <CardHead>
                <h2 className="hb-h2" id={activityHeadingId}>
                  {activityCount === 0 ? t("detail.activityHeading")
                    : activityCount === 1 ? t("detail.activityCountOne")
                    : t("detail.activityCount", { count: activityCount })}
                </h2>
                {activityCount > 0 && evidence && <span className="hb-meta">{evidenceTimezoneLabel([
                  evidence.createdAt, ...evidence.events.map((event) => event.at), ...(seal ? [seal.at] : []),
                ])}</span>}
              </CardHead>
              {activityCount === 0 ? <p className="hb-meta">{t("detail.activityEmpty")}</p> : <ol className="hb-timeline">
                {activity ? activity.map(({ event, fieldCount }) => (
                  <li key={event.id} className="hb-event">
                    <time className="hb-event-time" dateTime={event.at}>{shortDateTime(event.at)}</time>
                    <Icon name={EVENT_ICONS[event.kind]} size="sm" />
                    <div className="hb-stack-xs">
                      <span>{fieldCount > 1
                        ? t("evidence.fieldsFilled", { name: event.actor.name, count: fieldCount })
                        : evidenceEventText(event)}</span>
                      {event.reason && <span className="hb-meta hb-reason">{event.reason}</span>}
                      {fieldCount <= 1 && event.actor.identification !== "system" && (
                        <span className="hb-meta">{t(event.ip ? "evidence.actorContextWithIp" : "evidence.actorContext", {
                          identification: t(identificationLabel[event.actor.identification]),
                          device: event.device, ip: event.ip ?? "",
                        })}</span>
                      )}
                    </div>
                  </li>
                )) : agreement.events.map((event) => (
                  <li key={event.id} className="hb-event">
                    <time className="hb-event-time" dateTime={event.at}>{dateTime(event.at)}</time>
                    <Icon name={EVENT_ICONS[event.kind]} size="sm" />
                    <span>{event.detail}</span>
                  </li>
                ))}
              </ol>}
            </Card>
          </div>

          <div className="hb-stack">
            {seal && (
              <Card labelledBy={sealHeadingId}>
                <h2 className="hb-h2" id={sealHeadingId}>{t("seal.heading")}</h2>
                <p className="hb-inline">
                  <Icon name="checkCircle" size="sm" />
                  {t(seal.source === "tsa" ? "seal.timestamped" : "seal.clock", { dateTime: evidenceDateTime(seal.at) })}
                </p>
                <p className="hb-help">{t(seal.source === "tsa" ? "seal.proofPropertiesHelp" : "seal.propertiesHelp")}</p>
                <Link href="/how-signing-works" className="hb-link hb-tap-link">{t("proof.how")}</Link>
              </Card>
            )}
            <Card labelledBy={docHeadingId}>
              <h2 className="hb-h2" id={docHeadingId}>
                {t("detail.documentHeading")}
              </h2>
              <div className="hb-filecard hb-filecard-flat">
                <DocThumb />
                <span className="hb-who">
                  <span className="hb-strong">
                    {agreement.document.fileName}
                  </span>
                  <span className="hb-meta">
                    {agreement.document.pageCount === 1
                      ? t("wizard.people.fileMetaOne", {
                          size: agreement.document.fileSizeLabel,
                        })
                      : t("wizard.people.fileMeta", {
                          pages: agreement.document.pageCount,
                          size: agreement.document.fileSizeLabel,
                        })}
                  </span>
                </span>
              </div>
              <div className="hb-row">
                <Button
                  variant="secondary"
                  onClick={() => void openPreview()}
                  disabled={previewLoading}
                  aria-busy={previewLoading}
                >
                  <Icon name="eye" />
                  <span>{t("wizard.people.filePreview")}</span>
                </Button>
                {!isCompleted ? (
                  <Button
                    variant="secondary"
                    disabled={downloading}
                    onClick={() => void handleDownloadOriginalPdf()}
                  >
                    <Icon name="download" />
                    <span>{t("detail.downloadPdf")}</span>
                  </Button>
                ) : null}
              </div>
              {previewError ? <p className="hb-error" role="alert">{t("pdf.loadError")}</p> : null}
            </Card>
          </div>
        </div>
      </div>

      <Dialog
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        title={`${t("wizard.people.previewTitle")} — ${agreement.document.fileName}`}
        footer={
          agreement.document.pageCount > 1 ? (
            <div className="hb-pager">
              <Button
                variant="secondary"
                aria-label={t("pdf.prevPage")}
                disabled={viewerPage <= 1}
                onClick={() => setViewerPage((p) => Math.max(1, p - 1))}
              >
                <Icon name="arrowLeft" />
                <span className="hb-pager-text">{t("pdf.prevPage")}</span>
              </Button>
              <span className="hb-meta hb-token">
                {t("pdf.pageOfTotal", {
                  page: viewerPage,
                  total: agreement.document.pageCount,
                })}
              </span>
              <Button
                variant="secondary"
                aria-label={t("pdf.nextPage")}
                disabled={viewerPage >= agreement.document.pageCount}
                onClick={() =>
                  setViewerPage((p) =>
                    Math.min(agreement.document.pageCount, p + 1)
                  )
                }
              >
                <span className="hb-pager-text">{t("pdf.nextPage")}</span>
                <Icon name="arrowRight" />
              </Button>
            </div>
          ) : (
            <Button variant="secondary" onClick={() => setPreviewOpen(false)}>
              {t("common.close")}
            </Button>
          )
        }
      >
        {previewOpen ? (
          <div className="hb-pdf-stage">
            <div className="hb-pdf-page-box" style={{ "--hb-pdf-scale": String(renderScale) } as React.CSSProperties}>
              <PdfPageCanvas
                pdfDoc={pdf.doc}
                docStatus={pdf.status}
                docError={pdf.error}
                pageNumber={viewerPage}
                lazy={false}
                onPageRendered={isCompleted ? undefined : handlePageRendered}
              />
              {!isCompleted && pageSizes[viewerPage] ? (
                <div className="hb-pdf-overlay" aria-hidden="true">
                  {completedPageFields.map((field) => {
                    if (!field.filledAt || (field.type !== "signature" && field.type !== "initials")) return null;
                    const owner = signerMap.get(field.signerId);
                    return (
                      <ReadonlyPdfField key={field.id} rect={field.rect} pageSize={currentPageSize}
                        scale={renderScale} colorSlot={owner?.colorSlot ?? 1}>
                        <SignatureStampPreview rect={field.rect} type={field.type} strokes={field.committedStrokes}
                          style={owner?.adoptedStyle} text={formatStampedFieldText(field)}
                          mark={t("pdf.auditMark", { code: agreement.code })} />
                      </ReadonlyPdfField>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </Dialog>
    </AppShell>
  );
}
