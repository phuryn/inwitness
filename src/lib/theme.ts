export type ThemeChoice = "light" | "dark";

export const THEME_COOKIE_NAME = "inwitness-theme";

/**
 * Synchronous pre-paint script inserted into <head>.
 * Keeps <html data-theme> absent when no cookie is stored so
 * @media (prefers-color-scheme: dark) under :root:not([data-theme]) applies immediately,
 * and sets data-theme="light" | "dark" before first paint when a cookie exists.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var m=document.cookie.match(/(?:^|; )${THEME_COOKIE_NAME}=(light|dark)(?:;|$)/);if(m){document.documentElement.setAttribute("data-theme",m[1]);}}catch(e){}})();`;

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

export function getResolvedTheme(): ThemeChoice {
  if (typeof document === "undefined") {
    return "light";
  }
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "light" || attr === "dark") {
    return attr;
  }
  const fromCookie = readThemeCookie();
  if (fromCookie) {
    return fromCookie;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function applyThemeChoice(theme: ThemeChoice): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", theme);
  document.cookie = `${THEME_COOKIE_NAME}=${theme}; path=/; max-age=31536000; SameSite=Lax`;
}

export function toggleThemeChoice(): ThemeChoice {
  const current = getResolvedTheme();
  const next: ThemeChoice = current === "dark" ? "light" : "dark";
  applyThemeChoice(next);
  return next;
}
