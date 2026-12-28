"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { replacementPagesAction, startMarkdownTemplateDraftAction, startTemplateDraftAction } from "@/app/actions/agreements";
import { FolderPicker } from "@/components/library/FolderPicker";
import { AppShell } from "@/components/shell/AppShell";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Avatar, Banner } from "@/components/ui/Primitives";
import { WizardSteps } from "@/components/wizard/WizardHeader";
import { t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";
import { MAX_MULTILINE_VALUE } from "@/lib/agreement-markdown/limits";
import { useAgreementsRepository } from "@/lib/data";
import type { Agreement } from "@/lib/data/types";
import { getInitials, checkRequiredSignatureFields } from "@/lib/domain/rules";
import { folderDestinations, type Folder } from "@/lib/domain/library";
import { carryTemplateFields, templateAgreementFolder, type MarkdownTemplateDefinition, type TemplateRole, type TemplateSettings, type TemplateUse } from "@/lib/domain/templates";
import type { PdfPageSize } from "@/lib/pdf/geometry";

export function UseTemplateForm({ workspace, folders, template }: {
  workspace: string; folders: Folder[];
  template: Pick<TemplateSettings, "name" | "folderId" | "saveFolderId"> & { id: string; revision: number } &
    ({ definition: TemplateSettings["definition"]; fileName: string } | { markdown: MarkdownTemplateDefinition });
}) {
  const router = useRouter();
  const agreements = useAgreementsRepository();
  const markdown = "markdown" in template ? template.markdown : null;
  const definition = "definition" in template ? template.definition : null;
  const uploadRef = useRef<HTMLInputElement>(null);
  const [people, setPeople] = useState<TemplateUse["people"]>({});
  const [values, setValues] = useState<TemplateUse["values"]>(() => Object.fromEntries(
    markdown?.variables.map(({ id, default: defaultValue }) => [id, defaultValue ?? ""]) ?? [],
  ));
  const [folder, setFolder] = useState<string | null>();
  const [showFolders, setShowFolders] = useState(false);
  const [replacement, setReplacement] = useState<{ id: string; name: string; pages: PdfPageSize[] }>();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [uploadError, setUploadError] = useState("");
  const [fieldErrors, setFieldErrors] = useState(() => new Map<string, string[]>());
  const backHref = markdown ? `/templates/${template.id}` : "/templates";
  const destination = templateAgreementFolder(template, folder);
  const folderPath = folderDestinations(folders).find(({ id }) => id === destination)?.path ?? t("library.top");
  const { fields, values: valueFields, dropped } = replacement && definition
    ? carryTemplateFields(definition.fields, definition.values, replacement.pages)
    : { fields: definition?.fields ?? [], values: definition?.values ?? [], dropped: [] };
  const roles = markdown?.roles ?? definition?.roles ?? [];
  const signers = roles.filter(({ kind }) => kind === "signer");
  const copies = roles.filter(({ kind }) => kind === "copy");
  const needsFields = !markdown && !checkRequiredSignatureFields({ signers, fields }).canProceed;
  const variables = markdown?.variables ?? valueFields.map(({ id, label }) => ({ id, label, multiline: false, required: false }));

  async function run(action: () => Promise<void>, uploading = false) {
    setBusy(true);
    setUploadError("");
    setErrors([]);
    setFieldErrors(new Map());
    try { await action(); } catch (issue) {
      const message = issue instanceof Error ? issue.message : t("auth.actionFailed");
      if (uploading) setUploadError(message);
      else setErrors([message]);
    } finally { setBusy(false); }
  }

  async function loadReplacement(file: File) {
    await run(async () => {
      const uploaded = await agreements.uploadDocument({ file, fileName: file.name });
      const result = await runClientAction(() => replacementPagesAction(workspace, uploaded.id), t("b2.documentReadFailed"));
      if (!result.ok) throw new Error(result.error);
      setReplacement({ id: uploaded.id, name: uploaded.fileName, pages: result.data });
    }, true);
  }

  async function createDraft(saveOnly: boolean) {
    const empty = !saveOnly && valueFields.find(({ id }) => !Object.hasOwn(values, id) || !values[id].trim());
    if (empty) {
      setErrors([t("templates.invalidValue", { label: empty.label })]);
      return;
    }
    await run(async () => {
      const input = { people, values, revision: template.revision, folderId: folder };
      let draft: Agreement;
      if (markdown) {
        const result = await runClientAction(() => startMarkdownTemplateDraftAction(workspace, template.id, input), t("auth.actionFailed"));
        if (!result.ok) throw new Error(result.error);
        if (result.data.issues) {
          setErrors(result.data.issues.filter(({ variableId }) => !variableId).map(({ message }) => message));
          const byVariable = new Map<string, string[]>();
          for (const { variableId, message } of result.data.issues) {
            if (!variableId) continue;
            const messages = byVariable.get(variableId);
            if (messages) messages.push(message);
            else byVariable.set(variableId, [message]);
          }
          setFieldErrors(byVariable);
          return;
        }
        draft = result.data.draft;
      } else {
        const result = await runClientAction(() => startTemplateDraftAction(workspace, template.id, {
          ...input, replacementId: replacement?.id, droppedIds: dropped.map(({ id }) => id),
        }), t("auth.actionFailed"));
        if (!result.ok) throw new Error(result.error);
        draft = result.data;
      }
      const path = checkRequiredSignatureFields(draft).canProceed ? "review" : "fields";
      const steps = path === "fields" ? "template-fields" : "template";
      router.push(saveOnly ? "/agreements?view=drafts" : `/agreements/new/${path}?draft=${encodeURIComponent(draft.id)}&steps=${steps}`);
    });
  }

  function roleRow(role: TemplateRole) {
    const showDefault = role.defaultPerson && !Object.hasOwn(people, role.id);
    const person = (Object.hasOwn(people, role.id) ? people[role.id] : role.defaultPerson) ?? { name: "", email: "" };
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

  return <AppShell hideRail homeInNewTab>
    <form className="hb-stack" onSubmit={(event) => {
      event.preventDefault();
      const submit = (event.nativeEvent as SubmitEvent).submitter;
      if (!busy) void createDraft(submit?.getAttribute("value") === "save");
    }}>
      <div className="hb-head hb-head-flush">
        <div className="hb-head-text">
          <h1 className="hb-h1">{t("templates.useTitle", { name: template.name })}</h1>
          <WizardSteps currentStep={1} templatePath={needsFields ? "template-fields" : "template"} />
        </div>
        <div className="hb-row">
          <Button type="submit" value="save" disabled={busy}>{t("library.saveDraft")}</Button>
          <Button variant="icon" aria-label={t("common.cancel")} onClick={() => router.push(backHref)}><Icon name="close" /></Button>
        </div>
      </div>
      {errors.length > 0 && <Banner tone="bad"><div role="alert">{errors.map((error, index) => <p key={index}>{error}</p>)}</div></Banner>}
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
              {!markdown && <p className="hb-help">{t("templates.saveInHelp")}</p>}
            </div>
          </section>
        </div>
        <div className="hb-stack">
          {variables.length > 0 && <section className="hb-card">
            <h2 className="hb-h2">{t("templates.values")}</h2>
            {variables.map(({ id, label, multiline, required }) => {
              const errors = fieldErrors.get(id);
              const errorId = `template-value-${id}-error`;
              const control = {
                className: "hb-input", required, value: Object.hasOwn(values, id) ? values[id] : "",
                maxLength: markdown ? (multiline ? MAX_MULTILINE_VALUE : 255) * 2 : 255,
                "aria-invalid": errors ? true : undefined,
                "aria-describedby": errors ? errorId : undefined,
                onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                  setValues({ ...values, [id]: event.target.value });
                  if (errors) setFieldErrors((previous) => {
                    const next = new Map(previous);
                    next.delete(id);
                    return next;
                  });
                },
              };
              return <div className="hb-stack-xs" key={id}>
                <label className="hb-field"><span className="hb-label">{label}</span>
                  {multiline ? <textarea {...control} rows={4} /> : <input {...control} />}
                </label>
                {errors && <div className="hb-error" id={errorId} role="alert">
                  {errors.map((error, index) => <p key={index}>{error}</p>)}
                </div>}
              </div>;
            })}
          </section>}
          {"fileName" in template && <section className="hb-card">
            <button type="button" className="hb-inline hb-link hb-tap-link hb-link-button" disabled={busy}
              onClick={() => uploadRef.current?.click()}><Icon name="replace" size="sm" />{t("templates.swap")}</button>
            <input ref={uploadRef} className="hb-sr" type="file" accept=".pdf,.doc,.docx" tabIndex={-1}
              aria-label={t("templates.swap")} onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void loadReplacement(file);
              }} />
            {uploadError && <p className="hb-error" role="alert"><Icon name="alertCircle" size="sm" /><span>{uploadError}</span></p>}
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
          </section>}
          {!markdown && <Banner>{t("templates.copyNotice")}</Banner>}
          {markdown && busy && <p className="hb-meta" role="status">{t("library.saving")}</p>}
        </div>
      </div>
      <div className="hb-foot">
        <ButtonLink href={backHref} prefetch={markdown ? false : undefined}><Icon name="arrowLeft" />{t("wizard.back")}</ButtonLink>
        <Button variant="primary" type="submit" disabled={busy}>
          {t(needsFields ? "templates.placeMissing" : "templates.review")}<Icon name="arrowRight" />
        </Button>
      </div>
    </form>
    {showFolders && <FolderPicker folders={folders} folderId={destination} title={t("library.saveIn")}
      action={t("library.change")} onClose={() => setShowFolders(false)} onSave={setFolder} />}
  </AppShell>;
}
