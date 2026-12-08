"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { OrganizationSettingsButton } from "@/components/shell/OrganizationSettings";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Banner, Card, EmptyState, Tag } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import {
  useAgreementsRepository,
  useDataStore,
  useMemberRepository,
  useMemberCapabilities,
  type Agreement,
  type Member,
  type Organization,
} from "@/lib/data";
import type { AgreementUsageRow } from "@/lib/supabase/types";
import { AgreementStatusTag } from "./AgreementStatusTag";

export type WorkspaceSetup = {
  usage: AgreementUsageRow;
  hasLogo: boolean;
  hasColleague: boolean;
  hasLibraryDocument: boolean;
};

export interface FirstRunHomeProps {
  member: Member;
  organization: Organization;
  setup?: WorkspaceSetup;
  samples?: readonly Agreement[];
  onSampleCreated?: (agreementId: string) => void;
  onSwitchToPopulated?: () => void;
}

export function FirstRunHome({
  member,
  organization,
  setup,
  samples = [],
  onSampleCreated,
  onSwitchToPopulated,
}: FirstRunHomeProps) {
  const store = useDataStore();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();
  const canManage = useMemberCapabilities()["organization:manage"];

  const [sampleAgreementId, setSampleAgreementId] = useState<string | null>(
    null
  );
  const [creatingSample, setCreatingSample] = useState(false);
  const [sampleError, setSampleError] = useState<string>();

  const agreementsHeadingId = useId();
  const previewCardHeadingId = useId();
  const setupHeadingId = useId();

  async function handleSendSampleToSelf() {
    setCreatingSample(true);
    setSampleError(undefined);
    try {
      const result = await agreementsRepo.createSelfSampleAgreement();
      setSampleAgreementId(result.agreement.id);
      onSampleCreated?.(result.agreement.id);
    } catch (error) {
      setSampleError(error instanceof Error ? error.message : t("auth.actionFailed"));
    } finally {
      setCreatingSample(false);
    }
  }

  async function handleSwitchToBrightline() {
    if (memberRepo.switchSampleWorkspace) {
      await memberRepo.switchSampleWorkspace("brightline");
    }
    onSwitchToPopulated?.();
  }

  return (
    <div className="hb-stack">
      <div className="hb-head">
        <div className="hb-head-text">
          <h1 className="hb-h1">
            {t("homeFirst.heading", { firstName: member.firstName })}
          </h1>
          <p className="hb-sub">
            {t("homeFirst.subtitle", { orgName: organization.name })}
          </p>
          {setup && <div className="hb-row hb-meta">
            <span>{t("organization.freeSummary", {
              monthly: setup.usage.monthly_limit, daily: setup.usage.daily_limit, count: setup.usage.monthly_count,
            })}</span>
            {canManage && <OrganizationSettingsButton workspace={organization.id} page="usage" className="hb-link hb-button-link">
              {t("organization.usage")}
            </OrganizationSettingsButton>}
          </div>}
        </div>
      </div>

      <div className="hb-hero-actions">
        <ButtonLink href="/agreements/new" variant="primary">
          <Icon name="upload" />
          <span>{t("homeFirst.sendDocument")}</span>
        </ButtonLink>

        <div className="hb-hero-alt">
          <Button
            variant="secondary"
            disabled={creatingSample}
            onClick={() => void handleSendSampleToSelf()}
          >
            <Icon name="send" />
            <span>{t("homeFirst.sendSampleSelf")}</span>
          </Button>
          <p className="hb-help">{t("homeFirst.sendSampleSelfHelp")}</p>
        </div>
      </div>

      {sampleError && <Banner tone="bad">{sampleError}</Banner>}
      {sampleAgreementId ? (
        <Banner
          tone="good"
          title={t("homeFirst.sampleCreatedTitle", { email: member.email })}
          actions={
            <ButtonLink href={`/agreements/${encodeURIComponent(sampleAgreementId)}/sign`}>
              <Icon name="pen" />
              <span>{t("homeFirst.openSampleSigner")}</span>
            </ButtonLink>
          }
        >
          {t("homeFirst.sampleCreatedBody")}
        </Banner>
      ) : null}

      <div className={store.isSampleData || setup ? "hb-cols-2" : "hb-stack"}>
        {setup && <Card labelledBy={setupHeadingId}>
          <div className="hb-card-head">
            <h2 className="hb-h2" id={setupHeadingId}>{t("homeFirst.setup")}</h2>
            <span className="hb-meta">{t("homeFirst.setupCount", {
              count: [setup.hasLogo, setup.hasColleague, setup.hasLibraryDocument].filter(Boolean).length,
            })}</span>
          </div>
          <ul className="hb-checklist">
            {([
              { label: "homeFirst.companySetup", done: setup.hasLogo, page: setup.hasLogo ? "company" : "general" },
              { label: "homeFirst.inviteSetup", done: setup.hasColleague, page: "members" },
              { label: "homeFirst.librarySetup", done: setup.hasLibraryDocument, page: "library" },
            ] as const).map(({ label, done, page }) => <li key={label} data-complete={done}>
              <span className="hb-sr">{t(done ? "homeFirst.setupDone" : "homeFirst.setupPending")}</span>
              <span className="hb-checklist-mark" aria-hidden="true">{done && <Icon name="check" size="sm" />}</span>
              {page === "library" ? <Link className="hb-link" href="/library">{t(label)}</Link>
                : canManage ? <OrganizationSettingsButton workspace={organization.id}
                    page={page === "members" ? "members" : page === "company" ? "company" : "general"}
                    className="hb-link hb-button-link">{t(label)}</OrganizationSettingsButton> : <span>{t(label)}</span>}
            </li>)}
          </ul>
        </Card>}
        <section className="hb-stack" aria-labelledby={agreementsHeadingId}>
          <h2 className="hb-h2" id={agreementsHeadingId}>
            {t("homeFirst.agreementsHeading")}
          </h2>
          {samples.length > 0 ? <ul className="hb-checklist">
            {samples.map((sample) => <li key={sample.id}>
              <Link className="hb-link" href={sample.status === "draft"
                ? `/agreements/new/review?draft=${sample.id}` : `/agreements/${sample.id}`}>{sample.title}</Link>
              <Tag>{t("sign.sampleTag")}</Tag>
              <AgreementStatusTag agreement={sample} member={member} timezone={organization.timezone} />
            </li>)}
          </ul> : <EmptyState
            icon="file"
            title={t("homeFirst.emptyTitle")}
            body={t("homeFirst.emptyBody")}
          />}
        </section>

        {store.isSampleData ? (
          <Card labelledBy={previewCardHeadingId}>
            <h2 className="hb-h2" id={previewCardHeadingId}>
              {t("homeFirst.tryPopulated")}
            </h2>
            <p className="hb-meta">{t("homeFirst.tryPopulatedHelp")}</p>
            <Button
              variant="secondary"
              onClick={() => void handleSwitchToBrightline()}
            >
              <span>{t("homeFirst.tryPopulatedAction")}</span>
              <Icon name="arrowRight" />
            </Button>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
