"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Banner } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import {
  useAgreementsRepository,
  useDataStoreVersion,
  useMemberCapabilities,
  useMemberRepository,
  type Agreement,
  type AgreementView,
  type AgreementViewCounts,
  type Member,
  type Organization,
  type SampleWorkspaceId,
} from "@/lib/data";
import { filterAgreements } from "@/lib/data/real/agreements-client";
import { AgreementsList } from "./AgreementsList";
import { FirstRunHome, type WorkspaceSetup } from "./FirstRunHome";
import type { Folder } from "@/lib/domain/library";

const VALID_VIEWS: readonly AgreementView[] = [
  "needs-signature",
  "waiting",
  "completed",
  "drafts",
  "all",
  "everyone",
];

function parseView(raw: string | null): AgreementView {
  if (raw && (VALID_VIEWS as readonly string[]).includes(raw)) {
    return raw as AgreementView;
  }
  return "all";
}

function parseWorkspace(raw: string | null): SampleWorkspaceId | null {
  if (raw === "first-run" || raw === "brightline") return raw;
  return null;
}

export function AgreementsWorkspace({ folders, setup }: { folders?: readonly Folder[]; setup?: WorkspaceSetup | null } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();
  const version = useDataStoreVersion();
  const capabilities = useMemberCapabilities();

  const workspaceParam = parseWorkspace(searchParams.get("workspace"));
  const rawViewParam = searchParams.get("view");
  const view = rawViewParam === "everyone" && !capabilities["agreements:read_all"] ? "all" : parseView(rawViewParam);

  const [query, setQuery] = useState("");
  const [sampleAgreementId, setSampleAgreementId] = useState<string | null>(
    null
  );
  const [member, setMember] = useState<Member | null>(null);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [loadedView, setLoadedView] = useState<AgreementView | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [counts, setCounts] = useState<AgreementViewCounts>({
    "needs-signature": 0,
    waiting: 0,
    completed: 0,
    drafts: 0,
    all: 0,
  });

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

  useEffect(() => {
    let active = true;
    async function load() {
      const [current, list, nextCounts] = await Promise.all([
        memberRepo.getCurrentMember(),
        agreementsRepo.listAgreements({ view }),
        agreementsRepo.getViewCounts(),
      ]);
      if (!active) return;
      setMember(current.member);
      setOrganization(current.organization);
      setAgreements(list);
      setLoadedView(view);
      setCounts(nextCounts);
      setLoadError(false);
    }
    void load().catch(() => {
      if (active) setLoadError(true);
    });
    return () => {
      active = false;
    };
  }, [memberRepo, agreementsRepo, view, version]);

  const filteredAgreements = useMemo(() => member ? filterAgreements(agreements, member, { query }) : agreements,
    [agreements, member, query]);

  function handleSelectView(nextView: AgreementView) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextView === "all") {
      params.delete("view");
    } else {
      params.set("view", nextView);
    }
    const qs = params.toString();
    router.push(qs ? `/agreements?${qs}` : "/agreements", { scroll: false });
  }

  function handleWorkspaceSwitched(id: SampleWorkspaceId) {
    const params = new URLSearchParams(searchParams.toString());
    if (id === "first-run") {
      params.set("workspace", "first-run");
    } else {
      params.delete("workspace");
    }
    const qs = params.toString();
    router.replace(qs ? `/agreements?${qs}` : "/agreements", { scroll: false });
  }

  const hasAnyAgreements = counts.all > 0;
  const showFirstRunWelcome = !rawViewParam && (setup === undefined ? !hasAnyAgreements : Boolean(setup));

  const sampleSentBanner =
    sampleAgreementId && member ? (
      <Banner
        tone="good"
        title={t("homeFirst.sampleCreatedTitle", { email: member.email })}
        actions={
          <>
            <ButtonLink
              href={`/agreements/${encodeURIComponent(sampleAgreementId)}/sign`}
              variant="primary"
            >
              <Icon name="pen" />
              <span>{t("homeFirst.openSampleSigner")}</span>
            </ButtonLink>
            <Button
              variant="secondary"
              onClick={() => setSampleAgreementId(null)}
            >
              {t("common.dismiss")}
            </Button>
          </>
        }
      >
        {t("homeFirst.sampleCreatedBody")}
      </Banner>
    ) : null;

  return (
    <AppShell
      activeView={view}
      folders={folders}
      onSelectView={handleSelectView}
      onWorkspaceSwitched={(id) => {
        setSampleAgreementId(null);
        handleWorkspaceSwitched(id);
      }}
      allowRenameOrg={showFirstRunWelcome}
      allowOrganizationSettings
    >
      {loadError ? <Banner tone="bad">{t("auth.actionFailed")}</Banner> : null}
      {member && organization && loadedView === view ? (
        showFirstRunWelcome ? (
          <FirstRunHome
            member={member}
            organization={organization}
            setup={setup ?? undefined}
            samples={agreements.filter((agreement) => agreement.isSample)}
            onSampleCreated={(agreementId) => setSampleAgreementId(agreementId)}
            onSwitchToPopulated={() => handleWorkspaceSwitched("brightline")}
          />
        ) : (
          <AgreementsList
            folders={folders}
            member={member}
            organization={organization}
            view={view}
            onSelectView={handleSelectView}
            query={query}
            onQueryChange={setQuery}
            agreements={filteredAgreements}
            counts={counts}
            topBanner={sampleSentBanner}
          />
        )
      ) : loadError ? null : <MemberLoading />}
    </AppShell>
  );
}
