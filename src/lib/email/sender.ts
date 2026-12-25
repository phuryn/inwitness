import { t } from "@/i18n";

export const INWITNESS_NOTIFICATION_ADDRESS = "notifications@inwitness.app";

export function signingFromName(original: string): string {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(original)) return "";
  const name = original.normalize("NFC").trim();
  const comparable = name.normalize("NFKC");
  if (!name || [...name].length > 48 || /[@"]|(?!\u2019)[\p{Pi}\p{Pf}]/u.test(comparable) ||
      /(?:[a-z][a-z0-9+.-]*:\/\/|\b(?:https?|ftp|mailto|data):)/iu.test(comparable) ||
      /[\p{L}\p{N}-]+[.\u3002][\p{L}\p{N}-]*\p{L}/u.test(comparable) ||
      /(?<![\p{L}\p{N}])inwitness(?![\p{L}\p{N}])/iu.test(comparable)) return "";
  return name;
}

export function signingFromDisplay(name: string) {
  const safe = signingFromName(name);
  return safe ? t("emails.fromViaInwitness", { name: safe }) : t("app.name");
}

export function signingPostmarkFrom(address: string, name: string) {
  const display = signingFromDisplay(name).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${display}" <${address}>`;
}
