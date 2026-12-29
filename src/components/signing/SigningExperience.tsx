"use client";

import { completionFileHref, completionFileName } from "@/lib/data/completion-files";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent } from "react";
import { flushSync } from "react-dom";
import {
  PdfPageCanvas,
  type PdfLoadStatus,
} from "@/components/pdf/PdfPageCanvas";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { PageLink } from "@/components/ui/PageLink";
import {
  Avatar,
  Banner,
  EmptyState,
  StateTag,
} from "@/components/ui/Primitives";
import {
  formatDateTime,
  joinNames,
  t,
  type TranslationKey,
} from "@/i18n";
import {
  useDataStore,
  useSigningRepository,
  type AgreementField,
  type FieldType,
  type Organization,
  type SignatureStyle,
  type SigningAccess,
  type SigningSession,
} from "@/lib/data";
import type { SigningTurnDetails } from "@/lib/data/types";
import { isFieldValueFilled, isReadOnlySignerField } from "@/lib/domain/rules";
import { signatureStyleLabel } from "@/lib/domain/signature-styles";
import { DRAWN_FIELD_VALUE, type DrawnAdoptionInput } from "@/lib/domain/drawn-signature";
import { computeFieldTextFit, getTextFieldBaseSizePt } from "@/lib/pdf/fit";
import { formatDateFieldValue } from "@/lib/pdf/format";
import {
  A4_PAGE_SIZE_PT,
  pdfRectToViewportRect,
  type PdfPageSize,
} from "@/lib/pdf/geometry";
import type { RenderedPageMetrics } from "@/lib/pdf/viewer";
import type { SigningClosure } from "@/lib/domain/agreement-closure";
import { SignerFooter, SignerFrame } from "./SignerFrame";
import { isSigningTextField, SigningFieldInput, signingTextError, useSigningKeyboardInset, useSigningPhoneLayout } from "./SigningFieldInput";

const AdoptSignatureDialog = dynamic(() => import("./AdoptSignatureDialog").then((module) => module.AdoptSignatureDialog));
const AgreementClosureDialog = dynamic(() => import("@/components/agreements/AgreementClosureDialog")
  .then((module) => module.AgreementClosureDialog));
const CompletionDownloadLinks = dynamic(() => import("@/components/agreements/CompletionDownloadLinks")
  .then((module) => module.CompletionDownloadLinks));
const SignatureStampPreview = dynamic(() => import("@/components/pdf/SignatureStampPreview")
  .then((module) => module.SignatureStampPreview));
const SigningClosedNotice = dynamic(() => import("./SigningClosedNotice").then((module) => module.SigningClosedNotice));
const SigningTurnNotice = dynamic(() => import("./SigningTurnNotice").then((module) => module.SigningTurnNotice));
const DemoDone = dynamic(() => import("./DemoDone").then((module) => module.DemoDone));
import { SigningCompanyDetails, SigningOrganizationMark } from "./SigningOrganization";

const FIELD_LABEL_KEYS: Record<FieldType, TranslationKey> = {
  signature: "editor.fieldType.signature",
  initials: "editor.fieldType.initials",
  full_name: "editor.fieldType.full_name",
  email: "editor.fieldType.email",
  company: "editor.fieldType.company",
  job_title: "editor.fieldType.job_title",
  date_signed: "editor.fieldType.date_signed",
  date: "editor.fieldType.date",
  text: "editor.fieldType.text",
  checkbox: "editor.fieldType.checkbox",
};

const FIELD_ICONS: Record<FieldType, IconName> = {
  signature: "signature",
  initials: "initials",
  full_name: "user",
  email: "mail",
  company: "building",
  job_title: "briefcase",
  date_signed: "dateSigned",
  date: "calendar",
  text: "textField",
  checkbox: "checkbox",
};

function sortFieldsReadingOrder(
  fields: readonly AgreementField[]
): AgreementField[] {
  return [...fields].sort((a, b) => {
    if (a.rect.page !== b.rect.page) return a.rect.page - b.rect.page;
    // Bottom-left origin: larger y sits higher on the page.
    if (Math.abs(a.rect.y - b.rect.y) > 4) return b.rect.y - a.rect.y;
    return a.rect.x - b.rect.x;
  });
}

function signingFieldLabel(field: AgreementField) {
  return (isSigningTextField(field.type) && field.label?.trim()) || t(FIELD_LABEL_KEYS[field.type]);
}

function nextRequiredField(fields: readonly AgreementField[]) {
  return sortFieldsReadingOrder(fields).find((field) =>
    field.required && !isReadOnlySignerField(field.type) && !isFieldValueFilled(field));
}

type TextEdit = { field: AgreementField; value: string; error?: string };
type EditDestination = "advance" | "blur" | "close" | { field: AgreementField; toggle: boolean };

function formatDisplayFieldValue(field: AgreementField): string {
  if (field.value === DRAWN_FIELD_VALUE) return t("sign.adopt.drawnMark");
  if (
    (field.type === "date_signed" || field.type === "date") &&
    typeof field.value === "string"
  ) {
    return formatDateFieldValue(field.value);
  }
  if (field.type === "checkbox") {
    return field.value === true
      ? t("sign.checkboxChecked")
      : t("sign.checkboxUnchecked");
  }
  return typeof field.value === "string" ? field.value : "";
}

function triggerPdfDownload(bytes: Uint8Array, fileName: string) {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface SigningExperienceProps {
  access: SigningAccess;
  initialSession?: SigningSession;
  demo?: boolean;
}

function DemoRibbon() {
  return <p className="hb-sample-ribbon">
    <span className="hb-tag hb-tag-dashed">{t("demo.label")}</span>
    <span>{t("demo.ribbon")}</span>
  </p>;
}

function withFieldValue(session: SigningSession, fieldId: string, value: string | boolean | undefined, revision = session.revision) {
  return {
    ...session, revision,
    myFields: session.myFields.map((field) => field.id === fieldId ? { ...field, value } : field),
  };
}

export function SigningExperience({ access, initialSession, demo = false }: SigningExperienceProps) {
  const store = useDataStore();
  const signingRepo = useSigningRepository();

  const accessKind = access.kind;
  const accessTarget =
    access.kind === "token" ? access.token : access.agreementId;
  const stableAccess = useMemo<SigningAccess>(
    () =>
      accessKind === "token"
        ? { kind: "token", token: accessTarget }
        : { kind: "member", agreementId: accessTarget },
    [accessKind, accessTarget]
  );
  const loadTypingStyles = useCallback(() => signingRepo.getTypingStyles!(stableAccess), [signingRepo, stableAccess]);

  const [lookupStatus, setLookupStatus] = useState<
    "loading" | "active" | "completed" | "closed" | "not-found" | "waiting-turn"
  >(initialSession ? "active" : "loading");
  const [completedInfo, setCompletedInfo] = useState<{
    agreementTitle: string;
    organization: Organization;
    completedAt?: string;
  } | null>(null);
  const [session, setSession] = useState<SigningSession | null>(initialSession ?? null);
  const [turnNotice, setTurnNotice] = useState<SigningTurnDetails | null>(null);
  const [closure, setClosure] = useState<SigningClosure>();
  const [declineOpen, setDeclineOpen] = useState(false);
  const [showRestoredBanner, setShowRestoredBanner] = useState(Boolean(initialSession?.restoredDraftFields));
  const opened = useRef<Promise<void> | null>(null);

  const [canvasStatuses, setCanvasStatuses] = useState<
    Record<number, PdfLoadStatus>
  >({});
  const [forcedPages, setForcedPages] = useState<Set<number>>(() => new Set());

  const [agreed, setAgreed] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"action" | "finish" | null>(null);
  const busy = pendingAction !== null;

  const [activeFieldId, setActiveFieldId] = useState<string | null>(null);
  const [checkboxFocus, setCheckboxFocus] = useState<{ fieldId: string } | null>(null);
  const [adoptOpen, setAdoptOpen] = useState(false);
  const [editing, setEditing] = useState<TextEdit | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const phone = useSigningPhoneLayout();
  const phoneSheet = phone && editing !== null;
  const viewport = useSigningKeyboardInset(phoneSheet);

  const [pageMetrics, setPageMetrics] = useState<
    Record<number, { size: PdfPageSize; scale: number }>
  >({});

  const fieldCardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const textBoxRefs = useRef<Map<string, HTMLElement>>(new Map());
  const pageSectionRefs = useRef<Map<number, HTMLElement>>(new Map());
  const sessionRef = useRef<SigningSession | null>(null);
  const pdfStatusRef = useRef<PdfLoadStatus>("loading");
  const pendingActivateRef = useRef<AgreementField | null>(null);
  const activateReadyFieldRef = useRef<(field: AgreementField) => void>(() => {});
  const editorInput = useRef<HTMLInputElement>(null);
  const bottomBar = useRef<HTMLDivElement>(null);
  const editorWrite = useRef<Promise<SigningSession | null> | null>(null);
  const editDestinationVersion = useRef(0);
  const restoreFocus = useRef<{ fieldId: string } | { primary: true } | null>(null);
  const editorId = useId();
  const editorLabelId = `${editorId}-label`;
  const editingId = editing?.field.id;
  const editingPage = editing?.field.rect.page;

  useLayoutEffect(() => {
    if (editingId) {
      const input = editorInput.current;
      if (input && !phone) {
        const box = input.getBoundingClientRect();
        const bottom = bottomBar.current?.getBoundingClientRect().top ?? window.innerHeight;
        if (box.top < 0 || box.bottom > bottom) input.scrollIntoView?.({ block: "center", behavior: "instant" });
      }
      input?.focus({ preventScroll: true });
    } else if (restoreFocus.current) {
      const target = restoreFocus.current;
      const control = "primary" in target ? bottomBar.current?.querySelector<HTMLButtonElement>(".hb-btn-primary")
        : phone ? fieldCardRefs.current.get(target.fieldId)?.querySelector<HTMLButtonElement>(".hb-fbox")
        : textBoxRefs.current.get(target.fieldId);
      if (phone && "fieldId" in target) control?.scrollIntoView?.({ block: "center", behavior: "instant" });
      control?.focus({ preventScroll: true });
      restoreFocus.current = null;
    }
  }, [editingId, phone]);

  useLayoutEffect(() => {
    if (!phoneSheet || !editingId || !editingPage || !pageMetrics[editingPage]) return;
    // Measure after the lists collapse and the PDF has its real scale. The
    // visual viewport may also pan when the keyboard opens on a phone.
    const field = textBoxRefs.current.get(editingId);
    const sheet = bottomBar.current;
    if (!field || !sheet) return;
    const center = () => {
      const box = field.getBoundingClientRect();
      const top = (box.top + box.bottom - sheet.getBoundingClientRect().top - viewport.top) / 2;
      if (Math.abs(top) >= 1) window.scrollBy({ top, behavior: "instant" });
    };
    center();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(center);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [editingId, editingPage, pageMetrics, phoneSheet, viewport]);

  const consentHeadingId = useId();
  const consentHelpId = useId();
  const demoConsentId = useId();
  const consentErrorId = useId();

  useEffect(() => {
    if (initialSession) return;
    let active = true;

    async function load() {
      const lookup = await signingRepo.getSession(stableAccess);
      if (!active) return;
      setActionError(null);
      setCanvasStatuses({});
      setForcedPages(new Set());
      pendingActivateRef.current = null;

      if (lookup.state === "closed") {
        setClosure(lookup.closure);
        setSession(null);
        setLookupStatus("closed");
        return;
      }

      if (lookup.state === "waiting-turn") {
        setSession(null);
        setTurnNotice(lookup);
        setLookupStatus("waiting-turn");
        return;
      }

      if (lookup.state === "not-found") {
        setSession(null);
        setCompletedInfo(null);
        setShowRestoredBanner(false);
        setLookupStatus("not-found");
        return;
      }

      if (lookup.state === "completed") {
        setSession(null);
        setCompletedInfo({
          agreementTitle: lookup.agreementTitle,
          organization: lookup.organization,
          completedAt: lookup.completedAt,
        });
        setShowRestoredBanner(false);
        setLookupStatus("completed");
        return;
      }

      setCompletedInfo(null);
      setSession(lookup.session);
      setShowRestoredBanner(Boolean(lookup.session.restoredDraftFields));
      setLookupStatus("active");
    }
    void load().catch(() => {
      if (!active) return;
      setSession(null);
      setLookupStatus("not-found");
    });
    return () => {
      active = false;
    };
  }, [initialSession, stableAccess, signingRepo]);

  const recordOpened = useCallback(() => {
    if (!initialSession || initialSession.signer.openedAt || !signingRepo.recordOpened) return;
    opened.current ??= signingRepo.recordOpened(stableAccess).catch((error: unknown) => {
      opened.current = null;
      throw error;
    });
    return opened.current;
  }, [initialSession, signingRepo, stableAccess]);

  useEffect(() => {
    // Record a browser visit after hydration so link scanners do not create evidence.
    void recordOpened()?.catch(() => undefined);
  }, [recordOpened]);

  // Single shared PDF.js document instance per signing view (no per-page byte copies).
  // Kept stable across Finish in the same browser session so the finishing signer can
  // still download the signed PDF from the Done screen even after their token expires.
  const sharedDocKey = session
    ? `${accessKind}:${accessTarget}:${session.agreement.document.id}`
    : null;
  const pdf = useSharedPdfDocument(sharedDocKey, () =>
    signingRepo.getDocumentBytes(stableAccess)
  );

  const handlePageRendered = useCallback((metrics: RenderedPageMetrics) => {
    setPageMetrics((prev) => {
      const existing = prev[metrics.pageNumber];
      if (
        existing &&
        existing.size.width === metrics.widthPt &&
        existing.size.height === metrics.heightPt &&
        existing.scale === metrics.scale
      ) {
        return prev;
      }
      return {
        ...prev,
        [metrics.pageNumber]: {
          size: { width: metrics.widthPt, height: metrics.heightPt },
          scale: metrics.scale,
        },
      };
    });
  }, []);

  const handlePageStatusChange = useCallback(
    (pageNum: number, status: PdfLoadStatus) => {
      setCanvasStatuses((prev) =>
        prev[pageNum] === status ? prev : { ...prev, [pageNum]: status }
      );
      if (status === "error") {
        pendingActivateRef.current = null;
        return;
      }
      if (
        status === "ready" &&
        pendingActivateRef.current &&
        pendingActivateRef.current.rect.page === pageNum &&
        pdfStatusRef.current === "ready" &&
        sessionRef.current
      ) {
        const pendingField = pendingActivateRef.current;
        pendingActivateRef.current = null;
        activateReadyFieldRef.current(pendingField);
      }
    },
    []
  );

  const canvasValues = Object.values(canvasStatuses);
  const documentFailed =
    pdf.status === "error" || canvasValues.includes("error");

  const isPageReady = useCallback(
    (pageNum: number) =>
      pdf.status === "ready" &&
      !documentFailed &&
      canvasStatuses[pageNum] === "ready",
    [pdf.status, documentFailed, canvasStatuses]
  );

  const firstPageReady = isPageReady(1);

  async function handleDownloadPdf(includeStamps: boolean) {
    if (!session) return;
    setPendingAction("action");
    setDownloadError(null);
    try {
      if (includeStamps && !store.isSampleData) {
        if (!session.downloadUrl) throw new Error(t("b3.completionFailed"));
        const response = await fetch(completionFileHref(session.downloadUrl, "signed"), { cache: "no-store" });
        if (!response.ok) throw new Error(t("b3.completionFailed"));
        const bytes = new Uint8Array(await response.arrayBuffer());
        const name = session.hasCertificate ? completionFileName(session.agreement.title, session.agreement.code, "signed")
          : session.agreement.document.fileName.replace(/\.pdf$/i, "") + "_signed.pdf";
        triggerPdfDownload(bytes, name);
        return;
      }
      const raw =
        pdf.bytes ?? (await signingRepo.getDocumentBytes(stableAccess));
      if (!raw) {
        throw new Error(t("sign.documentLoadFailedBody"));
      }
      const isSigned = session.signer.status === "signed";
      // Downloads always include strictly committed values — never peer unfinished drafts.
      const committedFields = isSigned
        ? [...session.otherCommittedFields, ...session.myFields]
        : [...session.otherCommittedFields];
      const stampSigners = session.agreement.signers.map((s) => ({
        id: s.id,
        drawnAdoption: session.sampleCommittedDrawings?.[s.id],
        adoptedStyle:
          s.id === session.signer.id && isSigned
            ? session.signer.adoptedStyle
            : s.adoptedStyle,
      }));
      const bytes = includeStamps
        ? await (await import("@/lib/pdf/stamp")).stampAgreementPdf(raw, {
            code: session.agreement.code,
            signers: stampSigners,
            fields: committedFields,
          })
        : raw;
      const baseName = session.agreement.document.fileName.replace(
        /\.pdf$/i,
        ""
      );
      const outName = includeStamps
        ? `${baseName}_signed.pdf`
        : session.agreement.document.fileName;
      triggerPdfDownload(bytes, outName);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : t("pdf.loadError")
      );
    } finally {
      setPendingAction(null);
    }
  }

  async function handleConsentContinue() {
    if (!firstPageReady) return;
    if (!agreed) {
      setConsentError(t("sign.consent.agreeRequired"));
      return;
    }
    setConsentError(null);
    setActionError(null);
    setPendingAction("action");
    try {
      await recordOpened();
      const updated = await signingRepo.recordConsent(stableAccess);
      setCanvasStatuses({});
      setSession(updated);
    } catch (err) {
      setConsentError(
        err instanceof Error ? err.message : t("sign.documentLoadFailedBody")
      );
    } finally {
      setPendingAction(null);
    }
  }

  function scrollToPageAndForceRender(pageNum: number, scroll = true) {
    setForcedPages((prev) => {
      if (prev.has(pageNum)) return prev;
      const next = new Set(prev);
      next.add(pageNum);
      return next;
    });
    if (!scroll) return;
    const section = pageSectionRefs.current.get(pageNum);
    if (section && typeof section.scrollIntoView === "function") {
      section.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function activateReadyField(field: AgreementField) {
    if (field.type === "signature" || field.type === "initials") {
      setActionError(null);
      setAdoptOpen(true);
      return;
    }

    if (field.type === "checkbox") {
      setCheckboxFocus({ fieldId: field.id });
      return;
    }

    if (isSigningTextField(field.type)) {
      setActionError(null);
      setEditing({ field, value: typeof field.value === "string" ? field.value : "" });
    }
  }

  useEffect(() => {
    sessionRef.current = session;
    pdfStatusRef.current = pdf.status;
    activateReadyFieldRef.current = activateReadyField;
  });

  useEffect(() => {
    if (!checkboxFocus) return;
    const checkbox = fieldCardRefs.current.get(checkboxFocus.fieldId)?.querySelector<HTMLButtonElement>(".hb-fbox");
    checkbox?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    checkbox?.focus({ preventScroll: true });
  }, [checkboxFocus]);

  function focusAndActivateField(field: AgreementField, keepPhoneEditor = false) {
    if (demo && field.type === "signature") {
      const name = session?.myFields.find((entry) => entry.type === "text" && !isFieldValueFilled(entry));
      if (name) field = name;
    }
    if (isReadOnlySignerField(field.type)) {
      return;
    }

    setActiveFieldId(field.id);
    // The sheet positions its own field after layout. Scrolling here would
    // use the old list heights and move the document twice.
    if (field.type !== "checkbox" && !phoneSheet && !(phone && isSigningTextField(field.type))) {
      const cardEl = textBoxRefs.current.get(field.id) ?? fieldCardRefs.current.get(field.id);
      if (cardEl && typeof cardEl.scrollIntoView === "function") {
        cardEl.scrollIntoView({ behavior: phone ? "instant" : "smooth", block: "center" });
      } else {
        scrollToPageAndForceRender(field.rect.page);
      }
    }

    // Ensure lazy target page starts rendering, and refuse activating a field
    // until its own PDF page has actually rendered. Once rendered, open it automatically.
    if (!isPageReady(field.rect.page)) {
      if (keepPhoneEditor && isSigningTextField(field.type)) {
        pendingActivateRef.current = null;
        scrollToPageAndForceRender(field.rect.page, false);
        activateReadyField(field);
        return;
      }
      pendingActivateRef.current = field;
      scrollToPageAndForceRender(field.rect.page);
      return;
    }

    pendingActivateRef.current = null;
    return activateReadyField(field);
  }

  function interactWithField(field: AgreementField, toggle = true) {
    if (editing) {
      if (editing.field.id === field.id) editorInput.current?.focus({ preventScroll: true });
      else void leaveEditor({ field, toggle });
      return;
    }
    if (!session || busy) return;
    if (toggle && field.type === "checkbox") {
      void handleToggleCheckbox(field, session);
    } else if (phone && (isSigningTextField(field.type) || (demo && field.type === "signature"))) {
      // Commit the sheet and focus its input before the tap handler returns.
      flushSync(() => focusAndActivateField(field));
    } else {
      focusAndActivateField(field);
    }
  }

  async function saveField(current: SigningSession, field: AgreementField, value: string | boolean) {
    setSession(withFieldValue(current, field.id, value));
    try {
      const saved = await signingRepo.saveFieldValue(stableAccess, field.id, value, current.revision);
      if (demo && field.type === "text") {
        const lookup = await signingRepo.getSession(stableAccess);
        if (lookup.state === "active") {
          setSession(lookup.session);
          return lookup.session;
        }
      }
      const updated = withFieldValue(current, saved.fieldId, saved.value, saved.revision);
      setSession(updated);
      return updated;
    } catch (error) {
      setSession(current);
      throw error;
    }
  }

  async function handleToggleCheckbox(field: AgreementField, current: SigningSession) {
    if (!isPageReady(field.rect.page)) return;
    setPendingAction("action");
    setActionError(null);
    try {
      await saveField(current, field, field.value !== true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("pdf.loadError"));
    } finally {
      setPendingAction(null);
    }
  }

  async function handleAdoptConfirmed(adoption: SignatureStyle | DrawnAdoptionInput) {
    if (pdf.status !== "ready" || documentFailed) return;
    setPendingAction("action");
    setActionError(null);
    try {
      const updated = typeof adoption === "string" ? await signingRepo.adoptSignature(stableAccess, adoption, session?.revision)
        : await signingRepo.adoptDrawnSignature!(stableAccess, adoption, session?.revision ?? 0);
      setSession(updated);
      setAdoptOpen(false);
      setActiveFieldId(nextRequiredField(updated.myFields)?.id ?? null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("pdf.loadError"));
    } finally {
      setPendingAction(null);
    }
  }

  async function persistEditor(edit: TextEdit, requireValue: boolean) {
    if (editorWrite.current) return editorWrite.current;
    if (!session || busy || !isPageReady(edit.field.rect.page)) return null;
    const value = edit.value.trim();
    const savedValue = session.myFields.find(({ id }) => id === edit.field.id)?.value ?? "";
    const error = editorInput.current?.validity.badInput ? t("b3.invalidField") :
      (requireValue || value !== savedValue) ? signingTextError(edit.field, signingFieldLabel(edit.field), value) : null;
    if (error) {
      setEditing({ ...edit, error });
      return null;
    }
    if (value === savedValue) return session;
    setPendingAction("action");
    const write = saveField(session, edit.field, value).catch((err: unknown) => {
      setEditing({ ...edit, error: err instanceof Error ? err.message : t("pdf.loadError") });
      return null;
    }).finally(() => {
      editorWrite.current = null;
      setPendingAction(null);
    });
    editorWrite.current = write;
    return write;
  }

  async function leaveEditor(destination: EditDestination) {
    if (!editing) return;
    const version = ++editDestinationVersion.current;
    const updated = await persistEditor(editing, destination === "advance");
    if (!updated || version !== editDestinationVersion.current) return;
    if (destination === "blur" || destination === "close") {
      if (destination === "close" || (phone && document.activeElement === document.body)) {
        restoreFocus.current = { fieldId: editing.field.id };
      }
      setEditing(null);
      return;
    }

    const target = destination === "advance" ? nextRequiredField(updated.myFields) : destination.field;
    const keepPhoneEditor = phone && target !== undefined && isSigningTextField(target.type);
    if (!keepPhoneEditor) setEditing(null);
    if (!target) {
      setActiveFieldId(null);
      restoreFocus.current = { primary: true };
    } else if (typeof destination === "object" && destination.toggle && target.type === "checkbox") {
      void handleToggleCheckbox(target, updated);
    } else {
      if (phone && (target.type === "signature" || target.type === "initials")) {
        restoreFocus.current = { fieldId: target.id };
      }
      focusAndActivateField(target, keepPhoneEditor);
    }
  }

  function cancelEditor() {
    if (!editing || editorWrite.current) return;
    ++editDestinationVersion.current;
    restoreFocus.current = { fieldId: editing.field.id };
    setEditing(null);
  }

  function handleEditorBlur(event: FocusEvent<HTMLElement>) {
    if (bottomBar.current?.contains(event.relatedTarget) && phoneSheet) return;
    void leaveEditor("blur");
  }

  async function handleFinish(canFinishNow: boolean) {
    if (!canFinishNow) return;
    setPendingAction("finish");
    setActionError(null);
    try {
      const updated = await signingRepo.completeSigning(stableAccess, session?.revision);
      setSession(updated);
      setShowRestoredBanner(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("pdf.loadError"));
    } finally {
      setPendingAction(null);
    }
  }

  if (lookupStatus === "loading") {
    return (
      <div className="hb-sign-shell">
        <header className="hb-appbar">
          <span className="hb-product">
            <Icon name="brand" />
            <span>{t("app.name")}</span>
          </span>
        </header>
        {demo && <DemoRibbon />}
      </div>
    );
  }

  if (lookupStatus === "closed") return <SigningClosedNotice closure={closure} />;
  if (lookupStatus === "waiting-turn" && turnNotice) {
    return <SigningTurnNotice {...turnNotice} member={accessKind === "member"} />;
  }

  // Completed sample link preview.
  if (lookupStatus === "completed" && completedInfo) {
    const { organization, agreementTitle } = completedInfo;
    return (
      <div className="hb-sign-shell">
        <header className="hb-appbar">
          <SigningOrganizationMark organization={organization} fallbackName={organization.name} />
          <span className="hb-appbar-title">
            <span className="hb-appbar-doc">{agreementTitle}</span>
            <span className="hb-meta">{organization.name}</span>
            <SigningCompanyDetails organization={organization} />
          </span>
          {store.isSampleData ? (
            <span className="hb-tag">{t("app.sampleDataTag")}</span>
          ) : null}
        </header>
        <main className="hb-done">
          <span className="hb-sign-status-icon" aria-hidden="true">
            <Icon name="check" size="lg" />
          </span>
          <h1 className="hb-h1">{t("sign.completedLinkTitle")}</h1>
          <p className="hb-sub">{t("sign.completedLinkBody")}</p>
          <SignerFooter />
        </main>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="hb-sign-shell">
        <header className="hb-appbar">
          <PageLink href="/" className="hb-product">
            <Icon name="brand" />
            <span>{t("app.name")}</span>
          </PageLink>
          <div className="hb-topbar-end">
            {store.isSampleData ? (
              <span className="hb-tag">{t("app.sampleDataTag")}</span>
            ) : null}
          </div>
        </header>
        <main className="hb-sign-body">
          <EmptyState
            icon="alertCircle"
            title={t("sign.notFoundTitle")}
            body={t("sign.notFoundBody")}
            action={
              <ButtonLink href="/agreements" variant="primary">
                {t("sign.backToAgreements")}
              </ButtonLink>
            }
          />
        </main>
        <SignerFooter />
      </div>
    );
  }

  const { agreement, organization, signer } = session;
  const outsideHelp = !demo && accessKind === "token" && !signer.isOrgMember
    ? <p className="hb-meta">{t("sign.outsideHelp", { senderName: agreement.senderName })}</p>
    : null;

  const signerMap = new Map(agreement.signers.map((s) => [s.id, s]));
  const signerPosition = agreement.signers.findIndex(({ id }) => id === signer.id);
  const nextSigner = agreement.signInOrder ? agreement.signers[signerPosition + 1] : undefined;
  const myFields = sortFieldsReadingOrder(session.myFields);
  const manualRequiredFields = myFields.filter(
    (f) => f.required && f.type !== "date_signed"
  );
  const doneCount = manualRequiredFields.filter(isFieldValueFilled).length;
  const totalCount = manualRequiredFields.length;
  const remainingFields = manualRequiredFields.filter(
    (f) => !isFieldValueFilled(f) && !isReadOnlySignerField(f.type)
  );
  const allRequiredDone = remainingFields.length === 0;
  const canFinish = firstPageReady && allRequiredDone;

  const highlightedField =
    remainingFields.find((f) => f.id === activeFieldId) ??
    remainingFields[0] ??
    null;
  // A deferred render would lose the user gesture needed to open the keyboard.
  const phoneTextPage = phone && !editing && highlightedField && isSigningTextField(highlightedField.type)
    ? highlightedField.rect.page : undefined;
  const nextFieldPosition = highlightedField
    ? manualRequiredFields.findIndex((f) => f.id === highlightedField.id) + 1
    : totalCount;
  const signingActionLabel = highlightedField
    ? t("sign.nextFieldButton", { current: nextFieldPosition, total: totalCount })
    : t(editing ? "sign.fieldNext" : pendingAction === "finish" ? "sign.finishingButton" : "sign.finishButton");
  const editorLabel = editing ? t(editing.field.required ? "sign.fieldRequiredLabel" : "sign.fieldOptionalLabel", {
    label: signingFieldLabel(editing.field),
  }) : "";
  const keyboardStyle = phoneSheet ? { "--hb-sign-keyboard-inset": `${viewport.inset}px` } as CSSProperties : undefined;
  const fieldInputProps = editing ? {
    id: editorId, field: editing.field, value: editing.value, error: editing.error, busy, inputRef: editorInput,
    onChange: (value: string) => setEditing((current) => current && { ...current, value, error: undefined }),
    onNext: () => void leaveEditor("advance"), onEscape: cancelEditor,
  } : null;

  const isDone = signer.status === "signed";
  const canDownloadFromMenu = !isDone || store.isSampleData ||
    (agreement.status === "completed" && Boolean(session.downloadUrl));
  const needsConsent = !isDone && !signer.consentedAt;

  const pageNumbers = Array.from(
    { length: Math.max(1, agreement.document.pageCount) },
    (_, i) => i + 1
  );

  const pageCountLabel =
    agreement.document.pageCount === 1
      ? t("common.pageOne")
      : t("common.pageMany", { count: agreement.document.pageCount });

  return (
    <SignerFrame
      title={agreement.title}
      senderName={agreement.senderName}
      organization={organization}
      sampleData={store.isSampleData && !demo}
      showTools={!demo}
      decline={!isDone && !busy && signingRepo.decline ? () => setDeclineOpen(true) : undefined}
      downloadPdf={canDownloadFromMenu ? {
        disabled: pdf.status !== "ready",
        run: () => void handleDownloadPdf(isDone),
      } : undefined}
    >
      {/* Practice sample ribbon */}
      {demo ? <DemoRibbon /> : agreement.isSample ? (
        <p className="hb-sample-ribbon">
          <span className="hb-tag hb-tag-dashed">{t("sign.sampleTag")}</span>
          <span>{t("sign.sampleRibbon")}</span>
        </p>
      ) : null}

      {/* STATE 1: Agree to sign electronically (scr-sign-consent / scr-first-sign-consent) */}
      {needsConsent ? (
        <>
          <div className="hb-sign-subbar">
            <span>{pageCountLabel}</span>
          </div>

          <main className="hb-sign-stage">
            <section
              className="hb-sheet"
              aria-labelledby={consentHeadingId}
            >
              <div className="hb-sheet-head">
                <h1 className="hb-h2" id={consentHeadingId}>
                  {t("sign.consent.heading")}
                </h1>
              </div>

              {documentFailed ? (
                <Banner tone="bad" title={t("sign.documentLoadFailedTitle")}>
                  {t("sign.documentLoadFailedBody")}
                </Banner>
              ) : null}

              <p>{t("sign.consent.body")}</p>
              {demo && <p className="hb-meta" id={demoConsentId}>{t("demo.consentNotice")}</p>}
              {outsideHelp}
              {agreement.signInOrder && (
                <p className="hb-meta">
                  {t("order.email.position", { position: signerPosition + 1, total: agreement.signers.length })}
                  {nextSigner ? ` · ${t("order.signsNext", { name: nextSigner.name })}` : ""}
                </p>
              )}

              <details className="hb-details">
                <summary>
                  <span>{t("sign.consent.detailsSummary")}</span>
                  <Icon name="chevronDown" />
                </summary>
                <div className="hb-details-body">
                  <ul className="hb-bullets">
                    <li>{t("sign.consent.bullet1")}</li>
                    <li>{t("sign.consent.bullet2")}</li>
                    <li>{t("sign.consent.bullet3")}</li>
                  </ul>
                </div>
              </details>

              <p id={consentHelpId}>{t("sign.consent.beforeContinue")}</p>
              <label className="hb-check">
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={!firstPageReady}
                  onChange={(event) => {
                    setAgreed(event.target.checked);
                    if (event.target.checked) setConsentError(null);
                  }}
                  aria-invalid={consentError ? "true" : undefined}
                  aria-describedby={[demo && demoConsentId, consentHelpId, consentError && consentErrorId].filter(Boolean).join(" ")}
                />
                <span className="hb-check-text">
                  <span>{t("sign.consent.agreeCheckbox")}</span>
                </span>
              </label>

              {!firstPageReady && !documentFailed ? (
                <p className="hb-meta">{t("sign.documentLoadingWait")}</p>
              ) : null}

              {consentError ? (
                <p className="hb-error" id={consentErrorId} role="alert">
                  <Icon name="alertCircle" size="sm" />
                  <span>{consentError}</span>
                </p>
              ) : null}

              <Button
                variant="primary"
                block
                disabled={busy || !firstPageReady}
                onClick={() => void handleConsentContinue()}
              >
                {t("sign.consent.continue")}
              </Button>
            </section>

            <div className="hb-sign-dim" aria-hidden="true">
              <div className="hb-pdf-stage">
                <div className="hb-pdf-page-box">
                  <PdfPageCanvas
                    pdfDoc={pdf.doc}
                    docStatus={pdf.status}
                    docError={
                      pdf.status === "error"
                        ? t("sign.documentLoadFailedBody")
                        : null
                    }
                    pageNumber={1}
                    fitWidth="fill"
                    lazy={false}
                    onStatusChange={(status) =>
                      handlePageStatusChange(1, status)
                    }
                  />
                </div>
              </div>
            </div>
          </main>
          <SignerFooter newTab />
        </>
      ) : null}

      {/* STATE 2: Fill and sign (scr-sign-fields / scr-first-sign-fields) */}
      {!needsConsent && !isDone ? (
        <>
          <div className="hb-sign-subbar">
            <span>
              <span className="hb-strong">
                {t("sign.progressDone", { done: doneCount, total: totalCount })}
              </span>
            </span>
            {totalCount > 0 ? (
              <span className="hb-sign-meter" aria-hidden="true">
                {manualRequiredFields.map((field) => (
                  <i
                    key={field.id}
                    className={
                      isFieldValueFilled(field)
                        ? "hb-sign-meter-seg hb-sign-meter-on"
                        : "hb-sign-meter-seg"
                    }
                  />
                ))}
              </span>
            ) : (
              <span className="hb-meta">{pageCountLabel}</span>
            )}
          </div>

          <main className={`hb-sign-body${phoneSheet ? " hb-sign-sheet-open" : ""}`} style={keyboardStyle}>
            {outsideHelp}
            {documentFailed ? (
              <Banner tone="bad" title={t("sign.documentLoadFailedTitle")}>
                {t("sign.documentLoadFailedBody")}
              </Banner>
            ) : null}

            {showRestoredBanner ? (
              <Banner icon="refresh" title={t("sign.restoredTitle")}>
                {highlightedField
                  ? t("sign.restoredBody", {
                      done: doneCount,
                      total: totalCount,
                      nextField: signingFieldLabel(highlightedField),
                    })
                  : t("sign.restoredAllDone", {
                      done: doneCount,
                      total: totalCount,
                    })}
              </Banner>
            ) : null}

            {session.signerSavedStyle ? (
              <div className="hb-row">
                <span className="hb-meta">{t(signer.adoptedStyle ? "sign.savedStyleNotice" : "sign.savedStyleLabel", {
                  style: t(signatureStyleLabel[signer.adoptedStyle ?? session.signerSavedStyle]),
                })}</span>
                <Button variant="secondary" disabled={busy || pdf.status !== "ready"}
                  onClick={() => setAdoptOpen(true)}>{t("sign.changeStyle")}</Button>
              </div>
            ) : null}

            {actionError && !adoptOpen ? <Banner tone="bad">{actionError}</Banner> : null}

            {downloadError ? (
              <Banner tone="bad">{downloadError}</Banner>
            ) : null}

            {pageNumbers.map((pageNum) => {
              const pageInfo = pageMetrics[pageNum] ?? {
                size: A4_PAGE_SIZE_PT,
                scale: 1,
              };
              const pageReady = isPageReady(pageNum);
              const myPageFields = myFields.filter(
                (f) => f.rect.page === pageNum
              );
              const otherSignedPageFields =
                session.otherCommittedFields.filter(
                  (f) => f.rect.page === pageNum
                );
              const isLastPage = pageNum === agreement.document.pageCount;
              const otherSigners = agreement.signers.filter(
                (s) => s.id !== signer.id
              );

              return (
                <section
                  key={pageNum}
                  className="hb-sign-page-card"
                  ref={(el) => {
                    if (el) {
                      pageSectionRefs.current.set(pageNum, el);
                    } else {
                      pageSectionRefs.current.delete(pageNum);
                    }
                  }}
                  aria-label={t("pdf.pageOfTotal", {
                    page: pageNum,
                    total: agreement.document.pageCount,
                  })}
                >
                  <div className="hb-sign-page-head">
                    <span>{agreement.title}</span>
                    <span className="hb-token">
                      {t("pdf.pageOfTotal", {
                        page: pageNum,
                        total: agreement.document.pageCount,
                      })}
                    </span>
                  </div>

                  <div className="hb-pdf-stage">
                    <div
                      className="hb-pdf-page-box"
                      style={
                        {
                          "--hb-pdf-scale": String(pageInfo.scale),
                        } as React.CSSProperties
                      }
                    >
                      <PdfPageCanvas
                        pdfDoc={pdf.doc}
                        docStatus={pdf.status}
                        docError={
                          pdf.status === "error"
                            ? t("sign.documentLoadFailedBody")
                            : null
                        }
                        pageNumber={pageNum}
                        fitWidth="fill"
                        lazy={pageNum > 1}
                        forceRender={forcedPages.has(pageNum) || phoneTextPage === pageNum || (phoneSheet && editingPage === pageNum)}
                        onPageRendered={handlePageRendered}
                        onStatusChange={(status) =>
                          handlePageStatusChange(pageNum, status)
                        }
                      />

                      <div className="hb-pdf-overlay">
                        {/* Other signers' ALREADY COMMITTED fields only */}
                        {otherSignedPageFields.map((field) => {
                          const owner = signerMap.get(field.signerId);
                          const vp = pdfRectToViewportRect(
                            field.rect,
                            pageInfo.size,
                            pageInfo.scale
                          );
                          const displayText = formatDisplayFieldValue(field);
                          const fit =
                            field.type !== "signature" &&
                            field.type !== "initials" &&
                            field.type !== "checkbox"
                              ? computeFieldTextFit(field, displayText)
                              : null;

                          return (
                            <div
                              key={field.id}
                              aria-hidden="true"
                              className="hb-placed-field hb-placed-field-readonly"
                              data-signer={
                                owner ? String(owner.colorSlot) : "1"
                              }
                              style={{
                                left: `${vp.left}px`,
                                top: `${vp.top}px`,
                                width: `${vp.width}px`,
                                height: `${vp.height}px`,
                              }}
                            >
                              {field.type === "signature" ||
                              field.type === "initials" ? (
                                <SignatureStampPreview rect={field.rect} type={field.type}
                                  strokes={field.committedStrokes}
                                  style={owner?.adoptedStyle} text={displayText}
                                  mark={demo ? t("demo.pdf.signature") : t("pdf.auditMark", { code: agreement.code })} />
                              ) : (
                                <span
                                  style={
                                    fit
                                      ? {
                                          fontSize: `${(fit.fontSizePt * pageInfo.scale).toFixed(2)}px`,
                                        }
                                      : undefined
                                  }
                                >
                                  {displayText}
                                </span>
                              )}
                            </div>
                          );
                        })}

                        {/* Current signer's fields positioned on the real PDF page */}
                        {myPageFields.map((field) => {
                          const vp = pdfRectToViewportRect(
                            field.rect,
                            pageInfo.size,
                            pageInfo.scale
                          );
                          const done = isFieldValueFilled(field);
                          const isEditing = editingId === field.id;
                          const isCurrent = phoneSheet ? isEditing : highlightedField?.id === field.id || isEditing;
                          const isReadOnly = isReadOnlySignerField(field.type);
                          const displayText = done
                            ? formatDisplayFieldValue(field)
                            : "";
                          const fit =
                            done &&
                            field.type !== "signature" &&
                            field.type !== "initials" &&
                            field.type !== "checkbox"
                              ? computeFieldTextFit(field, displayText)
                              : null;
                          const position = {
                            left: `${vp.left}px`, top: `${vp.top}px`, width: `${vp.width}px`, height: `${vp.height}px`,
                          };

                          if (isSigningTextField(field.type)) {
                            const register = (element: HTMLElement | null) => {
                              if (element) textBoxRefs.current.set(field.id, element);
                              else textBoxRefs.current.delete(field.id);
                            };
                            if (isEditing && phoneSheet) {
                              const preview = formatDisplayFieldValue({ ...field, value: editing.value });
                              const { fontSizePt } = computeFieldTextFit(field, editing.value);
                              return <div key={field.id} ref={register} aria-hidden="true" style={position}
                                className="hb-placed-field hb-placed-field-selected hb-sign-field-preview">
                                <span style={{ fontSize: `${fontSizePt * pageInfo.scale}px` }}>{preview}</span>
                              </div>;
                            }
                            if (isEditing && !phone && fieldInputProps) {
                              return <div key={field.id} ref={register} className="hb-sign-inline-field"
                                style={{ ...position, "--hb-sign-label-room": `${pageInfo.size.width * pageInfo.scale - vp.left}px` } as CSSProperties}>
                                <label className="hb-sign-inline-tag" htmlFor={editorId}>{editorLabel}</label>
                                <SigningFieldInput {...fieldInputProps} onBlur={handleEditorBlur}
                                  inlineSize={getTextFieldBaseSizePt(field.rect) * pageInfo.scale} />
                              </div>;
                            }
                            return <button key={field.id} type="button" ref={register} data-signer={String(signer.colorSlot)}
                              className={`hb-placed-field hb-placed-field-interactive${isCurrent ? " hb-placed-field-selected" : ""}`}
                              style={position} disabled={!pageReady}
                              aria-label={t("sign.editFieldOnPage", { label: signingFieldLabel(field) })}
                              onPointerDown={(event) => { if (phoneSheet) event.preventDefault(); }}
                              onClick={() => interactWithField(field)}>
                              <span style={fit ? { fontSize: `${fit.fontSizePt * pageInfo.scale}px` } : undefined}>
                                {done ? displayText : signingFieldLabel(field)}
                              </span>
                              <span className="hb-fbox-chip">{signer.initials}</span>
                            </button>;
                          }

                          const PageField = phoneSheet && !isReadOnly ? "button" : "div";
                          return (
                            <PageField
                              key={field.id}
                              aria-hidden={!phoneSheet}
                              {...(PageField === "button" && {
                                type: "button", disabled: !pageReady,
                                "aria-label": signingFieldLabel(field),
                                "aria-pressed": field.type === "checkbox" ? done : undefined,
                                onPointerDown: (event) => event.preventDefault(),
                              })}
                              data-signer={String(signer.colorSlot)}
                              className={[
                                "hb-placed-field",
                                isReadOnly || !pageReady
                                  ? "hb-placed-field-readonly"
                                  : "hb-placed-field-interactive",
                                isCurrent ? "hb-placed-field-selected" : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              style={position}
                              onClick={
                                isReadOnly || !pageReady
                                  ? undefined
                                  : () => interactWithField(field)
                              }
                            >
                              {done ? (
                                field.type === "signature" ||
                                field.type === "initials" ? (
                                  <SignatureStampPreview rect={field.rect} type={field.type}
                                  strokes={field.committedStrokes ?? session.drawnAdoption?.[field.type]?.strokes}
                                  style={signer.adoptedStyle} text={displayText}
                                  mark={demo ? t("demo.pdf.signature") : t("pdf.auditMark", { code: agreement.code })} />
                                ) : (
                                  <span
                                    style={
                                      fit
                                        ? {
                                            fontSize: `${(fit.fontSizePt * pageInfo.scale).toFixed(2)}px`,
                                          }
                                        : undefined
                                    }
                                  >
                                    {displayText}
                                  </span>
                                )
                              ) : (
                                <span>{t(FIELD_LABEL_KEYS[field.type])}</span>
                              )}
                              {!(done && (field.type === "signature" || field.type === "initials")) ? (
                                <span className="hb-fbox-chip">{signer.initials}</span>
                              ) : null}
                            </PageField>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Accessible 44px phone-first guided fields for this page */}
                  {!phoneSheet && myPageFields.length > 0 ? (
                    <div className="hb-sign-fields-list">
                      <p className="hb-label">
                        {t("sign.pageFieldsHeading", { page: pageNum })}
                      </p>

                      {myPageFields.map((field) => {
                        const fieldLabel = signingFieldLabel(field);
                        const done = isFieldValueFilled(field);
                        const isCurrent = highlightedField?.id === field.id;
                        const isAutoDate = field.type === "date_signed";
                        const isReadOnly = isReadOnlySignerField(field.type);
                        const isIdentityField =
                          field.type === "full_name" || field.type === "email";
                        const guideLabel =
                          field.type === "signature" ||
                          field.type === "initials"
                            ? t("sign.guideSign")
                            : t("sign.guideFill");

                        const placeholder =
                          field.type === "signature"
                            ? t("sign.tapToSign")
                            : field.type === "initials"
                              ? t("sign.tapToInitial")
                              : isAutoDate
                                ? t("sign.dateSignedPending")
                                : field.type === "checkbox"
                                  ? t("sign.checkboxUnchecked")
                                  : field.required
                                    ? t("sign.fieldRequiredPlaceholder", {
                                        label: fieldLabel,
                                      })
                                    : t("sign.fieldOptionalPlaceholder", {
                                        label: fieldLabel,
                                      });

                        const boxContent = (
                          <>
                            <span className="hb-fbox-label">
                              {done ? (
                                <Icon name="check" size="sm" />
                              ) : (
                                <Icon
                                  name={FIELD_ICONS[field.type]}
                                  size={field.type === "signature" ? "md" : "sm"}
                                />
                              )}
                              {done ? (
                                field.type === "signature" ||
                                field.type === "initials" ? (
                                  <>
                                    <span className="hb-sr">{formatDisplayFieldValue(field)}</span>
                                    <SignatureStampPreview rect={field.rect} type={field.type}
                                      strokes={field.committedStrokes ?? session.drawnAdoption?.[field.type]?.strokes}
                                      style={signer.adoptedStyle} text={formatDisplayFieldValue(field)} />
                                  </>
                                ) : (
                                  <span>{formatDisplayFieldValue(field)}</span>
                                )
                              ) : (
                                <span>{placeholder}</span>
                              )}
                            </span>
                            <span className="hb-fbox-chip">
                              {signer.initials}
                            </span>
                          </>
                        );

                        return (
                          <div
                            key={field.id}
                            className="hb-sign-field-item"
                            ref={(el) => {
                              if (el) {
                                fieldCardRefs.current.set(field.id, el);
                              } else {
                                fieldCardRefs.current.delete(field.id);
                              }
                            }}
                          >
                            <span className="hb-meta">
                              {isIdentityField
                                ? `${fieldLabel} · ${t("sign.readOnlyFromSender", {
                                    senderFirstName: agreement.senderFirstName,
                                  })}`
                                : fieldLabel}
                            </span>
                            {isReadOnly ? (
                              <div
                                className={
                                  done ? "hb-fbox hb-fbox-done" : "hb-fbox"
                                }
                                data-signer={String(signer.colorSlot)}
                                data-readonly="true"
                              >
                                {boxContent}
                              </div>
                            ) : (
                              <div className={isCurrent ? "hb-guide-row" : undefined}>
                                {isCurrent ? (
                                  <button
                                    type="button"
                                    className="hb-guide"
                                    disabled={!pageReady}
                                    aria-label={t("sign.guideNextAria", {
                                      label: fieldLabel,
                                    })}
                                    onClick={() => interactWithField(field, false)}
                                  >
                                    <Icon name="pen" size="sm" />
                                    <span>{guideLabel}</span>
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  className={`hb-fbox${isCurrent ? " hb-fbox-active" : done ? " hb-fbox-done" : ""}`}
                                  disabled={!pageReady}
                                  data-signer={String(signer.colorSlot)}
                                  aria-pressed={field.type === "checkbox" ? done : undefined}
                                  onKeyDown={(event) => {
                                    if (field.type === "checkbox" && event.key === "Enter" && event.repeat) event.preventDefault();
                                  }}
                                  onClick={() =>
                                    interactWithField(field)
                                  }
                                >
                                  {boxContent}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {/* Other signers' status on the final page */}
                  {isLastPage && otherSigners.length > 0 ? (
                    <div className="hb-stack-xs">
                      {otherSigners.map((other) => (
                        <p key={other.id} className="hb-meta">
                          {other.status === "signed" && other.signedAt
                            ? t("sign.otherSignerSigned", {
                                name: other.name,
                                date: formatDateTime(other.signedAt, organization.timezone),
                              })
                            : agreement.signInOrder
                              ? `${other.name} · ${t(other.id === nextSigner?.id ? "order.signsAfterYou" : "sign.done.statusWaiting")}`
                              : t("sign.otherSignerWaiting", {
                                name: other.name,
                              })}
                        </p>
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })}

            <SignerFooter newTab />
          </main>

          {/* Sticky bottom bar */}
          <div ref={bottomBar} className={`hb-bottombar${phoneSheet ? " hb-sign-entry-sheet" : ""}`}
            role={phoneSheet ? "region" : undefined} aria-labelledby={phoneSheet ? editorLabelId : undefined}
            style={keyboardStyle} onBlur={phoneSheet ? handleEditorBlur : undefined}>
            <div className="hb-bottombar-inner">
              {phoneSheet && fieldInputProps ? <>
                <div className="hb-sheet-head">
                  <label className="hb-label" id={editorLabelId} htmlFor={editorId}>{editorLabel}</label>
                  <Button variant="icon" aria-label={t("sign.closeFieldEditor")} disabled={busy}
                    onPointerDown={(event) => event.preventDefault()} onClick={() => void leaveEditor("close")}>
                    <Icon name="close" />
                  </Button>
                </div>
                <SigningFieldInput {...fieldInputProps} />
              </> : null}
              <p className="hb-progress">
                <span>
                  {documentFailed
                    ? t("sign.documentLoadFailedTitle")
                    : pdf.status !== "ready"
                      ? t("sign.documentLoadingWait")
                      : allRequiredDone
                        ? t("sign.bottomAllDone")
                        : highlightedField &&
                            (forcedPages.has(highlightedField.rect.page) || phoneTextPage === highlightedField.rect.page) &&
                            !isPageReady(highlightedField.rect.page)
                          ? t("sign.pageLoadingWait", {
                              page: highlightedField.rect.page,
                            })
                          : remainingFields.length === 1
                            ? t("sign.bottomRemainingOne")
                            : t("sign.bottomRemainingMany", {
                                count: remainingFields.length,
                              })}
                </span>
              </p>

              <Button variant="primary" block disabled={busy || !firstPageReady ||
                (phoneTextPage !== undefined && !isPageReady(phoneTextPage)) ||
                (editing !== null && !isPageReady(editing.field.rect.page))}
                onPointerDown={(event) => { if (editing) event.preventDefault(); }}
                onClick={() => {
                  if (editing) void leaveEditor("advance");
                  else if (highlightedField) interactWithField(highlightedField, false);
                  else void handleFinish(canFinish);
                }}>
                {signingActionLabel}
              </Button>
              <span className="hb-sr" role="status">{signingActionLabel}</span>
            </div>
          </div>
        </>
      ) : null}

      {/* STATE 3: Done (scr-sign-done / scr-first-sign-done) */}
      {isDone && demo && <DemoDone session={session} source={pdf.bytes} />}
      {isDone && !demo ? (
        <main className="hb-done">
          <span className="hb-sign-status-icon" aria-hidden="true">
            <Icon name="check" size="lg" />
          </span>

          {agreement.status === "completed" ? (
            <>
              <h1 className="hb-h1">{t("sign.done.everyoneTitle")}</h1>
              <p className="hb-sub">
                {(() => {
                  if (agreement.isSample) return t("sign.done.sampleBody");
                  if (!store.isSampleData) return t(session.hasCertificate ? "proof.completionEmailQueued" : "b3.completionEmailQueued");
                  const otherRecipients = [
                    ...agreement.signers
                      .filter((s) => s.id !== signer.id)
                      .map((s) => s.name),
                    ...(agreement.copyRecipientNames ?? []),
                  ];
                  if (otherRecipients.length === 0) {
                    return t("sign.done.everyoneBodyOnlyYou");
                  }
                  if (otherRecipients.length === 1) {
                    return t("sign.done.everyoneBodyWithOthersOne", {
                      others: otherRecipients[0],
                    });
                  }
                  return t("sign.done.everyoneBodyWithOthersMany", {
                    others: joinNames(otherRecipients),
                  });
                })()}
              </p>
            </>
          ) : session.completionPending ? (
            <>
              <h1 className="hb-h1">{t("sign.done.everyoneTitle")}</h1>
              <p className="hb-sub">{t("b3.preparingPdf")}</p>
            </>
          ) : (
            <>
              <h1 className="hb-h1">{t("sign.done.youSignedTitle")}</h1>
              <p className="hb-sub">
                {(() => {
                  const waiting = agreement.signers
                    .filter((s) => s.status !== "signed")
                    .map((s) => s.name);
                  if (agreement.signInOrder && waiting.length) return t("order.doneNext", { name: waiting[0] });
                  if (waiting.length <= 1) {
                    return t("sign.done.waitingOne", {
                      names: waiting[0] ?? "",
                    });
                  }
                  return t("sign.done.waitingMany", {
                    names: joinNames(waiting),
                  });
                })()}
              </p>
            </>
          )}

          {downloadError ? <Banner tone="bad">{downloadError}</Banner> : null}

          <ol className={agreement.signInOrder ? "hb-done-order hb-done-order-numbered" : "hb-done-order"}
            aria-label={t(agreement.signInOrder ? "order.inSequence" : "sign.done.whoSignedAria")}>
            {agreement.signers.map((item) => {
              const isSelf = item.id === signer.id;
              return (
                <li key={item.id}>
                  {agreement.signInOrder && <span className="hb-step-n">{agreement.signers.indexOf(item) + 1}</span>}
                  <Avatar
                    initials={item.initials}
                    signerSlot={item.colorSlot}
                  />
                  <span>
                    <span className="hb-strong">
                      {item.name}
                      {isSelf ? ` ${t("wizard.people.youTag")}` : ""}
                    </span>
                    <span className="hb-meta hb-line">
                      {item.status === "signed" && item.signedAt
                        ? t("sign.done.statusSignedAt", {
                            dateTime: formatDateTime(item.signedAt, organization.timezone),
                          })
                        : t("sign.done.statusWaiting")}
                    </span>
                  </span>
                  {item.status === "signed" ? (
                    <StateTag state="good" icon="check">
                      {t("sign.done.statusSigned")}
                    </StateTag>
                  ) : (
                    <StateTag state="wait" icon="hourglass">
                      {t("sign.done.statusWaiting")}
                    </StateTag>
                  )}
                </li>
              );
            })}
          </ol>

          {!store.isSampleData && (session.downloadUrl || agreement.status === "completed") ? (
            <div className="hb-done-downloads">
              {session.downloadUrl && <div className="hb-stack-sm">
                <CompletionDownloadLinks base={session.downloadUrl} hasCertificate={session.hasCertificate === true} signedFirst block />
              </div>}
              {session.downloadUrl && session.hasCertificate && <p className="hb-help">{t("sign.done.certificateHelp")}</p>}
              {session.downloadUrl && !session.hasCertificate && agreement.status === "completed" &&
                <p className="hb-help">{t("proof.legacy")}</p>}
              {agreement.status === "completed" &&
                <p className="hb-meta">{t("sign.done.findEmail")}</p>}
            </div>
          ) : store.isSampleData ? <Button
            variant="primary"
            block
            disabled={busy}
            onClick={() => void handleDownloadPdf(true)}
          >
            <Icon name="download" />
            <span>
              {agreement.status === "completed" || session.completionPending
                ? t("sign.done.downloadCompleted")
                : t("sign.done.downloadYours")}
            </span>
          </Button> : null}

          {accessKind === "member" ? (
            <ButtonLink href="/agreements" variant="secondary" block>
              {t("sign.backToAgreements")}
            </ButtonLink>
          ) : null}

          {(agreement.status === "waiting" || agreement.status === "completed") &&
            accessKind === "token" && !signer.isOrgMember &&
            <section className="hb-card hb-sign-offer">
              <h2 className="hb-h2 hb-inline">
                <Icon name="brand" />{t("sign.done.offerTitle")}
              </h2>
              <p>{t("sign.done.offerBody")}</p>
              <ButtonLink href="/sign-up?utm_source=signed" variant="secondary">{t("sign.done.offerAction")}</ButtonLink>
            </section>}

          <SignerFooter />
        </main>
      ) : null}

      {declineOpen && signingRepo.decline && (
        <AgreementClosureDialog kind="decline" sender={agreement.senderName} onClose={() => setDeclineOpen(false)}
          onConfirm={async (reason) => {
            if (!signingRepo.decline) return;
            setClosure(await signingRepo.decline(stableAccess, reason));
            setSession(null);
            setLookupStatus("closed");
            setDeclineOpen(false);
          }} />
      )}

      {/* Adopt signature dialog (scr-adopt / scr-first-adopt) */}
      {adoptOpen ? <AdoptSignatureDialog
        open={adoptOpen}
        onClose={() => { setAdoptOpen(false); setActionError(null); }}
        signerName={signer.name}
        signerInitials={signer.initials}
        senderName={agreement.senderName}
        senderFirstName={agreement.senderFirstName}
        senderEmail={agreement.senderEmail}
        demo={demo}
        initialStyle={signer.adoptedStyle ?? session.signerSavedStyle ?? undefined}
        preferType={(accessKind === "member" && Boolean(session.signerSavedStyle)) || Boolean(signer.adoptedStyle)}
        initialDrawing={session.drawnAdoption}
        needsInitials={myFields.some(({ type }) => type === "initials")}
        loadStyles={signingRepo.getTypingStyles ? loadTypingStyles : undefined}
        error={actionError}
        busy={busy}
        onConfirm={(style) => void handleAdoptConfirmed(style)}
        onDrawnConfirm={signingRepo.adoptDrawnSignature ? (drawing) => void handleAdoptConfirmed(drawing) : undefined}
      /> : null}

    </SignerFrame>
  );
}
