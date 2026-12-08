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
  mark: string;
  strokes?: DrawingStrokes;
};

export function SignatureStampPreview(props: StampPreviewProps) {
  const { strokes, rect, mark } = props;
  if (!strokes) return <TypedStampPreview {...props} />;
  const { x, y, scale, weight } = drawingPlacement(strokes, rect.width, rect.height - signatureFieldBand(rect.height));
  return <svg aria-hidden="true" className="hb-signature-stamp" viewBox={`0 0 ${rect.width} ${rect.height}`}>
    <path d={drawingPath(strokes)} className="hb-drawn-stamp-ink" strokeWidth={weight / scale}
      transform={`translate(${x} ${y}) scale(${scale})`} />
    <text className="hb-signature-stamp-mark" x={2} y={rect.height - 2} fontSize={Math.min(5, rect.height / 4)}>{mark}</text>
  </svg>;
}

function TypedStampPreview({ rect, type, style, text, mark }: StampPreviewProps) {
  const [stamp, setStamp] = useState<{
    layout: SignatureLayout["layoutSignature"]; fonts: ReturnType<typeof readSignatureFonts>;
    style: SignatureStyle; text: string;
  }>();
  const selectedStyle = style ?? "script";
  useEffect(() => {
    if (!text) return;
    let active = true;
    void Promise.all([import("@/lib/pdf/signature-layout"), import("@/lib/pdf/preview-fonts")])
      .then(async ([metrics, preview]) => {
        const fonts = await preview.loadSignaturePreviewFonts(selectedStyle, text, true);
        if (active) setStamp({ layout: metrics.layoutSignature, fonts, style: selectedStyle, text });
      }).catch(() => undefined);
    return () => { active = false; };
  }, [selectedStyle, text]);

  if (stamp?.style !== selectedStyle || stamp.text !== text) return null;
  const layout = stamp.layout(stamp.fonts, rect, type, selectedStyle, text, mark);
  return (
    <svg aria-hidden="true" className="hb-signature-stamp" viewBox={`0 0 ${rect.width} ${rect.height}`}>
      {[...layout.signature, layout.mark].map((run, index) => {
        let advance = 0;
        const scale = run.size / run.unitsPerEm;
        return (
          <g key={index} className={run === layout.mark ? "hb-signature-stamp-mark" : undefined}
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
