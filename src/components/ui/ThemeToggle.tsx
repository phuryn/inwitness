"use client";

import { useLayoutEffect } from "react";
import { t } from "@/i18n";
import { readThemeCookie, toggleThemeChoice } from "@/lib/theme";
import { Button } from "./Button";
import { Icon } from "./Icon";

export function ThemeToggle({ labelled = false, className }: { labelled?: boolean; className?: string }) {
  // Re-apply stored theme cookie if React Strict Mode remount clears html attributes in dev.
  useLayoutEffect(() => {
    const stored = readThemeCookie();
    if (stored) {
      document.documentElement.setAttribute("data-theme", stored);
    }
  }, []);

  return (
    <Button
      variant="icon"
      className={className}
      aria-label={t("common.switchTheme")}
      title={labelled ? undefined : t("common.switchTheme")}
      onClick={() => {
        toggleThemeChoice();
      }}
    >
      {labelled && <span>{t("common.switchTheme")}</span>}
      <Icon name="sun" className="hb-theme-icon-sun" />
      <Icon name="moon" className="hb-theme-icon-moon" />
    </Button>
  );
}
