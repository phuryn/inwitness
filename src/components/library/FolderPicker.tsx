"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import { folderDestinations, libraryHref, type Folder } from "@/lib/domain/library";

export function FolderBreadcrumbs({ folders, folderId, current }: {
  folders: readonly Folder[]; folderId: string | null; current?: string;
}) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const trail = [];
  for (let folder = folderId ? byId.get(folderId) : undefined; folder; folder = byId.get(folder.parentId ?? "")) {
    trail.unshift(folder);
  }
  const crumbs = [{ id: null, name: t("library.title") }, ...trail];
  return <nav className="hb-crumbs" aria-label={t("detail.breadcrumbAriaLabel")}>
    {crumbs.map(({ id, name }, index) => (
      <span className="hb-row" key={id ?? "library-root"}>
        {index > 0 && <span aria-hidden="true">/</span>}
        {index === crumbs.length - 1 && !current ? <span aria-current="page">{name}</span>
          : <Link className="hb-link" href={libraryHref(id)}>{name}</Link>}
      </span>
    ))}
    {current && <><span aria-hidden="true">/</span><span className="hb-mono hb-token" aria-current="page">{current}</span></>}
  </nav>;
}

export function FolderOptions({ folders, exclude }: { folders: readonly Folder[]; exclude?: string }) {
  return <>
    <option value="">{t("library.top")}</option>
    {folderDestinations(folders, exclude).map(({ id, path }) => <option key={id} value={id}>{path}</option>)}
  </>;
}

export function FolderPicker({ folders, folderId, title, action, onClose, onSave }: {
  folders: readonly Folder[];
  folderId: string | null;
  title: string;
  action: string;
  onClose: () => void;
  onSave: (id: string | null) => Promise<void> | void;
}) {
  const [selected, setSelected] = useState(folderId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();
  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await onSave(selected || null);
      onClose();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t("auth.actionFailed"));
    } finally {
      setBusy(false);
    }
  }
  return <Dialog open busy={busy} onClose={onClose} title={title} mobileSheet footer={<>
    <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
    <Button variant="primary" type="submit" form={id} disabled={busy}>{action}</Button>
  </>}>
    <form id={id} className="hb-stack-sm" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="hb-field">
        <span className="hb-label">{title}</span>
        <select className="hb-select hb-select-full" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <FolderOptions folders={folders} />
        </select>
      </label>
      {error && <p className="hb-error" role="alert">{error}</p>}
    </form>
  </Dialog>;
}

export function SavedFolder({ folders, folderId, onMove, wizard = false }: {
  folders: readonly Folder[]; folderId: string | null; onMove?: () => void; wizard?: boolean;
}) {
  const path = folderDestinations(folders).find(({ id }) => id === folderId)?.path ?? t("library.top");
  return <div className={wizard ? "hb-stack-sm" : "hb-row hb-meta"}>
    <span className={wizard ? "hb-label" : undefined}>{t(wizard ? "library.saveIn" : "library.savedIn")}</span>
    <div className="hb-row">
      {wizard ? <span className="hb-row hb-strong"><Icon size="sm" name="folder" />{path}</span>
        : <Link className="hb-row hb-link hb-tap-link" href={libraryHref(folderId)}><Icon name="folder" size="sm" />{path}</Link>}
      {onMove && <button className="hb-link hb-tap-link hb-link-button" type="button" onClick={onMove}>
        {t(wizard ? "library.change" : "library.move")}
      </button>}
    </div>
  </div>;
}
