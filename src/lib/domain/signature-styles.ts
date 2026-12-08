export const HANDWRITING_STYLES = [
  "allura", "great-vibes", "dancing-script", "caveat", "parisienne", "alex-brush", "sacramento", "pinyon-script",
] as const;
export const SIGNATURE_STYLES = ["script", "serif", "print", ...HANDWRITING_STYLES] as const;
export type HandwritingStyle = typeof HANDWRITING_STYLES[number];
export type SignatureStyle = typeof SIGNATURE_STYLES[number];

export function isSignatureStyle(value: unknown): value is SignatureStyle {
  return SIGNATURE_STYLES.some((style) => style === value);
}

export function isHandwritingStyle(value: SignatureStyle): value is HandwritingStyle {
  return HANDWRITING_STYLES.some((style) => style === value);
}

export const signatureStyleLabel = {
  script: "mySignature.style.script",
  serif: "mySignature.style.serif",
  print: "mySignature.style.print",
  allura: "mySignature.style.allura",
  "great-vibes": "mySignature.style.greatVibes",
  "dancing-script": "mySignature.style.dancingScript",
  caveat: "mySignature.style.caveat",
  parisienne: "mySignature.style.parisienne",
  "alex-brush": "mySignature.style.alexBrush",
  sacramento: "mySignature.style.sacramento",
  "pinyon-script": "mySignature.style.pinyonScript",
} as const satisfies Record<SignatureStyle, string>;
