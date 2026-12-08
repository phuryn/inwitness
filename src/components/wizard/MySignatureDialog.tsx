"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";
import type { SignatureStyle } from "@/lib/data";

export interface MySignatureDialogProps {
  open: boolean;
  onClose: () => void;
  memberName: string;
  memberInitials: string;
  onlySelf: boolean;
  busy?: boolean;
  onConfirm: (style: SignatureStyle) => void;
}

const STYLE_OPTIONS: ReadonlyArray<{
  value: SignatureStyle;
  labelKey:
    | "mySignature.style.script"
    | "mySignature.style.serif"
    | "mySignature.style.print";
  sigClass: string;
  initialsClass: string;
}> = [
  {
    value: "script",
    labelKey: "mySignature.style.script",
    sigClass: "hb-sig",
    initialsClass: "hb-sig hb-sig-sm",
  },
  {
    value: "serif",
    labelKey: "mySignature.style.serif",
    sigClass: "hb-sig hb-sig-serif",
    initialsClass: "hb-sig hb-sig-serif",
  },
  {
    value: "print",
    labelKey: "mySignature.style.print",
    sigClass: "hb-sig hb-sig-print",
    initialsClass: "hb-sig hb-sig-print",
  },
];

export function MySignatureDialog({
  open,
  onClose,
  memberName,
  memberInitials,
  onlySelf,
  busy = false,
  onConfirm,
}: MySignatureDialogProps) {
  const [selectedStyle, setSelectedStyle] = useState<SignatureStyle>("script");
  const radioName = useId();
  const descPrefix = useId();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("mySignature.title")}
      description={t("mySignature.description")}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => onConfirm(selectedStyle)}
          >
            <Icon name={onlySelf ? "pen" : "send"} />
            <span>
              {onlySelf
                ? t("mySignature.confirmSign")
                : t("mySignature.confirmSend")}
            </span>
          </Button>
        </>
      }
    >
      <fieldset className="hb-choices">
        <legend className="hb-label">
          {t("mySignature.legend", { name: memberName })}
        </legend>

        {STYLE_OPTIONS.map((option) => {
          const textId = `${descPrefix}-${option.value}`;
          return (
            <label key={option.value} className="hb-choice">
              <input
                type="radio"
                name={radioName}
                value={option.value}
                checked={selectedStyle === option.value}
                onChange={() => setSelectedStyle(option.value)}
                aria-describedby={textId}
              />
              <span className="hb-choice-name hb-sigpaper">
                <span className={option.sigClass}>{memberName}</span>
                <span className={option.initialsClass}>{memberInitials}</span>
              </span>
              <span className="hb-choice-text" id={textId}>
                {t(option.labelKey)}
              </span>
            </label>
          );
        })}
      </fieldset>

      <p className="hb-help">{t("mySignature.help")}</p>
    </Dialog>
  );
}
