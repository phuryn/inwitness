"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import type { AgreementSigner } from "@/lib/data";

export function CorrectSignerDialog({ signer, onClose, onSave }: {
  signer: AgreementSigner;
  onClose: () => void;
  onSave: (input: { name: string; email: string; identityVersion: number }) => Promise<void>;
}) {
  const formId = useId();
  const [name, setName] = useState(signer.name);
  const [email, setEmail] = useState(signer.email);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ name, email, identityVersion: signer.identityVersion ?? 0 });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t("auth.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open busy={busy} mobileSheet onClose={onClose} title={t("schedule.correctTitle", { name: signer.name })}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button form={formId} type="submit" variant="primary" disabled={busy || (name.trim() === signer.name && email.trim() === signer.email)}>
          <Icon name="send" />{t("schedule.saveResend")}
        </Button>
      </>}>
      <form className="hb-stack-sm" id={formId} onSubmit={submit}>
        {signer.bouncedAt && <p className="hb-meta">
          {t("schedule.bounced")} · <del>{signer.email}</del>
        </p>}
        <label className="hb-field">
          <span className="hb-label">{t("schedule.correctName")}</span>
          <input className="hb-input" autoComplete="off" required maxLength={255} value={name} disabled={busy}
            onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="hb-field">
          <span className="hb-label">{t("schedule.correctAddress")}</span>
          <input className="hb-input" type="email" autoComplete="off" required maxLength={254} value={email} disabled={busy}
            onChange={(event) => setEmail(event.target.value)} />
        </label>
        <p className="hb-meta">{t("schedule.correctBody")}</p>
        {error && <p className="hb-error" role="alert">
          <Icon name="alertCircle" size="sm" />
          <span>{error}</span>
        </p>}
      </form>
    </Dialog>
  );
}
