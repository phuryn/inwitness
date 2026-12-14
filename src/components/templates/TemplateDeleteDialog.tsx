"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteTemplateAction } from "@/app/actions/agreements";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { t } from "@/i18n";
import { runClientAction } from "@/lib/actions/client";

export function TemplateDeleteButton({ workspace, id, revision, name, disabled, onOpen }: {
  workspace: string; id: string; revision: number; name: string; disabled?: boolean; onOpen?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    setBusy(true);
    setError("");
    const result = await runClientAction(() => deleteTemplateAction(workspace, id, revision), t("auth.actionFailed"));
    if (result.ok) {
      setOpen(false);
      router.push("/templates");
      router.refresh();
    } else {
      setError(result.error);
    }
    setBusy(false);
  }

  return <>
    <Button variant="danger" disabled={disabled} onClick={() => { onOpen?.(); setError(""); setOpen(true); }}>
      {t("templates.delete")}
    </Button>
    {open && <Dialog open busy={busy} onClose={() => setOpen(false)} title={t("templates.delete")} mobileSheet
      description={t("templates.deleteHelp", { name })}
      footer={<><Button disabled={busy} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>{t("templates.delete")}</Button></>}>
      {error && <p className="hb-error" role="alert">{error}</p>}
    </Dialog>}
  </>;
}
