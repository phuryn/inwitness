import { t } from "@/i18n";

// Match the platform before the browser. Chrome and Edge also advertise
// Safari compatibility, and iOS browsers use their own product tokens.
export function evidenceDevice(agent: string | null) {
  if (!agent?.startsWith("Mozilla/5.0")) return t("evidence.deviceUnknown");
  const platform = /\biPhone\b/.test(agent) ? "iPhone"
    : /\biPad\b/.test(agent) ? "iPad"
    : /\bAndroid\b/.test(agent) ? "Android"
    : /\bWindows NT\b/.test(agent) ? "Windows"
    : /\bMacintosh\b/.test(agent) ? "macOS"
    : /\bLinux\b/.test(agent) ? "Linux" : undefined;
  if (!platform) return t("evidence.deviceUnknown");
  const safari = /\bVersion\/(\d{1,4})(?:\.\d+)*\b.*\bSafari\//.exec(agent);
  const browser = /\b(?:Edg|EdgA|EdgiOS|Edge)\//.test(agent) ? "Edge"
    : /\bOPR\//.test(agent) ? "Opera"
    : /\bSamsungBrowser\//.test(agent) ? "Samsung Internet"
    : /\b(?:Chrome|CriOS)\//.test(agent) ? "Chrome"
    : /\b(?:Firefox|FxiOS)\//.test(agent) ? "Firefox"
    : safari ? t("evidence.safariVersion", { version: safari[1] })
    : /\bVersion\/\d{5,}(?:\.\d+)*\b.*\bSafari\//.test(agent) ? t("evidence.safari") : undefined;
  return browser ? t("evidence.device", { browser, platform }) : t("evidence.deviceUnknown");
}
