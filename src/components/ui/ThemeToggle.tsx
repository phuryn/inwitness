"use client";

import { t } from "@/i18n";
import { toggleThemeChoice } from "@/lib/theme";
import { Icon } from "./Icon";

export function ThemeToggle({ labelled = false, className }: { labelled?: boolean; className?: string }) {
  const darkAction = t("common.switchToDarkTheme");
  const lightAction = t("common.switchToLightTheme");
  const labelClass = labelled ? "" : " hb-sr";

  return (
    <button
      type="button"
      className={className ? `hb-btn hb-btn-icon ${className}` : "hb-btn hb-btn-icon"}
      onClick={() => {
        toggleThemeChoice();
      }}
    >
      <span className={`hb-theme-when-light${labelClass}`} title={darkAction}>{darkAction}</span>
      <span className={`hb-theme-when-dark${labelClass}`} title={lightAction}>{lightAction}</span>
      <Icon name="sun" className="hb-theme-when-dark" />
      <Icon name="moon" className="hb-theme-when-light" />
    </button>
  );
}
