"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Dialog } from "@/components/ui/Dialog";
import { t } from "@/i18n";
import { hasDrawingInk, type DrawnAdoptionInput, type DrawingInput } from "@/lib/domain/drawn-signature";
import { HANDWRITING_STYLES, isHandwritingStyle, signatureStyleLabel, type HandwritingStyle, type SignatureStyle } from "@/lib/domain/signature-styles";
import { validatePrintableNameForPdf } from "@/lib/pdf/fit";
import { loadBrowserPdfPreviewFace } from "@/lib/pdf/fonts";
import { loadSignaturePreviewFonts } from "@/lib/pdf/preview-fonts";
import { signatureFontOrder } from "@/lib/pdf/signature-layout";
import { SignaturePad } from "./SignaturePad";
import { TypedSignaturePreview } from "./TypedSignaturePreview";

type Method = "draw" | "type";
const methods = ["draw", "type"] as const;
const drawingInput = (mark?: DrawingInput) => mark && { strokes: mark.strokes, pointerType: mark.pointerType };

export interface AdoptSignatureDialogProps {
  open: boolean;
  onClose: () => void;
  signerName: string;
  signerInitials: string;
  senderName: string;
  senderFirstName: string;
  senderEmail: string;
  /** The public demo: the visitor typed the name themselves, so nothing points at a sender. */
  demo?: boolean;
  busy?: boolean;
  documentFailed?: boolean;
  initialStyle?: SignatureStyle;
  preferType?: boolean;
  needsInitials?: boolean;
  initialDrawing?: DrawnAdoptionInput;
  loadStyles?: () => Promise<HandwritingStyle[]>;
  onConfirm: (style: SignatureStyle) => void;
  onDrawnConfirm?: (drawing: DrawnAdoptionInput) => void;
  error?: string | null;
}

type LoadedStyle = { style: SignatureStyle; fonts: Awaited<ReturnType<typeof loadSignaturePreviewFonts>> };

export function AdoptSignatureDialog({ open, onClose, signerName, signerInitials, senderName, senderFirstName,
  senderEmail, demo = false, busy = false, initialStyle, preferType, needsInitials, initialDrawing, loadStyles, onConfirm,
  onDrawnConfirm, documentFailed, error }: AdoptSignatureDialogProps) {
  const [method, setMethod] = useState<Method>(preferType ? "type" : "draw");
  const [style, setStyle] = useState(initialStyle);
  const [signature, setSignature] = useState(() => drawingInput(initialDrawing?.signature));
  const [initials, setInitials] = useState(() => drawingInput(initialDrawing?.initials));
  const [covered, setCovered] = useState<readonly HandwritingStyle[]>();
  const [loaded, setLoaded] = useState<LoadedStyle>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const tabs = useRef<HTMLDivElement>(null);
  const id = useId();
  const printable = validatePrintableNameForPdf(signerName).ok && validatePrintableNameForPdf(signerInitials).ok;

  const styles = covered ?? [];
  const selectedStyle = style && (!isHandwritingStyle(style) || styles.includes(style)) ? style : styles[0];
  const selectedIndex = selectedStyle ? styles.indexOf(selectedStyle as HandwritingStyle) : -1;
  useEffect(() => {
    if (!open || method !== "type" || covered || !printable) return;
    let active = true;
    void (loadStyles?.() ?? Promise.resolve(HANDWRITING_STYLES))
      .then((result) => { if (active) setCovered(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, method, printable, covered, loadStyles, attempt]);

  useEffect(() => {
    if (!open || method !== "type" || !covered || !selectedStyle || !printable) return;
    let active = true;
    void loadSignaturePreviewFonts(selectedStyle, signerName + signerInitials)
      .then((fonts) => { if (active) setLoaded({ style: selectedStyle, fonts }); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, method, covered, selectedStyle, signerName, signerInitials, printable, attempt]);

  const loadedFonts = loaded && loaded.style === selectedStyle ? loaded.fonts : undefined;
  const readyDrawing = Boolean(signature && hasDrawingInk(signature.strokes) &&
    (!needsInitials || (initials && hasDrawingInk(initials.strokes))));
  const readyTyping = Boolean(loadedFonts && selectedStyle && printable);

  function changeStyle() {
    const index = (selectedIndex + 1) % styles.length;
    setFailed(false);
    setStyle(styles[index]);
    const next = styles[(index + 1) % styles.length];
    if (next && next !== styles[index]) {
      void loadBrowserPdfPreviewFace(signatureFontOrder(next)[0]).catch(() => undefined);
    }
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
    const next = event.key === "Home" ? "draw" : event.key === "End" ? "type" :
      event.key === "ArrowLeft" || event.key === "ArrowRight" ? method === "draw" ? "type" : "draw" : null;
    if (!next) return;
    event.preventDefault();
    setMethod(next);
    tabs.current?.querySelector<HTMLButtonElement>(`[id="${id}-${next}"]`)?.focus();
  }

  return (
    <Dialog open={open} onClose={onClose} title={t("sign.adopt.title")} mobileSheet fullHeightSheet busy={busy}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={busy || documentFailed || (method === "draw" ? !readyDrawing || !onDrawnConfirm : !readyTyping)}
          onClick={() => {
            if (method === "draw" && signature && readyDrawing) {
              onDrawnConfirm?.(initials ? { signature, initials } : { signature });
            } else if (method === "type" && selectedStyle && readyTyping) onConfirm(selectedStyle);
          }}>{t("sign.adopt.confirm")}</Button>
      </>}>
      <div className="hb-adopt-body">
        <div ref={tabs} className="hb-seg hb-seg-fill" role="tablist" aria-label={t("sign.adopt.method")}>
          {methods.map((tab) => <button key={tab} type="button" className="hb-seg-item" role="tab"
            id={`${id}-${tab}`} aria-controls={`${id}-${tab}-panel`} aria-selected={method === tab}
            data-dialog-initial-focus={method === tab ? "" : undefined} tabIndex={method === tab ? 0 : -1}
            disabled={busy} onClick={() => setMethod(tab)} onKeyDown={moveTab}>{t(`sign.adopt.${tab}`)}</button>)}
        </div>
        <div className="hb-adopt-panel" role="tabpanel" id={`${id}-draw-panel`} aria-labelledby={`${id}-draw`}
          hidden={method !== "draw"}>
          <SignaturePad target="signature" value={signature} onChange={setSignature} disabled={busy} />
          {needsInitials ? <SignaturePad target="initials" value={initials} onChange={setInitials} disabled={busy} /> : null}
        </div>
        <div className="hb-adopt-panel" role="tabpanel" id={`${id}-type-panel`} aria-labelledby={`${id}-type`}
          hidden={method !== "type"}>
          {!demo && <p className="hb-help">{t("sign.adopt.description", { senderName, senderEmail, senderFirstName })}</p>}
          {!printable || (covered && !selectedStyle) ? (
            <p className="hb-help" role="status">{demo ? t("demo.adopt.unsupportedName") : t("sign.adopt.unsupportedName", { senderFirstName })}</p>
          ) : failed && !loadedFonts ? (
            <div className="hb-adopt-pad-controls">
              <p className="hb-help" role="status">{t("sign.adopt.stylesFailed")}</p>
              <Button variant="secondary" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>
                {t("sign.adopt.retryStyles")}</Button>
            </div>
          ) : !loadedFonts || !selectedStyle ? (
            <div className="hb-adopt-typed-preview hb-adopt-preview-loading" role="status">{t("sign.adopt.loadingStyles")}</div>
          ) : (
            <TypedSignaturePreview fonts={loadedFonts} style={selectedStyle} name={signerName} initials={signerInitials} />
          )}
          {covered && selectedStyle && printable && (
              <div className="hb-adopt-pad-controls">
                <span className="hb-help" role={loadedFonts ? "status" : undefined}>{selectedIndex < 0 ? t(signatureStyleLabel[selectedStyle]) :
                  t("sign.adopt.stylePosition", { style: t(signatureStyleLabel[selectedStyle]), index: selectedIndex + 1, total: styles.length })}</span>
                <Button variant="secondary" disabled={busy || styles.length === 0 || (styles.length === 1 && selectedIndex === 0)}
                  onClick={changeStyle}>{t("sign.changeStyle")}</Button>
              </div>
          )}
        </div>
        {documentFailed || error ? (
          <p className="hb-error" role="alert">
            <Icon name="alertCircle" size="sm" />
            <span>{documentFailed ? t("sign.documentLoadFailedBody") : error}</span>
          </p>
        ) : null}
        <p className="hb-help hb-adopt-consent">{t("sign.adopt.help")}</p>
      </div>
    </Dialog>
  );
}
