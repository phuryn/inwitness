import { afterEach, expect, it, vi } from "vitest";
import { getResolvedTheme, readThemeCookie, THEME_COOKIE_NAME, toggleThemeChoice } from "@/lib/theme";

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.cookie = `${THEME_COOKIE_NAME}=; path=/; max-age=0`;
  vi.unstubAllGlobals();
});

it.each(["light", "dark"] as const)("persists an override and returns to following a %s device", (device) => {
  let systemTheme = device;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-color-scheme: dark)" && systemTheme === "dark" }));
  const root = document.documentElement;
  const override = device === "dark" ? "light" : "dark";

  expect(toggleThemeChoice()).toBe(override);
  expect(root).toHaveAttribute("data-theme", override);
  expect(readThemeCookie()).toBe(override);

  expect(toggleThemeChoice()).toBe(device);
  expect(readThemeCookie()).toBeNull();
  expect(root).not.toHaveAttribute("data-theme");

  systemTheme = override;
  expect(getResolvedTheme()).toBe(override);
});
