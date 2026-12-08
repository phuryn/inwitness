"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import { closureReason, MAX_CLOSURE_REASON_LENGTH } from "@/lib/domain/agreement-closure";

type Props = { onClose: () => void } & (
  | { kind: "decline"; sender: string; onConfirm: (reason: string) => Promise<void> }
  | { kind: "void"; onConfirm: (reason: string, copy: boolean) => Promise<void> }
);

export function AgreementClosureDialog(props: Props) {
  const formId = useId();
  const helpId = useId();
  const [reason, setReason] = useState("");
  const [copy, setCopy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const decline = props.kind === "decline";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const value = closureReason(reason);
    if (!value) {
      setInvalid(true);
      setError(t("closure.invalidReason"));
      event.currentTarget.querySelector("textarea")?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm(value, copy);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t("auth.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open busy={busy} onClose={props.onClose}
      title={t(decline ? "closure.declineTitle" : "closure.voidTitle")}
      description={decline ? undefined : t("closure.voidHelp")}
      mobileSheet={decline}
      footer={<>
        <Button onClick={props.onClose} disabled={busy}>{t(decline ? "closure.backToDocument" : "common.cancel")}</Button>
        <Button variant="danger" type="submit" form={formId} disabled={busy}>
          <Icon name="close" />{t(decline ? "closure.declineConfirm" : "closure.voidConfirm")}
        </Button>
      </>}>
      <form className="hb-stack-sm" id={formId} onSubmit={submit} noValidate>
        <label className="hb-field">
          <span className="hb-label">{t("closure.reasonLabel")}</span>
          <textarea className="hb-input" rows={3} value={reason} required maxLength={MAX_CLOSURE_REASON_LENGTH}
            aria-invalid={invalid || undefined} aria-describedby={helpId} disabled={busy}
            onChange={(event) => {
              setReason(event.target.value);
              setInvalid(false);
              setError(null);
            }} />
          <span className={invalid ? "hb-error" : "hb-help"} id={helpId}>
            {invalid ? error : t("closure.reasonLimit", { count: MAX_CLOSURE_REASON_LENGTH })}
          </span>
        </label>
        <p className="hb-meta">{props.kind === "decline" ? t("closure.declineHelp", { sender: props.sender })
          : t("closure.voidAudience")}</p>
        {!decline && (
          <label className="hb-check">
            <input type="checkbox" checked={copy} disabled={busy}
              onChange={(event) => setCopy(event.target.checked)} />
            {t("closure.copyAfterVoid")}
          </label>
        )}
        {error && !invalid && <p className="hb-error" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}
