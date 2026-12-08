"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import {
  Avatar,
  Banner,
  Card,
  CardHead,
  EmptyState,
} from "@/components/ui/Primitives";
import { joinNames, t } from "@/i18n";
import {
  useAgreementsRepository,
  useMemberRepository,
  type Agreement,
  type Member,
  type SignatureStyle,
} from "@/lib/data";
import {
  checkRequiredSignatureFields,
  isOnlySelfSigning,
  normalizeEmail,
} from "@/lib/domain/rules";
import { MySignatureDialog } from "./MySignatureDialog";
import { WizardHeader } from "./WizardHeader";
import { initialScheduleFields, parseScheduleFields, SigningScheduleFields } from "@/components/agreements/SigningScheduleFields";
import { SenderValuesCard } from "@/components/templates/SenderValuesCard";

export function ReviewAndSendStep() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();

  const draftId = searchParams.get("draft");

  const [member, setMember] = useState<Member | null>(null);
  const [draft, setDraft] = useState<Agreement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sigDialogOpen, setSigDialogOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [scheduleFields, setScheduleFields] = useState(initialScheduleFields);

  const whoHeadingId = useId();
  const docHeadingId = useId();
  const mailHeadingId = useId();
  const scheduleHeadingId = useId();

  useEffect(() => {
    let active = true;
    async function load() {
      const [{ member: currentMember }, found] = await Promise.all([
        memberRepo.getCurrentMember(),
        draftId ? agreementsRepo.getAgreement(draftId) : Promise.resolve(null),
      ]);
      if (!active) return;
      setMember(currentMember);
      setDraft(found);
      setLoaded(true);
    }
    void load().catch(() => {
      if (active) {
        setSendError(t("auth.actionFailed"));
        setLoaded(true);
      }
    });
    return () => {
      active = false;
    };
  }, [draftId, memberRepo, agreementsRepo]);

  function handleWorkspaceSwitched() {
    setDraft(null);
    router.replace("/agreements/new");
  }

  if (!loaded) {
    return (
      <AppShell hideRail onWorkspaceSwitched={handleWorkspaceSwitched}>
        <WizardHeader currentStep={3} />
        <MemberLoading />
      </AppShell>
    );
  }

  if (!draft || !member || draft.status !== "draft") {
    return (
      <AppShell hideRail onWorkspaceSwitched={handleWorkspaceSwitched}>
        <WizardHeader currentStep={3} />
        {sendError ? <Banner tone="bad">{sendError}</Banner> : null}
        <EmptyState
          icon="file"
          title={t("wizard.missingDraftTitle")}
          body={t("wizard.missingDraftBody")}
          action={
            <ButtonLink href="/agreements/new" variant="primary">
              {t("wizard.startNew")}
            </ButtonLink>
          }
        />
      </AppShell>
    );
  }

  const activeDraft = draft;
  const activeMember = member;

  const onlySelf = isOnlySelfSigning(activeDraft.signers, activeMember.email);
  const memberIsSigner = activeDraft.signers.some(
    (s) => normalizeEmail(s.email) === normalizeEmail(activeMember.email)
  );
  const otherSigners = activeDraft.signers.filter(
    (s) => normalizeEmail(s.email) !== normalizeEmail(activeMember.email)
  );
  const copyNames = activeDraft.copyRecipients.map((c) => c.name ?? c.email);
  const signatureCheck = checkRequiredSignatureFields(activeDraft);
  const schedule = parseScheduleFields(scheduleFields);

  const everyoneForCopy = joinNames([
    ...copyNames,
    ...otherSigners.map((s) => s.name),
    "you",
  ]);

  let summarySentence: string;
  if (activeDraft.signInOrder) {
    summarySentence = t("order.review", { name: activeDraft.signers[0]?.name ?? "" });
  } else if (onlySelf) {
    summarySentence =
      copyNames.length > 0
        ? copyNames.length === 1
          ? t("review.summarySelfOnlyWithCopyOne", {
              copies: joinNames(copyNames),
            })
          : t("review.summarySelfOnlyWithCopyMany", {
              copies: joinNames(copyNames),
            })
        : t("review.summarySelfOnlyNoCopy");
  } else if (memberIsSigner) {
    summarySentence = t("review.summarySelfAndOthers", {
      others: joinNames(otherSigners.map((s) => s.name)),
      everyone: everyoneForCopy,
    });
  } else if (otherSigners.length === 1) {
    summarySentence = t("review.summaryOthersOnlyOne", {
      other: otherSigners[0].name,
      everyone: everyoneForCopy,
    });
  } else {
    summarySentence = t("review.summaryOthersOnlyMany", {
      others: joinNames(otherSigners.map((s) => s.name)),
      everyone: everyoneForCopy,
    });
  }

  async function finalizeSend() {
    if (!schedule) return;
    setSending(true);
    setSendError(null);
    try {
      const sent = await agreementsRepo.sendAgreement(activeDraft.id, activeDraft.revision, schedule);
      if (onlySelf) {
        router.push(`/agreements/${encodeURIComponent(sent.id)}/sign`);
      } else {
        router.push(`/agreements/${encodeURIComponent(sent.id)}?justSent=1`);
      }
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : t("detail.notFoundBody")
      );
    } finally {
      setSending(false);
    }
  }

  async function handlePrimaryAction() {
    if (!signatureCheck.canProceed) return;
    if (memberIsSigner && activeMember.savedSignatureStyle === null) {
      setSigDialogOpen(true);
      return;
    }
    await finalizeSend();
  }

  async function handleSignatureStyleConfirmed(style: SignatureStyle) {
    setSending(true);
    try {
      const updatedMember = await memberRepo.saveSignatureStyle(style);
      setMember(updatedMember);
      setSigDialogOpen(false);
      await finalizeSend();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : t("auth.actionFailed"));
    } finally {
      setSending(false);
    }
  }

  const primaryLabel = onlySelf
    ? t("review.signNowAction")
    : otherSigners.length === 1
      ? t("review.sendActionPerson", { name: otherSigners[0].name })
      : t("review.sendActionMany", { count: otherSigners.length });

  const firstMissing = signatureCheck.missingSigners[0] ?? null;
  const firstMissingIsSelf = Boolean(
    firstMissing &&
      normalizeEmail(firstMissing.email) === normalizeEmail(activeMember.email)
  );

  return (
    <AppShell hideRail onWorkspaceSwitched={handleWorkspaceSwitched}>
      <WizardHeader currentStep={3} />

      {sendError ? <Banner tone="bad">{sendError}</Banner> : null}

      {!signatureCheck.canProceed && firstMissing ? (
        <Banner
          tone="warn"
          title={
            firstMissingIsSelf
              ? t("editor.missingSigSelfTitle")
              : t("editor.missingSigTitle", {
                  name: firstMissing.name,
                })
          }
          actions={
            <ButtonLink
              href={`/agreements/new/fields?draft=${encodeURIComponent(activeDraft.id)}`}
              variant="secondary"
            >
              {t("wizard.back")}
            </ButtonLink>
          }
        >
          {firstMissingIsSelf
            ? t("editor.missingSigSelfBody")
            : t("editor.missingSigBody")}
        </Banner>
      ) : null}

      <div className="hb-cols-2 hb-gap-top">
        <div className="hb-stack">
          <Card labelledBy={whoHeadingId}>
            <CardHead>
              <h2 className="hb-h2" id={whoHeadingId}>
                {t("review.whoHeading")}
              </h2>
              <ButtonLink
                href={`/agreements/new?draft=${encodeURIComponent(activeDraft.id)}`}
                variant="secondary"
              >
                <Icon name="pen" />
                <span>{t("wizard.edit")}</span>
              </ButtonLink>
            </CardHead>

            <p>{summarySentence}</p>

            {onlySelf && !activeDraft.signInOrder ? (
              <Banner>{t("review.noInviteBanner")}</Banner>
            ) : null}

            <div className="hb-stack-sm">
              <p className="hb-label">{t(activeDraft.signInOrder ? "order.inSequence" : "review.signersSubheading")}</p>
              <ol className={activeDraft.signInOrder ? "hb-order hb-order-numbered" : "hb-order"}>
                {activeDraft.signers.map((signer, index) => {
                  const isMe =
                    normalizeEmail(signer.email) ===
                    normalizeEmail(activeMember.email);
                  return (
                    <li key={signer.id}>
                      {activeDraft.signInOrder && <span className="hb-step-n">{index + 1}</span>}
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
                        <span className="hb-meta hb-line">
                          {activeDraft.signInOrder
                            ? index === 0 ? t("order.first") : t("order.after", { name: activeDraft.signers[index - 1].name })
                            : isMe
                            ? onlySelf
                              ? t("review.selfSignsOnlySubline")
                              : t("review.selfSignsNowSubline")
                            : t("review.externalSignsSubline")}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>

            {activeDraft.copyRecipients.length > 0 ? (
              <div className="hb-stack-sm">
                <p className="hb-label">{t("review.copiesSubheading")}</p>
                <ul className="hb-order">
                  {activeDraft.copyRecipients.map((copy) => (
                    <li key={copy.id}>
                      <Avatar initials={copy.initials} />
                      <span className="hb-who">
                        {copy.name && <span className="hb-strong">{copy.name}</span>}
                        <span className="hb-meta hb-line">{copy.email}</span>
                        <span className="hb-meta hb-line">
                          {t("review.copySubline")}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>

          <Card labelledBy={docHeadingId}>
            <h2 className="hb-h2" id={docHeadingId}>
              {t("review.docHeading")}
            </h2>
            <dl className="hb-kv">
              <dt>{t("review.docTitleLabel")}</dt>
              <dd>{activeDraft.title}</dd>
              <dt>{t("review.docFileLabel")}</dt>
              <dd>
                {t("review.docFileValue", {
                  fileName: activeDraft.document.fileName,
                  pagesLabel:
                    activeDraft.document.pageCount === 1
                      ? t("common.pageOne")
                      : t("common.pageMany", {
                          count: activeDraft.document.pageCount,
                        }),
                  fieldsLabel:
                    activeDraft.fields.length === 1
                      ? t("common.fieldOne")
                      : t("common.fieldMany", {
                          count: activeDraft.fields.length,
                        }),
                })}
              </dd>
            </dl>
          </Card>
          {activeDraft.senderValues?.length ? <SenderValuesCard draft={activeDraft} disabled={sending} onSaved={setDraft} /> : null}
        </div>

        <div className="hb-stack">
          <Card labelledBy={mailHeadingId}>
            <CardHead>
              <h2 className="hb-h2" id={mailHeadingId}>
                {t("review.msgHeading")}
              </h2>
              <ButtonLink
                href={`/agreements/new?draft=${encodeURIComponent(activeDraft.id)}`}
                variant="secondary"
              >
                <Icon name="pen" />
                <span>{t("wizard.edit")}</span>
              </ButtonLink>
            </CardHead>
            <dl className="hb-kv">
              <dt>{t("review.msgSubjectLabel")}</dt>
              <dd>
                {activeDraft.subject}
                {activeDraft.signInOrder && activeDraft.signers.length > 1 && (
                  <p className="hb-help">{t("order.reviewLaterSubject")}</p>
                )}
              </dd>
              <dt>{t("review.msgBodyLabel")}</dt>
              <dd>{activeDraft.message || t("review.msgEmpty")}</dd>
              <dt>{t("review.msgRepliesLabel")}</dt>
              <dd>{activeDraft.senderEmail}</dd>
            </dl>
          </Card>
          <Card labelledBy={scheduleHeadingId}>
            <h2 className="hb-h2" id={scheduleHeadingId}>{t("schedule.heading")}</h2>
            <SigningScheduleFields values={scheduleFields} onChange={setScheduleFields} disabled={sending} />
          </Card>
        </div>
      </div>

      <div className="hb-foot">
        <ButtonLink
          href={`/agreements/new/fields?draft=${encodeURIComponent(activeDraft.id)}`}
          variant="secondary"
        >
          <Icon name="arrowLeft" />
          <span>{t("wizard.back")}</span>
        </ButtonLink>

        <div className="hb-foot-end">
          {memberIsSigner && !onlySelf && !activeDraft.signInOrder ? (
            <span className="hb-meta hb-inline">
              <Icon name="pen" size="sm" />
              <span>{t("review.youSignAfterHint")}</span>
            </span>
          ) : null}
          <Button
            variant="primary"
            disabled={!signatureCheck.canProceed || !schedule || sending}
            onClick={() => void handlePrimaryAction()}
          >
            <Icon name={onlySelf ? "pen" : "send"} />
            <span>{primaryLabel}</span>
          </Button>
        </div>
      </div>

      <MySignatureDialog
        open={sigDialogOpen}
        onClose={() => setSigDialogOpen(false)}
        memberName={activeMember.name}
        memberInitials={activeMember.initials}
        onlySelf={onlySelf}
        busy={sending}
        onConfirm={(style) => void handleSignatureStyleConfirmed(style)}
      />
    </AppShell>
  );
}
