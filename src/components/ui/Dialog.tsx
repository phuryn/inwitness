"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { t } from "@/i18n";
import { Button } from "./Button";
import { Icon } from "./Icon";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  /** When true, Escape and backdrop click refuse accidental dismissal (state the reason at the call site). */
  undismissable?: boolean;
  /** When true (e.g. mutation in flight), explicit close is also disabled. */
  busy?: boolean;
  mobileSheet?: boolean;
  fullHeightSheet?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  undismissable = false,
  busy = false,
  mobileSheet = false,
  fullHeightSheet = false,
  children,
  footer,
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el || !open) return;
    const previousFocus = document.activeElement;
    const preferred =
      el.querySelector("[data-dialog-initial-focus]:not(:disabled)") ??
      el.querySelector('input[type="radio"]:checked:not(:disabled)') ??
      el.querySelector('input:not(:disabled):not([type="hidden"]):not([tabindex="-1"]), textarea:not(:disabled), select:not(:disabled)');
    preferred?.setAttribute("autofocus", "");
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    return () => {
      preferred?.removeAttribute("autofocus");
      if (el.open && typeof el.close === "function") el.close();
      else el.removeAttribute("open");
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected &&
        (document.activeElement === document.body || el.contains(document.activeElement))) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleWindowKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (undismissable || busy) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", handleWindowKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown, true);
    };
  }, [open, undismissable, busy, onClose]);

  return (
    <dialog
      ref={dialogRef}
      className={["hb-dialog", mobileSheet && "hb-dialog-sheet", fullHeightSheet && "hb-dialog-full-sheet"].filter(Boolean).join(" ")}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!undismissable && !busy) {
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !undismissable && !busy) {
          onClose();
        }
      }}
    >
      <div className="hb-card-head">
        <h2 className="hb-h2" id={titleId}>
          {title}
        </h2>
        <Button
          variant="icon"
          aria-label={t("common.close")}
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="close" />
        </Button>
      </div>
      {description ? (
        <p className="hb-meta" id={descId}>
          {description}
        </p>
      ) : null}
      {children}
      {footer ? <div className="hb-dialog-foot">{footer}</div> : null}
    </dialog>
  );
}
