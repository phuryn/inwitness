"use client";

import { useEffect, useState } from "react";
import type { FieldRectPdfPoints, SignatureStyle } from "@/lib/data";
import { drawingPath, drawingPlacement, type DrawingStrokes } from "@/lib/domain/drawn-signature";
import { signatureFieldBand } from "@/lib/pdf/fit";
import type { readSignatureFonts } from "@/lib/pdf/signature-layout";

type SignatureLayout = typeof import("@/lib/pdf/signature-layout");

type StampPreviewProps = {
  rect: FieldRectPdfPoints;
  type: "signature" | "initials";
  style?: SignatureStyle | null;
  text: string;
  mark?: string;
  strokes?: DrawingStrokes;
};

export function SignatureStampPreview({ rect, type, style, text, mark, strokes }: StampPreviewProps) {
  const [stamp, setStamp] = useState<{
    metrics: SignatureLayout; fonts: ReturnType<typeof readSignatureFonts>;
    style: SignatureStyle; typedText: string; hasProof: boolean;
  }>();
  const selectedStyle = style ?? "script";
  const typedText = strokes ? "" : text;
  const hasProof = Boolean(mark);
  useEffect(() => {
    if (!typedText && !hasProof) return;
    let active = true;
    void Promise.all([import("@/lib/pdf/signature-layout"), import("@/lib/pdf/preview-fonts")])
      .then(async ([metrics, preview]) => {
        const fonts = await preview.loadSignaturePreviewFonts(selectedStyle, typedText, hasProof);
        if (active) setStamp({ metrics, fonts, style: selectedStyle, typedText, hasProof });
      }).catch(() => undefined);
    return () => { active = false; };
  }, [selectedStyle, typedText, hasProof]);

  const loaded = stamp?.style === selectedStyle && stamp.typedText === typedText && stamp.hasProof === hasProof
    ? stamp : undefined;
  if (!strokes && (!loaded || !typedText)) return null;
  const proof = loaded && mark ? loaded.metrics.layoutSignatureProof(loaded.fonts.sans, rect, mark) : undefined;
  const band = proof?.band ?? (mark ? signatureFieldBand(rect.height) : 0);
  const signature = !strokes && loaded
    ? loaded.metrics.layoutSignature(loaded.fonts, rect, type, selectedStyle, typedText, band) : [];
  const drawing = strokes && drawingPlacement(strokes, rect.width, rect.height, band);
  const proofRuns = proof?.runs ?? [];
  return (
    <svg aria-hidden="true" className={mark ? "hb-signature-stamp" : "hb-fbox-stamp"} viewBox={`0 0 ${rect.width} ${rect.height}`}>
      {strokes && drawing && <path d={drawingPath(strokes)} className="hb-drawn-stamp-ink"
        strokeWidth={drawing.weight / drawing.scale}
        transform={`translate(${drawing.x} ${drawing.y}) scale(${drawing.scale})`} />}
      {[...signature, ...proofRuns].map((run, index) => {
        let advance = 0;
        const scale = run.size / run.unitsPerEm;
        return (
          <g key={index} className={index >= signature.length ? "hb-signature-stamp-mark" : undefined}
            transform={`translate(${run.x} ${rect.height - run.baseline}) scale(${scale} ${-scale})`}>
            {run.glyphs.map((glyph, position) => {
              const x = advance;
              advance += glyph.advanceWidth;
              return <path key={position} d={glyph.path.toSVG()} transform={`translate(${x} 0)`} />;
            })}
          </g>
        );
      })}
    </svg>
  );
}
