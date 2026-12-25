"use client";

import { useEffect, useState } from "react";
import type { FieldRectPdfPoints, SignatureStyle } from "@/lib/data";
import { drawingPath, drawingPlacement, type DrawingStrokes } from "@/lib/domain/drawn-signature";
import { measureSourceSans3WidthPt, signatureFieldBand } from "@/lib/pdf/fit";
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

export function SignatureStampPreview(props: StampPreviewProps) {
  const { strokes, rect, mark } = props;
  if (!strokes) return <TypedStampPreview {...props} />;
  const band = mark ? signatureFieldBand(rect.height) : 0;
  const markSize = mark ? Math.min(7.5, band * 0.75, (rect.width - 4) / measureSourceSans3WidthPt(mark, 1)) : 0;
  const { x, y, scale, weight } = drawingPlacement(strokes, rect.width, rect.height, band);
  const className = mark ? "hb-signature-stamp" : "hb-fbox-stamp";
  return <svg aria-hidden="true" className={className} viewBox={`0 0 ${rect.width} ${rect.height}`}>
    <path d={drawingPath(strokes)} className="hb-drawn-stamp-ink" strokeWidth={weight / scale}
      transform={`translate(${x} ${y}) scale(${scale})`} />
    {mark && <text className="hb-signature-stamp-mark" x={2} y={rect.height - band / 4}
      fontSize={markSize}>{mark}</text>}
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
        const fonts = await preview.loadSignaturePreviewFonts(selectedStyle, text, Boolean(mark));
        if (active) setStamp({ layout: metrics.layoutSignature, fonts, style: selectedStyle, text });
      }).catch(() => undefined);
    return () => { active = false; };
  }, [selectedStyle, text, mark]);

  if (stamp?.style !== selectedStyle || stamp.text !== text) return null;
  const { signature, mark: proof } = stamp.layout(stamp.fonts, rect, type, selectedStyle, text, mark);
  return (
    <svg aria-hidden="true" className={mark ? "hb-signature-stamp" : "hb-fbox-stamp"} viewBox={`0 0 ${rect.width} ${rect.height}`}>
      {(proof ? [...signature, proof] : signature).map((run, index) => {
        let advance = 0;
        const scale = run.size / run.unitsPerEm;
        return (
          <g key={index} className={run === proof ? "hb-signature-stamp-mark" : undefined}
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
