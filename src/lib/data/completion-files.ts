export type CompletionFile = "signed" | "certificate" | "combined";

export function completionFileName(title: string, reference: string, file: CompletionFile) {
  if (file === "certificate") return `Certificate_${reference}.pdf`;
  const name = title.toWellFormed().normalize("NFC").replace(/\.pdf$/iu, "")
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "_").trim()
    .replace(/^[. ]+|[. ]+$/gu, "");
  const stem = [...name].slice(0, 120).join("") || reference;
  return stem + (file === "signed" ? "_signed.pdf" : "_signed_with_certificate.pdf");
}

export function completionFileKind(value: string | null): CompletionFile | undefined {
  switch (value) {
    case null:
    case "signed": return "signed";
    case "certificate":
    case "combined": return value;
    default: return undefined;
  }
}

export function completionFileHref(base: string, file: CompletionFile) {
  return `${base}?file=${file}`;
}
