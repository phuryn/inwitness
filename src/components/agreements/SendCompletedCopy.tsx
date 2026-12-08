"use client";

import { useActionState, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { sendCompletedCopyAction } from "@/app/actions/agreements";
import { t } from "@/i18n";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";

export function SendCompletedCopy({ agreementId, workspace }: { agreementId: string; workspace: string }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const router = useRouter();
  const id = useId();
  return (
    <>
      <Button onClick={() => { setOpen(true); setSent(false); }}>
        <Icon name="mail" /><span>{t("proof.sendCopy")}</span>
      </Button>
      <span className="hb-meta" role="status">{sent ? t("proof.copyQueued") : ""}</span>
      {open && <CopyDialog id={id} close={() => setOpen(false)} send={async (form) => {
        const result = await sendCompletedCopyAction(workspace, agreementId, form);
        if (!result.ok) return result.error;
        setOpen(false);
        setSent(true);
        router.refresh();
        return "";
      }} />}
    </>
  );
}

function CopyDialog({ id, close, send }: { id: string; close: () => void; send: (form: FormData) => Promise<string> }) {
  const [error, submit, pending] = useActionState((_: string, form: FormData) => send(form), "");
  return (
    <Dialog open onClose={close} title={t("proof.sendCopy")} description={t("proof.sendCopyBody")} busy={pending}
      footer={<div className="hb-row">
        <Button onClick={close} disabled={pending}>{t("common.cancel")}</Button>
        <Button type="submit" form={id} variant="primary" disabled={pending}>{t("proof.sendCopy")}</Button>
      </div>}>
      <form id={id} action={submit} className="hb-stack-sm">
        <label className="hb-field">
          <span className="hb-label">{t("proof.recipientEmail")}</span>
          <input className="hb-input" type="email" name="email" required maxLength={254} />
        </label>
        <label className="hb-field">
          <span className="hb-label">{t("proof.nameOptional")}</span>
          <input className="hb-input" name="name" maxLength={255} />
        </label>
        {error && <p className="hb-error" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}
