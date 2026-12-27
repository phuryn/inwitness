"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { useAgreementsRepository } from "@/lib/data";
import type { Agreement } from "@/lib/data/types";
import { t } from "@/i18n";

export function DeleteAgreementButton({ agreement, returnHref = "/agreements", disabled = false, allowDelete = true, renderMenu }: {
  agreement: Pick<Agreement, "id" | "status" | "title">;
  returnHref?: string;
  disabled?: boolean;
  allowDelete?: boolean;
  renderMenu?: (deleteItem?: ReactNode) => ReactNode;
}) {
  const repository = useAgreementsRepository();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const draft = agreement.status === "draft";
  const label = t(draft ? "erase.draft" : "erase.agreement");
  const canDelete = allowDelete && Boolean(repository.deleteAgreement);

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

  const close = () => { setOpen(false); setError(undefined); };
  const menuItem = canDelete && <button type="button" className="hb-menu-item hb-menu-item-danger"
    role="menuitem" tabIndex={-1} disabled={disabled || busy} onClick={() => setOpen(true)}>
    <Icon name="trash" />{label}
  </button>;
  return <>
    {renderMenu ? renderMenu(menuItem) : canDelete && <Button variant="danger" disabled={disabled || busy} onClick={(event) => {
      // Some browsers leave focus in the editor on a pointer click.
      event.currentTarget.focus({ preventScroll: true });
      setOpen(true);
    }}>
      <Icon name="trash" />{label}
    </Button>}
    {open && <Dialog open mobileSheet busy={busy} title={draft ? t("erase.draftTitle") : label}
      description={t(draft ? "erase.draftWarning" : agreement.status === "completed" ? "erase.completed" : "erase.closed")}
      onClose={close}
      footer={<>
        <Button data-dialog-initial-focus disabled={busy} onClick={close}>
          {t(draft ? "erase.keepEditing" : "common.cancel")}
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void erase()}>{label}</Button>
      </>}>
      <p className="hb-strong">{agreement.title}</p>
      {error && <p className="hb-error" role="alert">{error}</p>}
    </Dialog>}
  </>;
}
