"use client";

import { useState } from "react";
import { PdfPageCanvas } from "@/components/pdf/PdfPageCanvas";
import { useSharedPdfDocument } from "@/components/pdf/useSharedPdfDocument";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { FIELD_TOOLS } from "@/components/wizard/FieldEditorStep";
import { t } from "@/i18n";
import type { DraftFieldInput, FieldRectPdfPoints, FieldType } from "@/lib/data/types";
import { nextTemplateFieldRect, type TemplateDefinition, type ValueField } from "@/lib/domain/templates";
import { clampPdfRect, pdfRectToViewportRect } from "@/lib/pdf/geometry";
import type { RenderedPageMetrics } from "@/lib/pdf/viewer";

const dimensionKeys = ["x", "y", "width", "height"] as const;
type Placement = FieldType | "sender";
type Placed = DraftFieldInput | ValueField;

export function TemplateFieldEditor({ workspace, document, definition, onChange, disabled, saveError }: {
  workspace: string; document: { name: string; url: string }; definition: TemplateDefinition;
  onChange: (definition: TemplateDefinition) => void; disabled: boolean; saveError?: string;
}) {
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string>();
  const [placement, setPlacement] = useState<Placement>("signature");
  const [ownerId, setOwnerId] = useState("");
  const [metrics, setMetrics] = useState<RenderedPageMetrics | null>(null);
  const [fullPage, setFullPage] = useState<number>();
  const signers = definition.roles.filter(({ kind }) => kind === "signer");
  const owner = signers.find(({ id }) => id === ownerId) ?? signers[0];
  const items = [...definition.fields, ...definition.values];
  const selected = items.find(({ id }) => id === selectedId);
  const pdf = useSharedPdfDocument(document.url, async () => {
    const response = await fetch(document.url, { headers: { "x-inwitness-workspace": workspace }, cache: "no-store" });
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  });
  const current = metrics?.pageNumber === page ? metrics : null;
  const scale = current?.scale ?? 1;
  const pageSize = current && { width: current.widthPt, height: current.heightPt };

  function label(item: Placed) {
    return item.label ?? ("type" in item ? t(`editor.fieldType.${item.type}`) : t("templates.valueField"));
  }

  function addField() {
    if (!pageSize) return;
    const type = placement === "sender" ? "text" : placement;
    const rect = nextTemplateFieldRect(page, pageSize, type, items);
    setFullPage(rect ? undefined : page);
    if (!rect) return;
    const id = crypto.randomUUID();
    if (placement === "sender") {
      onChange({ ...definition, values: [...definition.values, { id, rect, label: t("templates.newValue") }] });
    } else if (owner) {
      onChange({ ...definition, fields: [...definition.fields, { id, rect, type, required: true, signerId: owner.id }] });
    }
    setSelectedId(id);
  }

  function updateField(item: Placed) {
    setFullPage(undefined);
    if ("type" in item) onChange({ ...definition, fields: definition.fields.map((field) => field.id === item.id ? item : field) });
    else onChange({ ...definition, values: definition.values.map((field) => field.id === item.id ? item : field) });
  }

  function move(item: Placed, rect: FieldRectPdfPoints) {
    if (pageSize) updateField({ ...item, rect: clampPdfRect(rect, pageSize, "type" in item ? item.type : "text") });
  }

  return <section className="hb-stack">
    <div className="hb-card">
      <div className="hb-card-head"><h2 className="hb-h2">{t("templates.fields")}</h2><span className="hb-meta">{document.name}</span></div>
      <p className="hb-help">{t("templates.overlayHelp")}</p>
      <div className="hb-row">
        <label className="hb-field hb-grow"><span className="hb-label">{t("templates.placing")}</span>
          <select className="hb-select" value={placement} onChange={(event) => {
            setFullPage(undefined);
            setPlacement(event.target.value as Placement);
          }}>
            {FIELD_TOOLS.map(({ type, labelKey }) => <option value={type} key={type}>{t(labelKey)}</option>)}
            <option value="sender">{t("templates.valueField")}</option>
          </select>
        </label>
        {placement !== "sender" && <label className="hb-field hb-grow"><span className="hb-label">{t("templates.fieldOwner")}</span>
          <select className="hb-select" value={owner?.id ?? ""} onChange={(event) => setOwnerId(event.target.value)}>
            {signers.map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
          </select>
        </label>}
        <Button className="hb-align-end" disabled={disabled || !pageSize || (!owner && placement !== "sender")} onClick={addField}>
          <Icon name="plus" />{t("templates.addField")}
        </Button>
      </div>
      <p className="hb-help">{t("templates.positionHelp")}</p>
      {fullPage === page && <p className="hb-error" role="alert">{t("templates.noFieldSpace")}</p>}
      {saveError && <p className="hb-error" role="alert">{saveError}</p>}
      {items.length > 0 && <div className="hb-row">{items.map((item) => <button key={item.id} type="button" className="hb-btn"
        aria-pressed={selectedId === item.id} onClick={() => { setSelectedId(item.id); setPage(item.rect.page); }}>{label(item)}</button>)}</div>}
      {selected && <div className="hb-stack-sm">
        <div className="hb-cols-2">
          <label className="hb-field"><span className="hb-label">{"type" in selected ? t("templates.fieldLabel") : t("templates.valueName")}</span>
            <input className="hb-input" maxLength={255} required={!("type" in selected)} value={selected.label ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                updateField("type" in selected ? { ...selected, label: value || undefined } : { ...selected, label: value });
              }} />
          </label>
          {"type" in selected && <label className="hb-field"><span className="hb-label">{t("templates.fieldOwner")}</span>
            <select className="hb-select" value={selected.signerId} onChange={(event) => updateField({ ...selected, signerId: event.target.value })}>
              {signers.map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
            </select>
          </label>}
        </div>
        <span className="hb-label">{t("templates.position", { page: selected.rect.page })}</span>
        <div className="hb-row">
          {dimensionKeys.map((key) => <label className="hb-field hb-points-field" key={key}>
            <span className="hb-label">{t(`templates.${key}`)}</span>
            <input className="hb-input" type="number" step="any" min={0} required disabled={!pageSize || page !== selected.rect.page}
              value={selected.rect[key]} onChange={(event) => updateField({ ...selected, rect: { ...selected.rect, [key]: Number(event.target.value) } })}
              onBlur={() => move(selected, selected.rect)} />
          </label>)}
        </div>
        <div className="hb-row">
          {"type" in selected && selected.type !== "signature" && <label className="hb-check">
            <input type="checkbox" checked={selected.required} onChange={(event) => updateField({ ...selected, required: event.target.checked })} />
            <span>{t("templates.required")}</span>
          </label>}
          <Button onClick={() => {
            setFullPage(undefined);
            onChange({ ...definition, fields: definition.fields.filter(({ id }) => id !== selected.id),
              values: definition.values.filter(({ id }) => id !== selected.id) });
            setSelectedId(undefined);
          }}>{t("templates.removeField")}</Button>
        </div>
      </div>}
    </div>
    <div className="hb-pdf-toolbar">
      <span className="hb-meta">{t("pdf.pageOfTotal", { page, total: pdf.pageCount || 1 })}</span>
      <div className="hb-pager">
        <Button variant="icon" aria-label={t("pdf.prevPage")} disabled={page <= 1} onClick={() => setPage(page - 1)}><Icon name="arrowLeft" /></Button>
        <Button variant="icon" aria-label={t("pdf.nextPage")} disabled={page >= pdf.pageCount} onClick={() => setPage(page + 1)}><Icon name="arrowRight" /></Button>
      </div>
    </div>
    <div className="hb-pdf-stage">
      <div className="hb-pdf-page-box">
        <PdfPageCanvas pdfDoc={pdf.doc} docStatus={pdf.status} docError={pdf.error} pageNumber={page}
          ariaLabel={t("pdf.pageOfTotal", { page, total: pdf.pageCount || 1 })} onPageChange={state => setMetrics(state.metrics)} />
        {pageSize && <div className="hb-pdf-overlay" onClick={(event) => {
          if (!selected || disabled || event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          move(selected, { ...selected.rect, page, x: (event.clientX - box.left) / scale,
            y: pageSize.height - (event.clientY - box.top) / scale - selected.rect.height });
        }}>
          {items.filter(({ rect }) => rect.page === page).map((item) => {
            const signerField = "type" in item;
            const roleIndex = signerField ? signers.findIndex(({ id }) => id === item.signerId) : -1;
            const role = signers[roleIndex];
            const selected = selectedId === item.id;
            return <button key={item.id} type="button"
              className={`hb-placed-field${signerField ? "" : " hb-placed-field-value"}${selected ? " hb-placed-field-selected" : ""}`}
              data-signer={role ? (roleIndex % 4) + 1 : undefined}
              aria-pressed={selected} style={pdfRectToViewportRect(item.rect, pageSize, scale)}
              onClick={() => setSelectedId(item.id)}>
              <span className="hb-placed-field-content">
                <span className="hb-fbox-label">{label(item)}</span>
                {role && <span className="hb-fbox-chip hb-fbox-role" title={role.label}><span>{role.label}</span></span>}
              </span>
            </button>;
          })}
        </div>}
      </div>
    </div>
  </section>;
}
