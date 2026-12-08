import type { Metadata } from "next";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { DocumentsAndPeopleStep } from "@/components/wizard/DocumentsAndPeopleStep";
import { t } from "@/i18n";
import { requireMemberPage } from "@/lib/auth/require-member";
import { assertDraftPage } from "@/lib/data/real/draft-page";
import { listFolders } from "@/lib/data/real/library";
import { libraryHref } from "@/lib/domain/library";
import { notFound } from "next/navigation";

export const metadata: Metadata = {
  title: `${t("wizard.heading")} — ${t("app.name")}`,
  robots: { index: false, follow: false },
};

export default async function NewAgreementPage({ searchParams }: {
  searchParams: Promise<{ draft?: string | string[]; folder?: string | string[]; mode?: string }>;
}) {
  const { draft, folder, mode } = await searchParams;
  const search = new URLSearchParams();
  if (typeof draft === "string") search.set("draft", draft);
  if (typeof folder === "string") search.set("folder", folder);
  if (mode === "self") search.set("mode", mode);
  const returnPath = search.size ? `/agreements/new?${search}` : "/agreements/new";
  const ctx = await requireMemberPage(returnPath, "agreements:write");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  const [openedDraft, folders] = await Promise.all([assertDraftPage(draft, ctx, "agreements:write"), listFolders(ctx.auth)]);
  const folderId = !draft && typeof folder === "string" ? folder.toLowerCase() || null : undefined;
  if (folderId && !folders.some(({ id }) => id === folderId)) notFound();
  const returnHref = openedDraft?.library_document_id ? libraryHref(openedDraft.folder_id ?? null)
    : openedDraft ? "/agreements?view=drafts"
    : folderId !== undefined ? libraryHref(folderId) : "/agreements";

  return (
    <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities}>
      <DocumentsAndPeopleStep key={`${ctx.auth.workspaceId}:${draft ?? folderId ?? ""}`}
        folders={folders} startingFolder={folderId} returnHref={returnHref} />
    </MemberDataBridge>
  );
}
