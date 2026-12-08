"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { replacementPagesAction, startTemplateDraftAction } from "@/app/actions/agreements";
import { FolderPicker } from "@/components/library/FolderPicker";
import { AppShell } from "@/components/shell/AppShell";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Avatar, Banner } from "@/components/ui/Primitives";
import { t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";
import { useAgreementsRepository } from "@/lib/data";
import { getInitials, checkRequiredSignatureFields } from "@/lib/domain/rules";
import { folderDestinations, type Folder } from "@/lib/domain/library";
import { carryTemplateFields, templateAgreementFolder, type TemplateRole, type TemplateSettings, type TemplateUse } from "@/lib/domain/templates";
import type { PdfPageSize } from "@/lib/pdf/geometry";

export function UseTemplateForm({ workspace, folders, template }: {
  workspace: string; folders: Folder[];
  template: Pick<TemplateSettings, "name" | "folderId" | "saveFolderId" | "definition"> & {
    id: string; revision: number; fileName: string;
  };
}) {
  const router = useRouter();
  const agreements = useAgreementsRepository();
  const uploadRef = useRef<HTMLInputElement>(null);
  const [people, setPeople] = useState<TemplateUse["people"]>({});
  const [values, setValues] = useState<TemplateUse["values"]>({});
  const [folder, setFolder] = useState<string | null>();
  const [showFolders, setShowFolders] = useState(false);
  const [replacement, setReplacement] = useState<{ id: string; name: string; pages: PdfPageSize[] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { definition } = template;
  const destination = templateAgreementFolder(template, folder);
  const folderPath = folderDestinations(folders).find(({ id }) => id === destination)?.path ?? t("library.top");
  const { fields, values: valueFields, dropped } = replacement
    ? carryTemplateFields(definition.fields, definition.values, replacement.pages)
    : { fields: definition.fields, values: definition.values, dropped: [] };
  const signers = definition.roles.filter(({ kind }) => kind === "signer");
  const copies = definition.roles.filter(({ kind }) => kind === "copy");
  const needsFields = !checkRequiredSignatureFields({ signers, fields }).canProceed;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (issue) {
      setError(issue instanceof Error ? issue.message : t("auth.actionFailed"));
    } finally { setBusy(false); }
  }

  async function loadReplacement(file: File) {
    await run(async () => {
      const uploaded = await agreements.uploadDocument({ file, fileName: file.name });
      const result = await runClientAction(() => replacementPagesAction(workspace, uploaded.id), t("b2.documentReadFailed"));
      if (!result.ok) throw new Error(result.error);
      setReplacement({ id: uploaded.id, name: uploaded.fileName, pages: result.data });
    });
  }

  async function createDraft(saveOnly: boolean) {
    const empty = !saveOnly && valueFields.find(({ id }) => !values[id]?.trim());
    if (empty) {
      setError(t("templates.invalidValue", { label: empty.label }));
      return;
    }
    await run(async () => {
      const result = await runClientAction(() => startTemplateDraftAction(workspace, template.id, {
        people, values, revision: template.revision, folderId: folder,
        replacementId: replacement?.id, droppedIds: dropped.map(({ id }) => id),
      }), t("auth.actionFailed"));
      if (!result.ok) throw new Error(result.error);
      const path = checkRequiredSignatureFields(result.data).canProceed ? "review" : "fields";
      router.push(saveOnly ? "/agreements?view=drafts" : `/agreements/new/${path}?draft=${encodeURIComponent(result.data.id)}`);
    });
  }

  function roleRow(role: TemplateRole) {
    const person = people[role.id] ?? role.defaultPerson ?? { name: "", email: "" };
    const showDefault = role.defaultPerson && !Object.hasOwn(people, role.id);
    return <fieldset className="hb-role-row" aria-label={role.label} key={role.id}>
      <span className="hb-label">{role.label}</span>
      {showDefault ? <div className="hb-row">
        <Avatar initials={getInitials(person.name)} />
        <div className="hb-who hb-grow"><span className="hb-strong">{person.name}</span>
          <span className="hb-meta">{person.email}</span>
          <span className="hb-meta">{t("templates.defaultFrom")}</span>
        </div>
        <Button onClick={() => setPeople({ ...people, [role.id]: person })}>{t("library.change")}</Button>
      </div> : <div className="hb-stack-sm">
        <label className="hb-field"><span className="hb-label">{t("templates.personName")}</span>
          <input className="hb-input" maxLength={255} required={role.kind === "signer"} value={person.name}
            onChange={(event) => setPeople({ ...people, [role.id]: { ...person, name: event.target.value } })} />
        </label>
        <label className="hb-field"><span className="hb-label">{t("templates.personEmail")}</span>
          <input className="hb-input" type="email" maxLength={254} required value={person.email}
            onChange={(event) => setPeople({ ...people, [role.id]: { ...person, email: event.target.value } })} />
        </label>
      </div>}
    </fieldset>;
  }

  return <AppShell hideRail>
    <form className="hb-stack" onSubmit={(event) => {
      event.preventDefault();
      const submit = (event.nativeEvent as SubmitEvent).submitter;
      if (!busy) void createDraft(submit?.getAttribute("value") === "save");
    }}>
      <div className="hb-head hb-head-flush">
        <div className="hb-head-text">
          <h1 className="hb-h1">{t("templates.useTitle", { name: template.name })}</h1>
          <nav className="hb-steps" aria-label={t("wizard.stepsAriaLabel")}>
            <span className="hb-step" aria-current="step"><span className="hb-step-n">1</span>{t("templates.peopleAndValues")}</span>
            <span className="hb-step-sep" aria-hidden="true" />
            <span className="hb-step"><span className="hb-step-n">2</span>{t("wizard.step3")}</span>
          </nav>
        </div>
        <div className="hb-row">
          <Button type="submit" value="save" disabled={busy}>{t("library.saveDraft")}</Button>
          <Button variant="icon" aria-label={t("common.cancel")} onClick={() => router.push("/templates")}><Icon name="close" /></Button>
        </div>
      </div>
      {error && <Banner tone="bad">{error}</Banner>}
      <div className="hb-cols-2">
        <div className="hb-stack">
          <section className="hb-card"><h2 className="hb-h2">{t("wizard.people.signersHeading")}</h2><div>{signers.map(roleRow)}</div></section>
          {copies.length > 0 && <section className="hb-card">
            <div className="hb-stack-xs">
              <h2 className="hb-h2">{t("wizard.people.copiesHeading")}</h2>
              <p className="hb-help">{t("templates.copiesHelp")}</p>
            </div>
            <div>{copies.map(roleRow)}</div>
          </section>}
          <section className="hb-card">
            <h2 className="hb-h2">{t("templates.folder")}</h2>
            <div className="hb-field">
              <span className="hb-label" id="template-agreement-folder-label">{t("library.saveIn")}</span>
              <button type="button" className="hb-input hb-picker-button" aria-haspopup="dialog"
                aria-labelledby="template-agreement-folder-label template-agreement-folder-path"
                onClick={() => setShowFolders(true)}>
                <span id="template-agreement-folder-path" className="hb-inline"><Icon name="folder" size="sm" />{folderPath}</span>
                <span className="hb-inline hb-meta">{t("library.change")}<Icon name="chevronDown" size="sm" /></span>
              </button>
              <p className="hb-help">{t("templates.saveInHelp")}</p>
            </div>
          </section>
        </div>
        <div className="hb-stack">
          {valueFields.length > 0 && <section className="hb-card">
            <h2 className="hb-h2">{t("templates.values")}</h2>
            {valueFields.map(({ id, label }) => <label className="hb-field" key={id}><span className="hb-label">{label}</span>
              <input className="hb-input" maxLength={255} value={values[id] ?? ""}
                onChange={(event) => setValues({ ...values, [id]: event.target.value })} /></label>)}
          </section>}
          <section className="hb-card">
            <button type="button" className="hb-inline hb-link hb-tap-link hb-link-button" disabled={busy}
              onClick={() => uploadRef.current?.click()}><Icon name="replace" size="sm" />{t("templates.swap")}</button>
            <input ref={uploadRef} className="hb-sr" type="file" accept=".pdf,.doc,.docx" tabIndex={-1}
              aria-label={t("templates.swap")} onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void loadReplacement(file);
              }} />
            {busy && <p className="hb-meta" role="status">{t("library.saving")}</p>}
            {replacement ? <>
              <div className="hb-stack-sm" role="status">
                <p className="hb-inline hb-strong"><Icon name="file" size="sm" />{replacement.name}</p>
                {dropped.length > 0 ? <Banner tone="warn" title={t("templates.dropped")}>
                  <ul className="hb-bullets">{dropped.map((item) => <li key={item.id}>
                    {t("templates.droppedItem", { label: item.label ?? ("type" in item ? t(`editor.fieldType.${item.type}`) : ""), page: item.rect.page })}
                  </li>)}</ul>
                </Banner> : <p className="hb-help">{t("templates.swapKept")}</p>}
              </div>
              <Button disabled={busy} onClick={() => setReplacement(undefined)}>{t("templates.undoSwap")}</Button>
            </> : <div className="hb-stack-xs">
              <p className="hb-help">{t("templates.swapHelp")}</p>
              <a className="hb-inline hb-link hb-tap-link" href={`/templates/${template.id}/file`} target="_blank" rel="noreferrer">
                <Icon name="file" size="sm" />{template.fileName}
              </a>
            </div>}
          </section>
          <Banner>{t("templates.copyNotice")}</Banner>
        </div>
      </div>
      <div className="hb-foot">
        <ButtonLink href="/templates"><Icon name="arrowLeft" />{t("wizard.back")}</ButtonLink>
        <Button variant="primary" type="submit" disabled={busy}>
          {t(needsFields ? "templates.placeMissing" : "templates.review")}<Icon name="arrowRight" />
        </Button>
      </div>
    </form>
    {showFolders && <FolderPicker folders={folders} folderId={destination} title={t("library.saveIn")}
      action={t("library.change")} onClose={() => setShowFolders(false)} onSave={setFolder} />}
  </AppShell>;
}
