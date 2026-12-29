"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { AppShell } from "@/components/shell/AppShell";
import { MemberLoading } from "@/components/shell/MemberLoading";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import {
  Avatar,
  Banner,
  DocThumb,
  EmptyState,
} from "@/components/ui/Primitives";
import { t, type TranslationKey } from "@/i18n";
import {
  useAgreementsRepository,
  useMemberRepository,
  type Agreement,
  type AgreementField,
  type AgreementSigner,
  type FieldRectPdfPoints,
  type FieldType,
  type Member,
} from "@/lib/data";
import { checkRequiredSignatureFields, normalizeEmail } from "@/lib/domain/rules";
import { nextTemplateFieldRect, signerFieldValueOverlap } from "@/lib/domain/templates";
import {
  A4_PAGE_SIZE_PT,
  clampPdfRect,
  DEFAULT_FIELD_DIMENSIONS_PT,
  pdfRectToViewportRect,
  viewportRectToPdfRect,
  type PdfPageSize,
} from "@/lib/pdf/geometry";
import {
  findSignerAnchorInPdfDocument,
  type RenderedPageMetrics,
} from "@/lib/pdf/viewer";
import { WizardHeader } from "./WizardHeader";

interface FieldToolDef {
  type: FieldType;
  icon: IconName;
  labelKey: TranslationKey;
}

export const FIELD_TOOLS: readonly FieldToolDef[] = [
  { type: "signature", icon: "signature", labelKey: "editor.fieldType.signature" },
  { type: "initials", icon: "initials", labelKey: "editor.fieldType.initials" },
  { type: "full_name", icon: "user", labelKey: "editor.fieldType.full_name" },
  { type: "email", icon: "mail", labelKey: "editor.fieldType.email" },
  { type: "company", icon: "building", labelKey: "editor.fieldType.company" },
  { type: "job_title", icon: "briefcase", labelKey: "editor.fieldType.job_title" },
  {
    type: "date_signed",
    icon: "dateSigned",
    labelKey: "editor.fieldType.date_signed",
  },
  { type: "date", icon: "calendar", labelKey: "editor.fieldType.date" },
  { type: "text", icon: "textField", labelKey: "editor.fieldType.text" },
  { type: "checkbox", icon: "checkbox", labelKey: "editor.fieldType.checkbox" },
];

const FIELD_TOOL_MAP = new Map<FieldType, FieldToolDef>(
  FIELD_TOOLS.map((tool) => [tool.type, tool])
);

const ZOOM_STEPS = [0.75, 1, 1.25] as const;
const SAVE_DELAY_MS = 400;

function nextFieldId(
  existing: readonly AgreementField[],
  prefix = "fld"
): string {
  let n = existing.length + 1;
  while (existing.some((f) => f.id === `${prefix}-${n}`)) {
    n += 1;
  }
  return `${prefix}-${n}`;
}

interface DragSession {
  mode: "move" | "resize";
  fieldId: string;
  startClientX: number;
  startClientY: number;
  originViewport: { left: number; top: number; width: number; height: number };
}

interface DraftSave {
  id: string;
  fields: AgreementField[];
  savedFields: AgreementField[];
  revision: number | undefined;
}

export function FieldEditorStep() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const memberRepo = useMemberRepository();
  const agreementsRepo = useAgreementsRepository();

  const draftId = searchParams.get("draft");

  const [member, setMember] = useState<Member | null>(null);
  const [draft, setDraft] = useState<Agreement | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [fields, setFields] = useState<AgreementField[]>([]);
  const [activeSignerId, setActiveSignerId] = useState<string>("");
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageCount, setPageCount] = useState<number>(1);
  const [zoomIndex, setZoomIndex] = useState<number>(1);
  const [pageSizes, setPageSizes] = useState<Record<number, PdfPageSize>>({});
  const [metrics, setMetrics] = useState<RenderedPageMetrics | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragHint, setDragHint] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [positionError, setPositionError] = useState<string | null>(null);
  const [savePending, setSavePending] = useState(false);
  const [navigating, setNavigating] = useState(false);

  const dragRef = useRef<DragSession | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const draftSave = useRef<DraftSave | null>(null);
  const saveInFlight = useRef<Promise<boolean> | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editVersion = useRef(0);
  const leaving = useRef(false);

  const cancelScheduledSave = useCallback(() => {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    saveTimer.current = null;
  }, []);

  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      const state = draftSave.current;
      if (state && state.fields !== state.savedFields) event.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  const placingSelectId = useId();
  const ownerSelectId = useId();
  const inspectorHeadingId = useId();

  const persistFields = useCallback(async (state: DraftSave, flush = false) => {
    while (saveInFlight.current) await saveInFlight.current;
    if (!flush && (state !== draftSave.current || saveTimer.current !== null || dragRef.current)) return false;

    const nextFields = state.fields;
    if (nextFields === state.savedFields) return true;
    if (state === draftSave.current) setSavePending(true);
    const pending = (async () => {
      try {
        const updated = await agreementsRepo.updateDraft(state.id, {
          fields: nextFields.map(({ id, type, signerId, required, rect, label }) => ({
            id, type, signerId, required, rect, label,
          })),
        }, state.revision);
        state.revision = updated.revision;
        state.savedFields = nextFields;
        if (state === draftSave.current) {
          setSavePending(nextFields !== state.fields);
          setSaveError(null);
        }
        return true;
      } catch (error) {
        if (state === draftSave.current) {
          setSavePending(nextFields !== state.fields);
          setSaveError(error instanceof Error ? error.message : t("b2.draftSaveFailed"));
        }
        return false;
      }
    })();
    saveInFlight.current = pending;
    try {
      return await pending;
    } finally {
      saveInFlight.current = null;
    }
  }, [agreementsRepo]);

  useEffect(() => {
    let active = true;
    async function load() {
      const [{ member: currentMember }, found] = await Promise.all([
        memberRepo.getCurrentMember(),
        draftId ? agreementsRepo.getAgreement(draftId) : Promise.resolve(null),
      ]);
      if (!active) return;
      setMember(currentMember);
      if (found?.status === "draft") {
        setDraft(found);
        draftSave.current = { id: found.id, fields: found.fields, savedFields: found.fields, revision: found.revision };
        setSavePending(false);
        setFields(found.fields);
        setPageCount(found.document.pageCount);
        setCurrentPage(found.document.pageCount);
        setActiveSignerId(found.signers[0]?.id ?? "");
        setSelectedFieldId(found.fields[0]?.id ?? null);
      } else {
        setDraft(null);
      }
      setLoaded(true);
    }
    void load().catch(() => {
      if (active) {
        setSaveError(t("auth.actionFailed"));
        setLoaded(true);
      }
    });
    return () => {
      active = false;
      const state = draftSave.current;
      draftSave.current = null;
      cancelScheduledSave();
      dragRef.current = null;
      editVersion.current += 1;
      if (state && state.fields !== state.savedFields) void persistFields(state, true);
    };
  }, [draftId, memberRepo, agreementsRepo, cancelScheduledSave, persistFields]);

  // Single shared PDF.js document instance loaded strictly via workspace-authorized document id.
  const pdf = useSharedPdfDocument(
    draft ? draft.document.id : null,
    () =>
      draft
        ? agreementsRepo.getDocumentBytes(draft.document.id)
        : Promise.resolve(null)
  );
  const effectivePageCount =
    pdf.pageCount > 0 ? pdf.pageCount : pageCount;
  const safeCurrentPage = Math.min(Math.max(1, currentPage), effectivePageCount);

  const zoom = ZOOM_STEPS[zoomIndex];
  const canPlace = metrics?.pageNumber === safeCurrentPage;
  const renderScale = metrics?.scale ?? 1;
  const currentPageSize: PdfPageSize =
    pageSizes[safeCurrentPage] ?? A4_PAGE_SIZE_PT;
  const senderValues = draft?.senderValues ?? [];

  function scheduleSave() {
    cancelScheduledSave();
    const state = draftSave.current;
    if (!state) return;
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      void persistFields(state);
    }, SAVE_DELAY_MS);
  }

  function updateFields(updater: (prev: AgreementField[]) => AgreementField[], schedule = true) {
    const state = draftSave.current;
    if (!state) return;
    const next = updater(state.fields);
    state.fields = next;
    editVersion.current += 1;
    setFields(next);
    setSavePending(next !== state.savedFields);
    if (schedule) scheduleSave();
  }

  function handleMetrics(metrics: RenderedPageMetrics | null) {
    setMetrics(metrics);
    if (!metrics) {
      // A captured pointer's origin belongs to the previous viewport.
      handlePointerUp();
      return;
    }
    setPageSizes((prev) => {
      const existing = prev[metrics.pageNumber];
      if (
        existing &&
        existing.width === metrics.widthPt &&
        existing.height === metrics.heightPt
      ) {
        return prev;
      }
      return {
        ...prev,
        [metrics.pageNumber]: {
          width: metrics.widthPt,
          height: metrics.heightPt,
        },
      };
    });
  }

  function placeFieldAt(
    type: FieldType,
    signerId: string,
    page: number,
    xPt?: number,
    yPt?: number,
    placement?: { mode: "drop" | "fallback"; pageSize?: PdfPageSize },
  ) {
    const dim = DEFAULT_FIELD_DIMENSIONS_PT[type];
    const pageSize = placement?.pageSize ?? pageSizes[page] ?? A4_PAGE_SIZE_PT;
    const signerIndex = Math.max(
      0,
      draft?.signers.findIndex((s) => s.id === signerId) ?? 0
    );
    const currentFields = draftSave.current?.fields ?? [];
    const samePageCount = currentFields.filter((f) => f.rect.page === page).length;

    const defaultX = signerIndex % 2 === 0 ? 56 : 320;
    const defaultY = Math.max(96, 220 - (samePageCount % 4) * 44);

    const preferred = clampPdfRect(
      {
        page,
        x: xPt ?? defaultX,
        y: yPt ?? defaultY,
        width: dim.width,
        height: dim.height,
      },
      pageSize,
      type
    );
    const rect = placement?.mode === "drop"
      ? preferred
      : freeFieldRect(preferred, type, pageSize, currentFields, placement?.mode === "fallback");
    if (!rect) {
      setPositionError(t("templates.noFieldSpace"));
      return false;
    }

    const created: AgreementField = {
      id: nextFieldId(currentFields),
      type,
      signerId,
      required: type !== "checkbox",
      rect,
    };
    if (!acceptFieldPosition(created)) return false;

    updateFields((prev) => [...prev, created]);
    setSelectedFieldId(created.id);
    setCurrentPage(page);
    return true;
  }

  function freeFieldRect(
    preferred: FieldRectPdfPoints, type: FieldType, size: PdfPageSize, existing: AgreementField[], requireFreeSpace = false,
  ) {
    return requireFreeSpace || draft?.sourceTemplateId || senderValues.length
      ? nextTemplateFieldRect(preferred.page, size, type, [...existing, ...senderValues], preferred)
      : preferred;
  }

  function acceptFieldPosition(field: AgreementField) {
    const issue = signerFieldValueOverlap([field], senderValues);
    setPositionError(issue ?? null);
    return !issue;
  }

  function moveField(fieldId: string, getRect: (field: AgreementField) => FieldRectPdfPoints, save = true) {
    const field = draftSave.current?.fields.find(({ id }) => id === fieldId);
    if (!field) return;
    const next = { ...field, rect: getRect(field) };
    if (acceptFieldPosition(next)) {
      updateFields((prev) => prev.map((item) => item.id === fieldId ? next : item), save);
    }
  }

  async function handlePlaceMissingSignature(signer: AgreementSigner) {
    const version = ++editVersion.current;
    setActiveSignerId(signer.id);
    const isSelf = Boolean(
      member && normalizeEmail(signer.email) === normalizeEmail(member.email)
    );

    if (pdf.doc) {
      try {
        const anchor = await findSignerAnchorInPdfDocument(
          pdf.doc,
          signer.name
        );
        if (version !== editVersion.current) return;
        if (anchor.matched) {
          setDragHint(null);
          placeFieldAt("signature", signer.id, anchor.page, anchor.x, anchor.y);
          return;
        }
      } catch {
        // Fall through to deterministic bottom-of-last-page placement.
      }
    }

    if (version !== editVersion.current) return;
    const lastPage = effectivePageCount;
    let pageSize: PdfPageSize | undefined = pageSizes[lastPage];
    if (!pageSize && pdf.doc) {
      const page = await pdf.doc.getPage(lastPage).catch(() => null);
      pageSize = page?.getViewport({ scale: 1 });
    }
    if (version !== editVersion.current) return;
    if (!placeFieldAt("signature", signer.id, lastPage, 56, 84, { mode: "fallback", pageSize })) {
      setDragHint(null);
      return;
    }
    setDragHint(
      isSelf
        ? t("editor.dragOntoYourLineHint")
        : t("editor.dragOntoLineHint", { name: signer.name })
    );
  }

  function handleOverlayDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!canPlace) return;
    const fieldType = event.dataTransfer.getData("application/x-inwitness-field") as FieldType;
    if (!fieldType || !FIELD_TOOL_MAP.has(fieldType) || !activeSignerId) return;
    const overlay = overlayRef.current;
    if (!overlay) return;

    const bounds = overlay.getBoundingClientRect();
    const dim = DEFAULT_FIELD_DIMENSIONS_PT[fieldType];
    const widthPx = dim.width * renderScale;
    const heightPx = dim.height * renderScale;
    const left = event.clientX - bounds.left - widthPx / 2;
    const top = event.clientY - bounds.top - heightPx / 2;

    const pdfRect = viewportRectToPdfRect(
      currentPage,
      { left, top, width: widthPx, height: heightPx },
      currentPageSize,
      renderScale,
      fieldType
    );

    placeFieldAt(fieldType, activeSignerId, currentPage, pdfRect.x, pdfRect.y, { mode: "drop" });
  }

  function startPointerManipulation(
    mode: "move" | "resize",
    fieldId: string,
    event: React.PointerEvent<HTMLElement>
  ) {
    event.stopPropagation();
    const field = draftSave.current?.fields.find(({ id }) => id === fieldId);
    if (!field) return;
    cancelScheduledSave();
    editVersion.current += 1;
    setSelectedFieldId(field.id);
    setDraggingId(field.id);

    const originViewport = pdfRectToViewportRect(
      field.rect,
      currentPageSize,
      renderScale
    );
    dragRef.current = {
      mode,
      fieldId: field.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originViewport,
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLElement>) {
    const session = dragRef.current;
    if (!session) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;

    const origin = session.originViewport;
    const nextViewport = session.mode === "move"
      ? { ...origin, left: origin.left + dx, top: origin.top + dy }
      : { ...origin, width: origin.width + dx, height: origin.height + dy };
    moveField(session.fieldId, (field) =>
      viewportRectToPdfRect(field.rect.page, nextViewport, currentPageSize, renderScale, field.type),
      false
    );
  }

  function handlePointerUp() {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDraggingId(null);
    scheduleSave();
  }

  function handleFieldKeyDown(
    fieldId: string,
    event: React.KeyboardEvent<HTMLDivElement>
  ) {
    const step = event.shiftKey ? 12 : 4;
    if (
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown"
    ) {
      event.preventDefault();
      const dx =
        event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy =
        event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0;
      moveField(fieldId, (field) =>
        clampPdfRect({ ...field.rect, x: field.rect.x + dx, y: field.rect.y + dy }, currentPageSize, field.type)
      );
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      handleDeleteField(fieldId);
    }
  }

  function handleDeleteField(fieldId: string) {
    setPositionError(null);
    updateFields((prev) => prev.filter((f) => f.id !== fieldId));
    if (selectedFieldId === fieldId) {
      setSelectedFieldId(null);
    }
  }

  function handleCopyInitialsToEveryPage(referenceField: AgreementField) {
    const baseRect =
      referenceField.type === "initials"
        ? referenceField.rect
        : {
            page: currentPage,
            x: Math.max(40, currentPageSize.width - 120),
            y: 62,
            width: DEFAULT_FIELD_DIMENSIONS_PT.initials.width,
            height: DEFAULT_FIELD_DIMENSIONS_PT.initials.height,
          };

    let fullPage = false;
    updateFields((prev) => {
      const additions: AgreementField[] = [];
      for (let p = 1; p <= effectivePageCount; p += 1) {
        const alreadyHas = prev.some(
          (f) =>
            f.type === "initials" &&
            f.signerId === referenceField.signerId &&
            f.rect.page === p
        );
        if (alreadyHas) continue;
        const size = pageSizes[p] ?? A4_PAGE_SIZE_PT;
        const pool = [...prev, ...additions];
        const preferred = clampPdfRect({ ...baseRect, page: p }, size, "initials");
        const rect = freeFieldRect(preferred, "initials", size, pool);
        if (!rect) {
          fullPage = true;
          continue;
        }
        additions.push({
          id: nextFieldId(pool, `fld-init-p${p}`),
          type: "initials",
          signerId: referenceField.signerId,
          required: true,
          rect,
        });
      }
      return additions.length ? [...prev, ...additions] : prev;
    });
    setPositionError(fullPage ? t("templates.noFieldSpace") : null);
  }

  async function leaveEditor(path: string) {
    const state = draftSave.current;
    if (!draft || !state || leaving.current) return;
    leaving.current = true;
    cancelScheduledSave();
    editVersion.current += 1;
    setNavigating(true);
    try {
      let snapshot;
      do {
        snapshot = state.fields;
        if (!await persistFields(state, true) || draftSave.current !== state) return;
      } while (snapshot !== state.fields);
      if (path.endsWith("/review") &&
          (!checkRequiredSignatureFields({ signers: draft.signers, fields: snapshot }).canProceed ||
            signerFieldValueOverlap(snapshot, senderValues))) return;
      const steps = templatePath && path.endsWith("/review") ? "&steps=template-fields" : "";
      router.push(path === "/agreements" ? path : `${path}?draft=${encodeURIComponent(draft.id)}${steps}`);
    } finally {
      leaving.current = false;
      setNavigating(false);
    }
  }

  function handleWorkspaceSwitched() {
    cancelScheduledSave();
    editVersion.current += 1;
    draftSave.current = null;
    setDraft(null);
    setFields([]);
    router.replace("/agreements/new");
  }

  const templatePath = (!loaded || draft?.sourceTemplateId) && searchParams.get("steps") === "template-fields"
    ? "template-fields" : undefined;

  if (!loaded) {
    return (
      <AppShell hideRail onWorkspaceSwitched={handleWorkspaceSwitched}>
        <WizardHeader currentStep={2} templatePath={templatePath} />
        <MemberLoading />
      </AppShell>
    );
  }

  if (!draft) {
    return (
      <AppShell hideRail onWorkspaceSwitched={handleWorkspaceSwitched}>
        <WizardHeader currentStep={2} />
        {saveError ? <Banner tone="bad">{saveError}</Banner> : null}
        <EmptyState
          icon="file"
          title={t("wizard.missingDraftTitle")}
          body={t("wizard.missingDraftBody")}
          action={
            <ButtonLink href="/agreements/new" variant="primary">
              {t("wizard.startNew")}
            </ButtonLink>
          }
        />
      </AppShell>
    );
  }

  const signerById = new Map(draft.signers.map((s) => [s.id, s]));
  const activeSigner =
    signerById.get(activeSignerId) ?? draft.signers[0] ?? null;
  const selectedField =
    fields.find((f) => f.id === selectedFieldId) ?? null;
  const pageFields = fields.filter((f) => f.rect.page === safeCurrentPage);
  const savedOverlap = signerFieldValueOverlap(fields, senderValues);
  const placementIssue = positionError ?? savedOverlap;

  const signatureCheck = checkRequiredSignatureFields({
    signers: draft.signers,
    fields,
  });
  const firstMissingSigner = signatureCheck.missingSigners[0] ?? null;
  const isSelfMissing = Boolean(member && firstMissingSigner &&
    normalizeEmail(firstMissingSigner.email) === normalizeEmail(member.email));

  function formatSignerCount(signer: AgreementSigner): string {
    const count = fields.filter((f) => f.signerId === signer.id).length;
    const first = signer.name.split(/\s+/)[0] ?? signer.name;
    if (count === 0) return t("editor.signerFieldCountZero", { name: first });
    if (count === 1) return t("editor.signerFieldCountOne", { name: first });
    return t("editor.signerFieldCountMany", { name: first, count });
  }

  return (
    <AppShell hideRail homeInNewTab onWorkspaceSwitched={handleWorkspaceSwitched}>
      <WizardHeader currentStep={2} templatePath={templatePath} onClose={() => void leaveEditor("/agreements")} />

      {/* Placing bar */}
      <div className="hb-placing">
        <label className="hb-label" htmlFor={placingSelectId}>
          {t("editor.placingFor")}
        </label>
        <select
          id={placingSelectId}
          className="hb-select"
          aria-label={t("editor.placingForAriaLabel")}
          value={activeSigner?.id ?? ""}
          onChange={(event) => setActiveSignerId(event.target.value)}
        >
          {draft.signers.map((signer) => {
            const isMe = Boolean(
              member &&
                normalizeEmail(signer.email) === normalizeEmail(member.email)
            );
            return (
              <option key={signer.id} value={signer.id}>
                {signer.initials} · {signer.name}
                {isMe ? ` ${t("wizard.people.youTag")}` : ""}
              </option>
            );
          })}
        </select>

        {draft.signers.map((signer) => (
          <span key={signer.id} className="hb-person">
            <Avatar initials={signer.initials} signerSlot={signer.colorSlot} />
            <span>{formatSignerCount(signer)}</span>
          </span>
        ))}

        {draft.copyRecipients.map((copy) => (
          <span key={copy.id} className="hb-person hb-quiet-person">
            <Avatar initials={copy.initials} />
            <span>
              {t("editor.copyRecipientQuiet", {
                name: copy.name ?? copy.email,
              })}
            </span>
          </span>
        ))}
      </div>

      {/* 3-column editor */}
      <div className="hb-editor">
        {/* Left: Field palette (desktop column) */}
        <div className="hb-stack-sm hb-palette-desktop">
          <p className="hb-meta">
            {t("editor.paletteHeading", {
              name: activeSigner?.name.split(/\s+/)[0] ?? "",
            })}
          </p>
          {FIELD_TOOLS.map((tool) => (
            <button
              key={tool.type}
              type="button"
              className="hb-btn hb-tool"
              disabled={!canPlace}
              draggable={canPlace}
              onDragStart={(event) => {
                event.dataTransfer.setData(
                  "application/x-inwitness-field",
                  tool.type
                );
                event.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => {
                if (activeSigner) {
                  placeFieldAt(tool.type, activeSigner.id, currentPage);
                }
              }}
            >
              <Icon name={tool.icon} />
              <span>{t(tool.labelKey)}</span>
            </button>
          ))}
        </div>

        {/* Folded field palette on narrow/touch screens so the page comes first */}
        <details className="hb-details hb-palette-mobile">
          <summary>
            <span>
              {t("editor.paletteMobileSummary", {
                name: activeSigner?.name.split(/\s+/)[0] ?? "",
              })}
            </span>
            <Icon name="chevronDown" />
          </summary>
          <div className="hb-details-body">
            <div className="hb-palette-grid">
              {FIELD_TOOLS.map((tool) => (
                <button
                  key={tool.type}
                  type="button"
                  className="hb-btn hb-tool"
                  disabled={!canPlace}
                  onClick={() => {
                    if (activeSigner) {
                      placeFieldAt(tool.type, activeSigner.id, currentPage);
                    }
                  }}
                >
                  <Icon name={tool.icon} />
                  <span>{t(tool.labelKey)}</span>
                </button>
              ))}
            </div>
          </div>
        </details>

        {/* Center: Real PDF page + placed field overlay */}
        <div className="hb-stack-sm hb-editor-canvas">
          <div className="hb-pdf-toolbar">
            <p className="hb-meta">
              {t("editor.pageLabel", {
                fileName: draft.document.fileName,
                page: safeCurrentPage,
                total: effectivePageCount,
              })}
            </p>
            <div className="hb-pager" aria-label={t("pdf.zoomLabel")}>
              <Button
                variant="secondary"
                disabled={zoomIndex <= 0}
                onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
              >
                {t("pdf.zoomOut")}
              </Button>
              <span className="hb-meta hb-token">
                {t("pdf.zoomPercent", { percent: Math.round(zoom * 100) })}
              </span>
              <Button
                variant="secondary"
                disabled={zoomIndex >= ZOOM_STEPS.length - 1}
                onClick={() =>
                  setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))
                }
              >
                {t("pdf.zoomIn")}
              </Button>
            </div>
          </div>

          <div className="hb-pdf-stage">
            <div
              className="hb-pdf-page-box"
              style={{ "--hb-pdf-scale": String(renderScale) } as React.CSSProperties}
            >
              <PdfPageCanvas
                pdfDoc={pdf.doc}
                docStatus={pdf.status}
                docError={pdf.error}
                pageNumber={safeCurrentPage}
                scale={zoom}
                lazy={false}
                onPageChange={page => handleMetrics(page.metrics)}
              />

              <div
                ref={overlayRef}
                className="hb-pdf-overlay"
                onDragOver={(event) => {
                  if (!canPlace) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                }}
                onDrop={handleOverlayDrop}
                onClick={() => setSelectedFieldId(null)}
              >
                {canPlace && senderValues.filter(({ rect }) => rect.page === safeCurrentPage).map(({ id, label, rect }) => (
                  <div key={id} className="hb-placed-field hb-placed-field-value"
                    style={pdfRectToViewportRect(rect, currentPageSize, renderScale)} title={label}>{label}</div>
                ))}
                {canPlace && pageFields.map((field) => {
                  const owner = signerById.get(field.signerId);
                  const tool = FIELD_TOOL_MAP.get(field.type);
                  const vp = pdfRectToViewportRect(
                    field.rect,
                    currentPageSize,
                    renderScale
                  );
                  const isSelected = field.id === selectedFieldId;
                  const isDragging = field.id === draggingId;

                  return (
                    <div
                      key={field.id}
                      role="button"
                      tabIndex={0}
                      data-field-id={field.id}
                      data-signer={owner ? String(owner.colorSlot) : "1"}
                      className={[
                        "hb-placed-field",
                        isSelected ? "hb-placed-field-selected" : "",
                        isDragging ? "hb-placed-field-dragging" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={{
                        left: `${vp.left}px`,
                        top: `${vp.top}px`,
                        width: `${vp.width}px`,
                        height: `${vp.height}px`,
                      }}
                      aria-label={`${tool ? t(tool.labelKey) : field.type} — ${owner?.name ?? ""}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedFieldId(field.id);
                      }}
                      onKeyDown={(event) => handleFieldKeyDown(field.id, event)}
                      onPointerDown={(event) =>
                        startPointerManipulation("move", field.id, event)
                      }
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                    >
                      <span className="hb-placed-field-content">
                        <span className="hb-fbox-label">
                          {tool ? <Icon name={tool.icon} size="sm" /> : null}
                          {field.type !== "checkbox" ? (
                            <span>{tool ? t(tool.labelKey) : field.type}</span>
                          ) : null}
                        </span>
                        {owner ? (
                          <span className="hb-fbox-chip"><span>{owner.initials}</span></span>
                        ) : null}
                      </span>

                      {isSelected ? (
                        <span
                          className="hb-resize-handle"
                          role="presentation"
                          aria-label={t("editor.resizeHandleAriaLabel", {
                            fieldType: tool ? t(tool.labelKey) : field.type,
                          })}
                          onPointerDown={(event) =>
                            startPointerManipulation("resize", field.id, event)
                          }
                          onPointerMove={handlePointerMove}
                          onPointerUp={handlePointerUp}
                          onPointerCancel={handlePointerUp}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          {placementIssue && <p className="hb-error" role="alert">
            <Icon name="alertCircle" size="sm" /><span>{placementIssue}</span>
          </p>}
        </div>

        {/* Right: Field inspector */}
        <aside className="hb-card" aria-labelledby={inspectorHeadingId}>
          {selectedField ? (
            <>
              <h2 className="hb-h2" id={inspectorHeadingId}>
                {t("editor.inspectorHeading", {
                  fieldType: t(
                    FIELD_TOOL_MAP.get(selectedField.type)?.labelKey ??
                      "editor.fieldType.signature"
                  ),
                })}
              </h2>

              <div className="hb-field">
                <label className="hb-label" htmlFor={ownerSelectId}>
                  {t("editor.inspectorOwnerLabel")}
                </label>
                <select
                  id={ownerSelectId}
                  className="hb-select hb-select-full"
                  value={selectedField.signerId}
                  onChange={(event) => {
                    const nextOwner = event.target.value;
                    updateFields((prev) =>
                      prev.map((f) =>
                        f.id === selectedField.id
                          ? { ...f, signerId: nextOwner }
                          : f
                      )
                    );
                  }}
                >
                  {draft.signers.map((signer) => (
                    <option key={signer.id} value={signer.id}>
                      {signer.name}
                    </option>
                  ))}
                </select>
              </div>

              {selectedField.type === "signature" ? (
                <p className="hb-help">{t("editor.inspectorRequiredAlways")}</p>
              ) : (
                <label className="hb-check hb-switch-row">
                  <input
                    className="hb-switch"
                    type="checkbox"
                    role="switch"
                    checked={selectedField.required}
                    onChange={(event) => {
                      const required = event.target.checked;
                      updateFields((prev) =>
                        prev.map((f) =>
                          f.id === selectedField.id ? { ...f, required } : f
                        )
                      );
                    }}
                  />
                  <span>{t("editor.inspectorRequired")}</span>
                </label>
              )}

              {selectedField.type === "initials" ? (
                <Button
                  variant="secondary"
                  onClick={() => handleCopyInitialsToEveryPage(selectedField)}
                >
                  <Icon name="copy" />
                  <span>{t("editor.inspectorCopyInitials")}</span>
                </Button>
              ) : null}

              <Button
                variant="danger"
                onClick={() => handleDeleteField(selectedField.id)}
              >
                <Icon name="trash" />
                <span>{t("editor.inspectorDelete")}</span>
              </Button>
            </>
          ) : (
            <>
              <h2 className="hb-h2" id={inspectorHeadingId}>
                {t("editor.inspectorEmptyHeading")}
              </h2>
              <p className="hb-meta">{t("editor.inspectorEmptyBody")}</p>
            </>
          )}
        </aside>
      </div>

      {/* Page thumbnails */}
      <div className="hb-thumbs" role="navigation" aria-label={t("editor.pagesAriaLabel")}>
        {Array.from({ length: effectivePageCount }, (_, i) => i + 1).map((pageNum) => {
          const count = fields.filter((f) => f.rect.page === pageNum).length;
          return (
            <button
              key={pageNum}
              type="button"
              className="hb-thumbcell"
              aria-current={pageNum === safeCurrentPage ? "page" : undefined}
              onClick={() => setCurrentPage(pageNum)}
            >
              <DocThumb size="md" />
              <span>
                {count === 0
                  ? String(pageNum)
                  : count === 1
                    ? t("editor.thumbPageCountOne", { page: pageNum })
                    : t("editor.thumbPageCount", { page: pageNum, count })}
              </span>
            </button>
          );
        })}
      </div>

      {/* Validation banner */}
      {saveError ? <Banner className="hb-gap-top" tone="bad">{saveError}</Banner> : null}
      {dragHint ? (
        <Banner className="hb-gap-top" icon="info">
          {dragHint}
        </Banner>
      ) : null}

      {firstMissingSigner ? (
            <Banner
              className="hb-gap-top"
              tone="warn"
              title={
                isSelfMissing
                  ? t("editor.missingSigSelfTitle")
                  : t("editor.missingSigTitle", {
                      name: firstMissingSigner.name,
                    })
              }
              actions={
                <Button
                  variant="secondary"
                  onClick={() =>
                    void handlePlaceMissingSignature(firstMissingSigner)
                  }
                >
                  {t("editor.missingSigPlaceIt")}
                </Button>
              }
            >
              {isSelfMissing
                ? t("editor.missingSigSelfBody")
                : t("editor.missingSigBody")}
            </Banner>
      ) : (
        <Banner className="hb-gap-top" tone="good">
          {t("editor.allPlacedBanner")}
        </Banner>
      )}

      {/* Footer */}
      <div className="hb-foot">
        <Button variant="secondary" disabled={navigating} onClick={() => void leaveEditor("/agreements/new")}>
          <Icon name="arrowLeft" />
          <span>{t("wizard.back")}</span>
        </Button>

        <div className="hb-foot-end" aria-busy={savePending || navigating}>
          {firstMissingSigner ? (
            <span className="hb-meta">
              {member &&
              normalizeEmail(firstMissingSigner.email) ===
                normalizeEmail(member.email)
                ? t("editor.missingSigSelfFooterHint")
                : t("editor.missingSigFooterHint", {
                    name:
                      firstMissingSigner.name.split(/\s+/)[0] ??
                      firstMissingSigner.name,
                  })}
            </span>
          ) : null}
          <Button
            variant="primary"
            disabled={!signatureCheck.canProceed || Boolean(savedOverlap) || navigating}
            onClick={() => void leaveEditor("/agreements/new/review")}
          >
            <span>{t(navigating ? "b2.saving" : "editor.nextReview")}</span>
            <Icon name="arrowRight" />
          </Button>
        </div>
      </div>
    </AppShell>
  );
}
