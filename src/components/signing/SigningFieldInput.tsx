"use client";

import { useLayoutEffect, useState, useSyncExternalStore, type FocusEvent, type Ref } from "react";
import { Icon } from "@/components/ui/Icon";
import type { AgreementField, FieldType } from "@/lib/data";
import { t } from "@/i18n";
import { validateFieldTextForPdf } from "@/lib/pdf/fit";

// Matches the phone sheet breakpoint in design/kit.css.
const PHONE_MEDIA = "(max-width: 768px)";

function subscribeToPhone(callback: () => void) {
  const media = window.matchMedia?.(PHONE_MEDIA);
  media?.addEventListener("change", callback);
  return () => media?.removeEventListener("change", callback);
}

export function useSigningPhoneLayout() {
  return useSyncExternalStore(subscribeToPhone, () => window.matchMedia?.(PHONE_MEDIA).matches ?? false, () => false);
}

export function useSigningKeyboardInset(active: boolean) {
  const [bounds, setBounds] = useState({ inset: 0, top: 0, height: 0 });
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const measure = () => {
      const { offsetTop: top, height } = viewport;
      const inset = Math.max(0, window.innerHeight - height - top);
      setBounds((prev) => prev.inset === inset && prev.top === top && prev.height === height
        ? prev : { inset, top, height });
    };
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [active]);
  return bounds;
}

export function isSigningTextField(type: FieldType) {
  return type === "company" || type === "job_title" || type === "date" || type === "text";
}

export function signingTextError(field: AgreementField, label: string, value: string) {
  if (field.required && !value) return t("sign.fieldDialogRequiredError", { label });
  const fit = validateFieldTextForPdf(field, value);
  if (fit.ok) return null;
  return fit.reason === "unsupported_chars"
    ? t("sign.fieldDialogUnsupportedCharsError", { chars: fit.chars.join(" ") })
    : t("sign.fieldDialogTooLongError");
}

export function SigningFieldInput({ id, field, value, error, inputRef, busy, inlineSize,
  onChange, onNext, onEscape, onBlur }: {
  id: string;
  field: AgreementField;
  value: string;
  error?: string;
  inputRef: Ref<HTMLInputElement>;
  busy: boolean;
  inlineSize?: number;
  onChange: (value: string) => void;
  onNext: () => void;
  onEscape: () => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
}) {
  const errorId = `${id}-error`;
  return <>
    <input
      ref={inputRef}
      id={id}
      type={field.type === "date" ? "date" : "text"}
      className={`hb-input ${inlineSize === undefined ? "hb-sign-sheet-input" : "hb-sign-inline-input"}`}
      placeholder={inlineSize === undefined && field.type !== "date" ? t("sign.typeHere") : undefined}
      style={inlineSize === undefined ? undefined : { fontSize: `${inlineSize}px` }}
      value={value}
      required={field.required}
      readOnly={busy}
      enterKeyHint="next"
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errorId : undefined}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        if (event.repeat) return;
        if (event.key === "Enter") onNext();
        else onEscape();
      }}
    />
    {error ? <p className="hb-error hb-sign-entry-error" id={errorId} role="alert">
      <Icon name="alertCircle" size="sm" /><span>{error}</span>
    </p> : null}
  </>;
}
