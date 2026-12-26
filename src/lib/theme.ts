export type ThemeChoice = "light" | "dark";

export const THEME_COOKIE_NAME = "inwitness-theme";

export function readThemeCookie(cookieString?: string): ThemeChoice | null {
  const source =
    cookieString ?? (typeof document !== "undefined" ? document.cookie : "");
  const match = source.match(
    new RegExp(`(?:^|; )${THEME_COOKIE_NAME}=(light|dark)(?:;|$)`)
  );
  if (match && (match[1] === "light" || match[1] === "dark")) {
    return match[1];
  }
  return null;
}

function getDeviceTheme(): ThemeChoice {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function getResolvedTheme(): ThemeChoice {
  if (typeof document === "undefined") return "light";
  const attr = document.documentElement.getAttribute("data-theme");
  return attr === "light" || attr === "dark" ? attr : readThemeCookie() ?? getDeviceTheme();
}

export function applyThemeChoice(theme: ThemeChoice): void {
  if (typeof document === "undefined") return;
  if (theme === getDeviceTheme()) {
    document.documentElement.removeAttribute("data-theme");
    document.cookie = `${THEME_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
    return;
  }
  document.documentElement.setAttribute("data-theme", theme);
  document.cookie = `${THEME_COOKIE_NAME}=${theme}; path=/; max-age=31536000; SameSite=Lax`;
}

export function toggleThemeChoice(): ThemeChoice {
  const current = getResolvedTheme();
  const next: ThemeChoice = current === "dark" ? "light" : "dark";
  applyThemeChoice(next);
  return next;
}
