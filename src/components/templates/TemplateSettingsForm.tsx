"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createTemplateAction, deleteTemplateAction, editTemplateAction } from "@/app/actions/agreements";
import { FolderOptions } from "@/components/library/FolderPicker";
import { AppShell } from "@/components/shell/AppShell";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { Banner, DocThumb } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";
import { useAgreementsRepository } from "@/lib/data";
import { folderDestinations, type Folder } from "@/lib/domain/library";
import { templateAgreementFolder, templateValueOverlap, type TemplateRole, type TemplateSettings, type TemplateSource } from "@/lib/domain/templates";
import { TemplateFieldEditor } from "./TemplateFieldEditor";

export function TemplateSettingsForm({ workspace, folders, initial, document, source, existing, backHref, libraryChoices = [] }: {
  workspace: string; folders: Folder[]; initial: TemplateSettings; document?: { name: string; url: string };
  source?: TemplateSource; existing?: { id: string; revision: number }; backHref: string;
  libraryChoices?: { id: string; name: string; folder_id: string | null }[];
}) {
  const router = useRouter();
  const agreements = useAgreementsRepository();
  const [settings, setSettings] = useState(initial);
  const [currentFile, setCurrentFile] = useState(document);
  const [currentSource, setCurrentSource] = useState(source);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkOverlap, setCheckOverlap] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { definition } = settings;
  const overlap = checkOverlap ? templateValueOverlap(definition) : undefined;
  const paths = new Map(folderDestinations(folders).map(({ id, path }) => [id, path]));

  function updateRole(role: TemplateRole) {
    setSettings((state) => ({ ...state, definition: { ...state.definition,
      roles: state.definition.roles.map((item) => item.id === role.id ? role : item) } }));
  }

  function addRole(kind: TemplateRole["kind"]) {
    const number = definition.roles.filter((role) => role.kind === kind).length + 1;
    const role = { id: crypto.randomUUID(), kind, label: t(kind === "signer" ? "templates.signerRole" : "templates.copyRole", { number }) };
    setSettings({ ...settings, definition: { ...definition, roles: [...definition.roles, role] } });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (issue) {
      setError(issue instanceof Error ? issue.message : t("auth.actionFailed"));
    } finally { setBusy(false); }
  }

  async function save() {
    setCheckOverlap(true);
    if (overlap ?? templateValueOverlap(definition)) {
      setError("");
      return;
    }
    if (!existing && !currentSource) {
      setError(t("wizard.people.pdfReadError"));
      return;
    }
    await run(async () => {
      const result = await runClientAction(() => existing
        ? editTemplateAction(workspace, existing.id, existing.revision, settings)
        : createTemplateAction(workspace, currentSource, settings), t("auth.actionFailed"));
      if (!result.ok) throw new Error(result.error);
      router.push("/templates");
      router.refresh();
    });
  }

  async function upload(file: File) {
    await run(async () => {
      const uploaded = await agreements.uploadDocument({ file, fileName: file.name });
      setCurrentFile({ name: uploaded.fileName, url: `/api/documents/${uploaded.id}` });
      setCurrentSource({ kind: "upload", id: uploaded.id });
      setSettings((state) => ({ ...state, name: state.name || file.name.replace(/\.[^.]+$/, "") }));
    });
  }

  return <AppShell activeTemplates folders={folders}>
    <div className="hb-stack">
      <nav className="hb-crumbs" aria-label={t("detail.breadcrumbAriaLabel")}>
        <ButtonLink href={backHref}><Icon name="arrowLeft" />{t("wizard.back")}</ButtonLink>
      </nav>
      <form className="hb-stack" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
        <div className="hb-head hb-head-flush">
          <h1 className="hb-h1">{existing ? t("templates.settings", { name: initial.name }) : t("templates.new")}</h1>
          <Button variant="primary" type="submit" disabled={busy || !currentFile}>{t(existing ? "templates.saveSettings" : "templates.save")}</Button>
        </div>
        {error && !deleting && <Banner tone="bad">{error}</Banner>}
        {busy && <p className="hb-meta" role="status">{t("library.saving")}</p>}
        <div className="hb-cols-2">
          <div className="hb-stack">
            <section className="hb-card">
              {currentFile && <div className="hb-doc"><DocThumb /><span className="hb-row-title">{currentFile.name}</span></div>}
              {!existing && !document && !currentFile && <>
                <label className="hb-field"><span className="hb-label">{t("wizard.people.uploadButton")}</span>
                  <input type="file" className="hb-input" accept=".pdf,.doc,.docx" disabled={busy} onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void upload(file);
                  }} />
                </label>
                {libraryChoices.length > 0 && <label className="hb-field"><span className="hb-label">{t("templates.fromLibrary")}</span>
                  <select className="hb-select" value="" disabled={busy} onChange={(event) => {
                    if (event.target.value) router.push(`/templates/new?document=${encodeURIComponent(event.target.value)}`);
                  }}>
                    <option value="">{t("templates.pickLibrary")}</option>
                    {libraryChoices.map(({ id, name, folder_id }) => <option key={id} value={id}>
                      {paths.get(folder_id ?? "") ?? t("library.top")} / {name}
                    </option>)}
                  </select>
                </label>}
              </>}
              <label className="hb-field"><span className="hb-label">{t("library.name")}</span>
                <input className="hb-input" required maxLength={255} value={settings.name}
                  onChange={(event) => setSettings({ ...settings, name: event.target.value })} />
              </label>
              <label className="hb-field"><span className="hb-label">{t("templates.language")}</span>
                <input className="hb-input" required maxLength={255} value={settings.language}
                  onChange={(event) => setSettings({ ...settings, language: event.target.value })} />
                <span className="hb-help">{t("templates.languageHelp")}</span>
              </label>
            </section>
            <section className="hb-card">
              <label className="hb-field"><span className="hb-label">{t("templates.keptIn")}</span>
                <select className="hb-select hb-select-full" value={settings.folderId ?? ""}
                  onChange={(event) => setSettings({ ...settings, folderId: event.target.value || null })}><FolderOptions folders={folders} /></select>
              </label>
              <label className="hb-field"><span className="hb-label">{t("templates.saveAgreementsIn")}</span>
                <select className="hb-select hb-select-full" value={templateAgreementFolder(settings) ?? ""}
                  onChange={(event) => setSettings({ ...settings, saveFolderId: event.target.value || null })}><FolderOptions folders={folders} /></select>
                <span className="hb-help">{t("templates.saveAgreementsHelp")}</span>
              </label>
            </section>
          </div>
          <section className="hb-card">
            <h2 className="hb-h2">{t("templates.roles")}</h2>
            <ul>{definition.roles.map((role) => <li className="hb-role-row" key={role.id}>
              <div className="hb-stack-sm">
                <label className="hb-field">
                  <span className="hb-label">{t("templates.roleName")}</span>
                  <input className="hb-input" value={role.label} maxLength={255} required
                    onChange={(event) => updateRole({ ...role, label: event.target.value })} />
                </label>
                <div className="hb-row">
                  <span className="hb-meta hb-grow">{t(role.kind === "signer" ? "templates.fieldOwner" : "templates.copyRoleKind")}</span>
                  <Button variant="icon" aria-label={t("templates.removeRole", { role: role.label })} onClick={() =>
                    setSettings({ ...settings, definition: { ...definition,
                      roles: definition.roles.filter(({ id }) => id !== role.id),
                      fields: definition.fields.filter(({ signerId }) => signerId !== role.id),
                    } })}><Icon name="close" /></Button>
                </div>
              </div>
              <div className="hb-stack-sm">
                <label className="hb-check"><input type="checkbox" checked={Boolean(role.defaultPerson)} onChange={(event) =>
                  updateRole({ ...role, defaultPerson: event.target.checked ? { name: "", email: "" } : undefined })} />
                  <span>{t("templates.defaultPerson")}</span>
                </label>
                {role.defaultPerson && <>
                  <label className="hb-field"><span className="hb-label">{t("templates.personName")}</span>
                    <input className="hb-input" required maxLength={255} value={role.defaultPerson.name} onChange={(event) =>
                      updateRole({ ...role, defaultPerson: { email: role.defaultPerson!.email, name: event.target.value } })} />
                  </label>
                  <label className="hb-field"><span className="hb-label">{t("templates.personEmail")}</span>
                    <input className="hb-input" type="email" required maxLength={254} value={role.defaultPerson.email} onChange={(event) =>
                      updateRole({ ...role, defaultPerson: { name: role.defaultPerson!.name, email: event.target.value } })} />
                  </label>
                </>}
              </div>
            </li>)}</ul>
            <div className="hb-row">
              <Button onClick={() => addRole("signer")}>{t("templates.addSigner")}</Button>
              <Button onClick={() => addRole("copy")}>{t("templates.addCopy")}</Button>
            </div>
            <label className="hb-check"><input type="checkbox" checked={definition.signInOrder}
              onChange={(event) => setSettings({ ...settings, definition: { ...definition, signInOrder: event.target.checked } })} />
              <span>{t("templates.order")}</span>
            </label>
          </section>
        </div>
        {currentFile && <TemplateFieldEditor workspace={workspace} document={currentFile} definition={definition} disabled={busy} saveError={overlap}
          onChange={(next) => setSettings((state) => ({ ...state, definition: next }))} />}
        <div className="hb-foot">
          {existing ? <Button variant="danger" disabled={busy} onClick={() => { setError(""); setDeleting(true); }}>
            {t("templates.delete")}</Button> : <ButtonLink href={backHref}>{t("common.cancel")}</ButtonLink>}
          <Button type="submit" variant="primary" disabled={busy || !currentFile}>{t(existing ? "templates.saveSettings" : "templates.save")}</Button>
        </div>
      </form>
    </div>
    {deleting && existing && <Dialog open busy={busy} onClose={() => setDeleting(false)} title={t("templates.delete")} mobileSheet
      description={t("templates.deleteHelp", { name: initial.name })}
      footer={<><Button disabled={busy} onClick={() => setDeleting(false)}>{t("common.cancel")}</Button>
        <Button variant="danger" disabled={busy} onClick={() => void run(async () => {
          const result = await runClientAction(() => deleteTemplateAction(workspace, existing.id, existing.revision), t("auth.actionFailed"));
          if (!result.ok) throw new Error(result.error);
          router.push("/templates");
          router.refresh();
        })}>{t("templates.delete")}</Button></>}>
      {error && <p className="hb-error" role="alert">{error}</p>}
    </Dialog>}
  </AppShell>;
}
