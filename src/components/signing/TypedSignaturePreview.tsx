import { t } from "@/i18n";
import type { SignatureStyle } from "@/lib/domain/signature-styles";
import type { readSignatureFonts } from "@/lib/pdf/signature-layout";
import { layoutTypedPreview } from "@/lib/pdf/typed-signature-preview";

function Word({ fonts, style, text, top, height, size }: {
  fonts: ReturnType<typeof readSignatureFonts>; style: SignatureStyle;
  text: string; top: number; height: number; size: number;
}) {
  const word = layoutTypedPreview(fonts, style, text, { width: 312, height }, size);
  return <g transform={`translate(${word.x + 14} ${word.y + top}) scale(${word.scale} ${-word.scale})`}>
    {word.paths.map(({ d, x, y, unit }, i) => <path key={i} d={d} transform={`translate(${x} ${y}) scale(${unit})`} />)}
  </g>;
}

export function TypedSignaturePreview({ fonts, style, name, initials }: {
  fonts: ReturnType<typeof readSignatureFonts>; style: SignatureStyle; name: string; initials: string;
}) {
  return <svg className="hb-adopt-typed-preview" role="img" aria-label={t("sign.adopt.preview", { name, initials })}
    viewBox="0 0 340 126">
    <Word fonts={fonts} style={style} text={name} top={8} height={70} size={49} />
    <Word fonts={fonts} style={style} text={initials} top={79} height={35} size={27} />
  </svg>;
}
