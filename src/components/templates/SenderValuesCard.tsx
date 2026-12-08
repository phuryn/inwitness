"use client";

import { Fragment, useId, useState } from "react";
import { updateSenderValuesAction } from "@/app/actions/agreements";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";
import type { Agreement } from "@/lib/data/types";

export function SenderValuesCard({ draft, disabled, onSaved }: {
  draft: Agreement; disabled: boolean; onSaved: (updated: Agreement) => void;
}) {
  const values = draft.senderValues ?? [];
  const [editing, setEditing] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  async function save() {
    if (!editing || draft.revision === undefined) return;
    const revision = draft.revision;
    setBusy(true);
    setError("");
    try {
      const result = await runClientAction(() => updateSenderValuesAction(draft.orgId, draft.id, revision, editing), t("auth.actionFailed"));
      if (!result.ok) throw new Error(result.error);
      onSaved(result.data);
      setEditing(null);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t("auth.actionFailed"));
    } finally { setBusy(false); }
  }
  return <section className="hb-card">
    <div className="hb-card-head">
      <h2 className="hb-h2">{t("templates.values")}</h2>
      <Button disabled={disabled} onClick={() => { setError(""); setEditing(Object.fromEntries(values.map(({ id, value }) => [id, value]))); }}>
        {t("templates.editValues")}
      </Button>
    </div>
    <dl className="hb-kv">{values.map(({ id, label, value }) =>
      <Fragment key={id}><dt>{label}</dt><dd>{value || t("templates.valuePending")}</dd></Fragment>)}</dl>
    {editing && <Dialog open busy={busy} onClose={() => setEditing(null)} title={t("templates.editValues")} mobileSheet
      footer={<><Button disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</Button>
        <Button type="submit" form={id} variant="primary" disabled={busy}>{t("library.saveDraft")}</Button></>}>
      <form className="hb-stack" id={id} onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {values.map(({ id, label }) => <label className="hb-field" key={id}><span className="hb-label">{label}</span>
          <input className="hb-input" maxLength={255} value={editing[id]} onChange={(event) => setEditing({ ...editing, [id]: event.target.value })} />
        </label>)}
        {error && <p className="hb-error" role="alert">{error}</p>}
      </form>
    </Dialog>}
  </section>;
}
