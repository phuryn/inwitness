"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { useAgreementsRepository } from "@/lib/data";
import type { Agreement } from "@/lib/data/types";
import { t } from "@/i18n";

export function DeleteAgreementButton({ agreement, returnHref = "/agreements", disabled = false }: {
  agreement: Pick<Agreement, "id" | "status" | "title">;
  returnHref?: string;
  disabled?: boolean;
}) {
  const repository = useAgreementsRepository();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const draft = agreement.status === "draft";
  const label = t(draft ? "erase.draft" : "erase.agreement");
  if (!repository.deleteAgreement) return null;

  async function erase() {
    if (!repository.deleteAgreement || busy) return;
    setError(undefined);
    setBusy(true);
    try {
      await repository.deleteAgreement(agreement.id, !draft);
      router.replace(returnHref);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("erase.agreementFailed"));
      setBusy(false);
    }
  }

  return <>
    <Button variant="danger" disabled={disabled || busy} onClick={() => draft ? void erase() : setOpen(true)}>
      <Icon name="trash" />{label}
    </Button>
    {draft && error && <p className="hb-error" role="alert">{error}</p>}
    {open && <Dialog open mobileSheet busy={busy} title={label}
      description={t(agreement.status === "completed" ? "erase.completed" : "erase.closed")}
      onClose={() => { setOpen(false); setError(undefined); }}
      footer={<>
        <Button data-dialog-initial-focus disabled={busy} onClick={() => { setOpen(false); setError(undefined); }}>
          {t("common.cancel")}
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void erase()}>{label}</Button>
      </>}>
      <p className="hb-strong">{agreement.title}</p>
      {error && <p className="hb-error" role="alert">{error}</p>}
    </Dialog>}
  </>;
}
