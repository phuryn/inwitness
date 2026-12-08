"use client";

import { useLayoutEffect } from "react";
import { t } from "@/i18n";
import { readThemeCookie, toggleThemeChoice } from "@/lib/theme";
import { Button } from "./Button";
import { Icon } from "./Icon";

export function ThemeToggle() {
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
      aria-label={t("common.switchTheme")}
      onClick={() => {
        toggleThemeChoice();
      }}
    >
      <Icon name="sun" className="hb-theme-icon-sun" />
      <Icon name="moon" className="hb-theme-icon-moon" />
    </Button>
  );
}
