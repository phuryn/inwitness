import { notFound } from "next/navigation";
import { MemberDataBridge } from "@/components/auth/MemberDataBridge";
import { PendingOrganizationNotice } from "@/components/auth/PendingOrganizationNotice";
import { LibraryWorkspace } from "@/components/library/LibraryWorkspace";
import { AuthzError } from "@/lib/auth/errors";
import { requireMemberPage } from "@/lib/auth/require-member";
import { listMemberAgreements } from "@/lib/data/real/agreements";
import { listFolders, listLibraryDocuments } from "@/lib/data/real/library";
import { listTemplates } from "@/lib/data/real/templates";
import { libraryHref } from "@/lib/domain/library";

export async function LibraryPage({ folderId }: { folderId: string | null }) {
  const ctx = await requireMemberPage(libraryHref(folderId), "documents:read");
  if (ctx.state === "pending-organization") return <PendingOrganizationNotice limitReached={ctx.limitReached} />;
  const documents = await listLibraryDocuments(ctx.auth, folderId).catch((error: unknown) => {
    if (error instanceof AuthzError && error.status === 404) notFound();
    throw error;
  });
  const [folders, visibleAgreements, templates] = await Promise.all([
    listFolders(ctx.auth), listMemberAgreements(ctx.auth, ctx, "library"), listTemplates(ctx.auth, folderId),
  ]);
  const sourceIds = new Set(documents.map(({ id }) => id));
  const sentCopies = visibleAgreements.flatMap((agreement) =>
    agreement.sentAt && agreement.libraryDocumentId && sourceIds.has(agreement.libraryDocumentId)
      ? [{ id: agreement.id, code: agreement.code, title: agreement.title, sourceId: agreement.libraryDocumentId }]
      : []);
  const agreements = visibleAgreements.filter((agreement) => agreement.folderId === folderId);
  return <MemberDataBridge member={ctx.member} organization={ctx.organization} capabilities={ctx.capabilities} serverContent>
    <LibraryWorkspace key={folderId ?? "library-root"} member={ctx.member} organization={ctx.organization}
      folders={folders} folderId={folderId} documents={documents} agreements={agreements} sentCopies={sentCopies} templates={templates} />
  </MemberDataBridge>;
}
