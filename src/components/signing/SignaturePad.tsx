"use client";

import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/Button";
import { t } from "@/i18n";
import { DRAWING_BOXES, DRAWING_LIMITS, DRAWING_POINTERS, type DrawingInput,
  type DrawingPoint, type DrawingStrokes, type DrawingTarget } from "@/lib/domain/drawn-signature";

// Account for at most 11 ASCII bytes per point including commas, plus the array brackets.
const padPointLimit = Math.min(DRAWING_LIMITS.totalPoints,
  Math.floor((DRAWING_LIMITS.strokeBytes - 3 * DRAWING_LIMITS.strokes - 2) / 11));

function resample(stroke: DrawingPoint[], size: number) {
  if (stroke.length <= size) return stroke;
  return Array.from({ length: size }, (_, i) => stroke[Math.round(i * (stroke.length - 1) / (size - 1))]);
}

function limitPoints(strokes: DrawingStrokes) {
  return strokes.reduce((total, stroke) => total + stroke.length, 0) <= padPointLimit
    ? strokes : strokes.map((stroke) => resample(stroke, Math.max(2, Math.floor(stroke.length * 0.75))));
}

function appendPoint(strokes: DrawingStrokes, point: DrawingPoint) {
  const last = strokes.at(-1)!;
  if (last.at(-1)?.every((value, i) => value === point[i])) return strokes;
  const added = [...last, point];
  const next = added.length > DRAWING_LIMITS.pointsPerStroke
    ? resample(added, Math.floor(DRAWING_LIMITS.pointsPerStroke * 0.75)) : added;
  return limitPoints([...strokes.slice(0, -1), next]);
}

function smoothPath(strokes: DrawingStrokes) {
  return strokes.map(([start, ...points]) => {
    let path = `M ${start.join(" ")}`;
    for (const [i, point] of points.entries()) {
      const next = points[i + 1];
      path += next ? ` Q ${point.join(" ")} ${(point[0] + next[0]) / 2} ${(point[1] + next[1]) / 2}`
        : ` L ${point.join(" ")}`;
    }
    return points.length ? path : `${path} l 0.1 0`;
  }).join(" ");
}

function viewport(target: DrawingTarget, width: number, height: number) {
  const box = DRAWING_BOXES[target];
  if (!width || !height) return { x: 0, y: 0, ...box };
  const scale = Math.min(box.width / width, box.height / height);
  return { x: (box.width - width * scale) / 2, y: (box.height - height * scale) / 2,
    width: width * scale, height: height * scale };
}

export function SignaturePad({ target, value, disabled, onChange }: {
  target: DrawingTarget; value?: DrawingInput; disabled: boolean; onChange: (input?: DrawingInput) => void;
}) {
  const instructions = useId();
  const pad = useRef<SVGSVGElement>(null);
  const pointer = useRef<number | null>(null);
  const current = useRef(value);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const element = pad.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setDimensions(entry.contentRect));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const coarse = matchMedia("(pointer: coarse)");
    const update = () => setTouch(coarse.matches);
    update();
    coarse.addEventListener("change", update);
    return () => coarse.removeEventListener("change", update);
  }, []);

  const view = viewport(target, dimensions.width, dimensions.height);
  const label = t(target === "signature" ? "sign.adopt.signaturePad" : "sign.adopt.initialsPad");
  const update = (input?: DrawingInput) => { current.current = input; onChange(input); };
  function toPoint(event: PointerEvent<SVGSVGElement>): DrawingPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    const area = viewport(target, rect.width, rect.height);
    const unit = (value: number, size: number) => size ? Math.min(1, Math.max(0, value / size)) : 0;
    return [Math.round(area.x + unit(event.clientX - rect.left, rect.width) * area.width),
      Math.round(area.y + unit(event.clientY - rect.top, rect.height) * area.height)];
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    if (disabled || pointer.current !== null || event.button !== 0) return;
    const pointerType = DRAWING_POINTERS.find((type) => type === event.pointerType);
    if (!pointerType) return;
    pointer.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const existing = current.current?.strokes ?? [];
    const strokes = limitPoints([...existing.slice(-(DRAWING_LIMITS.strokes - 1)), [toPoint(event)]]);
    update({ pointerType, strokes });
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (disabled || pointer.current !== event.pointerId || !current.current) return;
    update({ ...current.current, strokes: appendPoint(current.current.strokes, toPoint(event)) });
  }
  function end(event: PointerEvent<SVGSVGElement>) {
    if (pointer.current !== event.pointerId) return;
    if (event.type === "pointerup") move(event);
    pointer.current = null;
  }

  return (
    <div className={`hb-adopt-pad-group${target === "initials" ? " hb-adopt-pad-group-small" : ""}`}>
      {target === "initials" ? <span className="hb-label">{t("editor.fieldType.initials")}</span> : null}
      <svg ref={pad} role="img" aria-label={label} aria-describedby={instructions}
        className={`hb-adopt-pad${target === "initials" ? " hb-adopt-pad-small" : ""}`}
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
        <line x1={view.x + view.width * 0.05} x2={view.x + view.width * 0.95}
          y1={view.y + view.height * 0.76} y2={view.y + view.height * 0.76} className="hb-adopt-pad-rule" />
        <path d={smoothPath(value?.strokes ?? [])} className="hb-adopt-pad-ink" />
      </svg>
      <div className="hb-adopt-pad-controls">
        <span className={target === "initials" ? "hb-sr" : "hb-help"} id={instructions}>
          {t(touch ? "sign.adopt.drawTouch" : "sign.adopt.drawPointer")}
          <span className="hb-sr"> {t("sign.adopt.drawInstructions")}</span>
        </span>
        <Button variant="secondary" disabled={disabled || !value?.strokes.length} aria-label={t(
          target === "signature" ? "sign.adopt.clearSignature" : "sign.adopt.clearInitials",
        )} onClick={() => { pointer.current = null; update(); }}>{t("sign.adopt.clear")}</Button>
      </div>
    </div>
  );
}
