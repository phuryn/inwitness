"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, useRef, useState, type ChangeEvent } from "react";
import { editFolderAction, editLibraryDocumentAction, startLibraryDraftAction } from "@/app/actions/agreements";
import { AgreementStatusTag } from "@/components/agreements/AgreementStatusTag";
import { AppShell } from "@/components/shell/AppShell";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { Banner, DocThumb, EmptyState, Tag } from "@/components/ui/Primitives";
import { formatDate, t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";
import type { Agreement, Member, Organization } from "@/lib/data";
import { uploadLibraryFile } from "@/lib/data/real/upload-client";
import { libraryHref, type Folder } from "@/lib/domain/library";
import { readLibraryKind, selectListFilters } from "@/lib/domain/list-filters";
import type { LibraryDocumentRow } from "@/lib/supabase/types";
import type { TemplateCard } from "@/lib/data/real/templates";
import { FolderBreadcrumbs, FolderOptions } from "./FolderPicker";

type LibraryFolder = Folder & { updatedAt: string };
type LibraryDocument = Pick<LibraryDocumentRow, "id" | "name" | "extension" | "page_count" | "updated_at">;
type SentCopy = Pick<Agreement, "id" | "title" | "code"> & { sourceId: string };
type Target = { kind: "folder"; id: string; name: string; parent: string | null } | { kind: "document"; id: string; name: string };
type Edit = { operation: "create"; target?: never } | {
  operation: "menu" | "rename" | "move" | "delete"; target: Target;
};

const filters = [
  { value: "all", label: "shell.nav.all" },
  { value: "documents", label: "library.documents" },
  { value: "agreements", label: "library.agreements" },
  { value: "templates", label: "templates.title" },
] as const;

export function LibraryWorkspace({ member, organization, folders, folderId, documents, agreements, sentCopies, templates }: {
  member: Member;
  organization: Organization;
  folders: LibraryFolder[];
  folderId: string | null;
  documents: LibraryDocument[];
  agreements: Agreement[];
  sentCopies: SentCopy[];
  templates: TemplateCard[];
}) {
  const router = useRouter();
  const formId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const replacementInput = useRef<HTMLInputElement>(null);
  const filter = readLibraryKind(useSearchParams());
  const [edit, setEdit] = useState<Edit>();
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [history, setHistory] = useState<LibraryDocument>();
  const workspace = member.orgId;
  const folder = folders.find(({ id }) => id === folderId);
  const children = filter === "all" ? folders.filter(({ parentId }) => parentId === folderId)
    .sort((a, b) => a.name.localeCompare(b.name)) : [];
  const files = filter === "all" || filter === "documents" ? documents : [];
  const reusable = filter === "all" || filter === "templates" ? templates : [];
  const filed = filter === "all" || filter === "agreements" ? [...agreements]
    .sort((a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt)) : [];
  const historyByDocument = new Map<string, SentCopy[]>();
  for (const agreement of sentCopies) {
    const sent = historyByDocument.get(agreement.sourceId) ?? [];
    sent.push(agreement);
    historyByDocument.set(agreement.sourceId, sent);
  }

  function show(next: Edit, startAt = "") {
    setName(next.target?.name ?? "");
    setDestination(startAt);
    setFailure(undefined);
    setEdit(next);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailure(undefined);
    try { await action(); } catch (issue) {
      setFailure(issue instanceof Error ? issue.message : t("auth.actionFailed"));
    } finally { setBusy(false); }
  }

  function upload(event: ChangeEvent<HTMLInputElement>, documentId: string | null) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void run(async () => {
      const path = window.location.pathname;
      await uploadLibraryFile(workspace, file,
        documentId ? { operation: "replace", documentId } : { operation: "upload", folderId });
      setEdit(undefined);
      // The user can change filters while the file is uploading.
      if (!documentId && window.location.pathname === path) {
        const current = readLibraryKind(new URLSearchParams(window.location.search));
        if (current === "agreements" || current === "templates") selectListFilters({ kind: null });
      }
      router.refresh();
    });
  }

  async function saveEdit() {
    if (!edit || edit.operation === "menu") return;
    const operation = edit.operation;
    await run(async () => {
      if (edit.operation === "create" || edit.target.kind === "folder") {
        const result = await runClientAction(() => editFolderAction(workspace, operation,
          edit.target?.id ?? null,
          edit.operation === "create" ? folderId : destination || null, name), t("auth.actionFailed"));
        if (!result.ok) throw new Error(result.error);
        if (edit.operation === "delete" && edit.target.id === folderId) router.push(libraryHref(folder?.parentId ?? null));
      } else {
        const change = edit.operation === "rename" ? { operation: "rename", name } as const
          : edit.operation === "move" ? { operation: "move", folderId: destination || null } as const
          : { operation: "delete" } as const;
        const result = await runClientAction(() => editLibraryDocumentAction(workspace, edit.target.id, change), t("auth.actionFailed"));
        if (!result.ok) throw new Error(result.error);
      }
      setEdit(undefined);
      router.refresh();
    });
  }

  async function start(documentId: string) {
    await run(async () => {
      const result = await runClientAction(() => startLibraryDraftAction(workspace, documentId), t("auth.actionFailed"));
      if (!result.ok) throw new Error(result.error);
      setEdit(undefined);
      router.push(`/agreements/new?draft=${encodeURIComponent(result.data)}`);
    });
  }

  function more(target: Target, className?: string) {
    return <Button variant="icon" className={className} aria-label={t("library.controls", { name: target.name })} disabled={busy}
      onClick={() => show({ operation: "menu", target })}><Icon name="more" /></Button>;
  }
  const newFolderButton = <Button disabled={busy} onClick={() => show({ operation: "create" })}>
    <Icon name="folder" />{t("library.newFolder")}
  </Button>;
  const uploadButton = <Button variant="primary" disabled={busy} onClick={() => fileInput.current?.click()}>
    <Icon name="upload" />{t("library.upload")}
  </Button>;
  const heading = folder?.name ?? t("library.title");
  const dialogTitle = edit?.operation === "create" ? t("library.newFolderIn", { folder: heading })
    : edit?.operation === "rename" ? t("library.rename")
    : edit?.operation === "move" ? t("library.moveTitle")
    : edit?.operation === "delete" ? t(edit.target.kind === "document" ? "library.deleteDocument" : "library.deleteFolder")
    : edit?.target?.name ?? "";

  return <AppShell folders={folders} activeFolder={folderId}>
    <div className="hb-stack">
      {folder && <FolderBreadcrumbs folders={folders} folderId={folderId} />}
      <div className="hb-head">
        <div className="hb-head-text">
          <h1 className="hb-h1">{heading}</h1>
          {filter === "templates" ? (
            <p className="hb-sub">
              {t("library.templatesHere")} <Link className="hb-link" href="/templates">{t("library.viewAllTemplates")}</Link>
            </p>
          ) : <p className="hb-sub">{t("library.description")}</p>}
        </div>
        <div className="hb-row">
          {newFolderButton}{uploadButton}
          {folder && more({ kind: "folder", id: folder.id, name: folder.name, parent: folder.parentId })}
        </div>
      </div>
      <input ref={fileInput} className="hb-sr" type="file" accept=".pdf,.doc,.docx" tabIndex={-1}
        aria-label={t("library.file")} onChange={(event) => upload(event, null)} />
      {failure && !edit && <Banner tone="bad">{failure}</Banner>}
      {busy && !edit && <p className="hb-meta" role="status">{t("library.saving")}</p>}
      <div className="hb-toolbar">
        <div className="hb-seg hb-seg-compact" role="group" aria-label={t("library.filters")}>
          {filters.map(({ value, label }) => <button key={value} type="button" className="hb-seg-item"
            aria-pressed={filter === value} onClick={() => selectListFilters({ kind: value === "all" ? null : value })}>{t(label)}</button>)}
        </div>
        {filter === "templates" && <ButtonLink href={`/templates/new?folder=${encodeURIComponent(folderId ?? "")}`}>
          <Icon name="plus" />{t("templates.new")}
        </ButtonLink>}
        {(filter === "all" || filter === "agreements") && <ButtonLink href={`/agreements/new?folder=${encodeURIComponent(folderId ?? "")}`}>
          <Icon name="plus" />{t("library.newAgreement")}
        </ButtonLink>}
      </div>
      {children.length + files.length + filed.length + reusable.length === 0 ? <EmptyState icon="folder"
        title={t(filter === "all" ? "library.empty" : "library.emptyFilter")}
        body={filter === "all" ? t("library.emptyHelp") : undefined}
        action={filter === "all" ? <div className="hb-row">{newFolderButton}{uploadButton}</div> : undefined} /> :
        <div className="hb-panel hb-table-wrap">
          <table className="hb-table hb-table-adaptive">
            <thead><tr>
              <th scope="col">{t("library.name")}</th>
              <th scope="col">{t("agreements.table.status")}</th>
              <th scope="col">{t("library.updated")}</th>
              <th scope="col"><span className="hb-sr">{t("agreements.table.actions")}</span></th>
            </tr></thead>
            <tbody>
              {children.map((item) => <tr key={item.id} className="hb-row-compact hb-row-target">
                <td><div className="hb-doc"><span className="hb-folder-mark"><Icon name="folder" /></span>
                  <div className="hb-doc-text"><Link href={libraryHref(item.id)} className="hb-row-title hb-row-link"><span>{item.name}</span></Link>
                    <span className="hb-row-sub">{t("library.folder")}</span></div></div></td>
                <td />
                <td><time className="hb-meta" dateTime={item.updatedAt}>{formatDate(item.updatedAt, organization.timezone)}</time></td>
                <td className="hb-cell-end"><div className="hb-row-actions">
                  {more({ kind: "folder", id: item.id, name: item.name, parent: item.parentId }, "hb-row-control")}
                </div></td>
              </tr>)}
              {files.map((item) => {
                const uses = historyByDocument.get(item.id)?.length ?? 0;
                return <tr key={item.id} className="hb-row-target">
                  <td><div className="hb-doc"><DocThumb /><div className="hb-doc-text">
                    <a className="hb-row-title hb-row-link" href={`/library/documents/${item.id}/file`}><span>{item.name}</span></a>
                    <span className="hb-row-sub">{t(item.page_count === 1 ? "library.documentMetaOne" : "library.documentMeta", {
                      type: item.extension.toUpperCase(), pages: item.page_count,
                    })}</span>
                  </div></div></td>
                  <td>{uses ? <button className="hb-link hb-tap-link hb-link-button hb-row-control" type="button" onClick={() => setHistory(item)}>
                    {uses === 1 ? t("library.sentOnce") : t("library.sentMany", { count: uses })}
                  </button> : <span className="hb-meta">{t("library.notSent")}</span>}</td>
                  <td><time className="hb-meta" dateTime={item.updated_at}>{formatDate(item.updated_at, organization.timezone)}</time></td>
                  <td className="hb-cell-end"><div className="hb-row-actions">
                    <Button className="hb-row-control" disabled={busy} onClick={() => void start(item.id)}><Icon name="send" />{t("agreements.newMenu.sendForSignature")}</Button>
                    {more({ kind: "document", id: item.id, name: item.name }, "hb-row-control")}
                  </div></td>
                </tr>;
              })}
              {filed.map((agreement) => {
                const href = agreement.status === "draft" ? `/agreements/new?draft=${agreement.id}` : `/agreements/${agreement.id}`;
                const date = agreement.completedAt ?? agreement.closure?.at ?? agreement.sentAt ?? agreement.createdAt;
                return <tr key={agreement.id} className="hb-row-target">
                  <td><div className="hb-doc"><DocThumb /><div className="hb-doc-text">
                    <Link href={href} className="hb-row-title hb-row-link"><span>{agreement.title}</span></Link>
                    {agreement.isSample && <Tag>{t("sign.sampleTag")}</Tag>}
                    <span className="hb-row-sub">{t("library.agreementMeta", { reference: agreement.code })}</span>
                  </div></div></td>
                  <td><AgreementStatusTag agreement={agreement} member={member} timezone={organization.timezone} /></td>
                  <td><time className="hb-meta" dateTime={date}>{formatDate(date, organization.timezone)}</time></td>
                  <td className="hb-cell-end"><Icon name="chevronRight" className="hb-row-chevron" /></td>
                </tr>;
              })}
              {reusable.map((template) => <tr key={template.id}>
                <td><div className="hb-doc"><DocThumb /><div className="hb-doc-text">
                  <Link href={`/templates/${template.id}${template.format === "pdf" ? "/use" : ""}`}
                    prefetch={template.format === "markdown" ? false : undefined} className="hb-row-title">{template.name}</Link>
                  {template.format === "markdown" ? <div className="hb-inline">
                    <Tag>{t("templates.markdown")}</Tag><span className="hb-row-sub">{t("templates.savedByAgent")}</span>
                  </div> : <span className="hb-row-sub">{t("templates.documentLanguage", { language: template.language ?? "" })}</span>}
                </div></div></td>
                <td className="hb-meta">{t(template.usedCount === 0 ? "templates.usedNone"
                  : template.usedCount === 1 ? "templates.usedOnce" : "templates.usedTimes", { count: template.usedCount })}</td>
                <td className="hb-meta">{template.authorName}</td>
                <td className="hb-cell-end"><div className="hb-row-actions">
                  {template.format === "pdf" && template.editable && <Button variant="icon" aria-label={t("templates.edit", { name: template.name })}
                    onClick={() => router.push(`/templates/${template.id}`)}><Icon name="pen" /></Button>}
                  <ButtonLink href={`/templates/${template.id}/use`}>{t("templates.use")}</ButtonLink>
                </div></td>
              </tr>)}
            </tbody>
          </table>
        </div>}
    </div>
    {edit && <Dialog key={edit.operation} open busy={busy} onClose={() => setEdit(undefined)} title={dialogTitle} mobileSheet
      description={edit.operation === "delete" ? t(edit.target.kind === "document" ? "library.deleteDocumentHelp" : "library.deleteFolderHelp") : undefined}
      footer={edit.operation === "menu" ? undefined : <>
        <Button disabled={busy} onClick={() => setEdit(undefined)}>{t("common.cancel")}</Button>
        <Button disabled={busy} variant={edit.operation === "delete" ? "danger" : "primary"} type="submit" form={formId}>
          {edit.operation === "create" ? t("library.createFolder") : edit.operation === "move" ? t("library.move") : dialogTitle}
        </Button>
      </>}>
      {edit.operation === "menu" ? <div className="hb-menu">
        {edit.target.kind === "document" && <>
          <button type="button" className="hb-menu-item" disabled={busy} onClick={() => void start(edit.target.id)}>
            <Icon name="send" />{t("agreements.newMenu.sendForSignature")}
          </button>
          <Link className="hb-menu-item" href={`/templates/new?document=${edit.target.id}`}>
            <Icon name="copy" />{t("templates.saveFromAgreement")}
          </Link>
          <button type="button" className="hb-menu-item" disabled={busy} onClick={() => replacementInput.current?.click()}>
            <Icon name="replace" />{t("library.replace")}
          </button>
          <input ref={replacementInput} className="hb-sr" type="file" accept=".pdf,.doc,.docx" tabIndex={-1}
            aria-label={t("library.file")} disabled={busy} onChange={(event) => upload(event, edit.target.id)} />
        </>}
        <button type="button" className="hb-menu-item" disabled={busy}
          onClick={() => show({ ...edit, operation: "rename" })}><Icon name="pen" />{t("library.rename")}</button>
        <button type="button" className="hb-menu-item" disabled={busy}
          onClick={() => show({ ...edit, operation: "move" }, (edit.target.kind === "folder" ? edit.target.parent : folderId) ?? "")}>
          <Icon name="folder" />{t("library.moveTitle")}
        </button>
        {edit.target.kind === "document" && <a className="hb-menu-item" href={`/library/documents/${edit.target.id}/file?download`}>
          <Icon name="download" />{t("library.uploadOriginal")}
        </a>}
        <button type="button" className="hb-menu-item" disabled={busy} onClick={() => show({ ...edit, operation: "delete" })}>
          <Icon name="close" />{t(edit.target.kind === "document" ? "library.deleteDocument" : "library.deleteFolder")}
        </button>
        {failure && <p className="hb-error" role="alert"><Icon name="alertCircle" size="sm" /><span>{failure}</span></p>}
      </div> : <form key={edit.operation} id={formId} className="hb-stack-sm" onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
        {(edit.operation === "create" || edit.operation === "rename") &&
          <label className="hb-field"><span className="hb-label">{t("library.name")}</span>
            <input className="hb-input" maxLength={255} required value={name} onChange={(event) => setName(event.target.value)} />
          </label>}
        {edit.operation === "move" && <label className="hb-field"><span className="hb-label">{t("library.moveTo")}</span>
          <select className="hb-select hb-select-full" value={destination} onChange={(event) => setDestination(event.target.value)}>
            <FolderOptions folders={folders} exclude={edit.target.kind === "folder" ? edit.target.id : undefined} />
          </select>
        </label>}
        {failure && <p className="hb-error" role="alert">{failure}</p>}
      </form>}
    </Dialog>}
    {history && <Dialog open onClose={() => setHistory(undefined)} title={history.name}
      description={t("library.sentHistoryDescription")} mobileSheet>
      <ul className="hb-stack-sm">
        {historyByDocument.get(history.id)?.map((agreement) => <li key={agreement.id}>
          <Link className="hb-link hb-tap-link" href={`/agreements/${agreement.id}`}>{agreement.title} · {agreement.code}</Link>
        </li>)}
      </ul>
    </Dialog>}
  </AppShell>;
}
