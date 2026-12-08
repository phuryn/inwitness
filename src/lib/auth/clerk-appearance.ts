/**
 * Shared Clerk appearance config dressed strictly through Paper and ink CSS
 * custom properties (`--hb-clerk-*` aliases in `design/tokens.css`, so nothing
 * collides with Clerk's own custom property names).
 *
 * `colorBorder` receives full-strength `--hb-color-ink` because Clerk fades
 * `colorBorder` to 7-11% opacity; inputs and both social button variants
 * (`socialButtonsBlockButton` and `socialButtonsIconButton`) also take explicit
 * kit classes for 3:1 resting edges in both light and dark themes.
 */
export const clerkAppearance = {
  variables: {
    colorPrimary: "var(--hb-clerk-primary)",
    colorTextOnPrimaryBackground: "var(--hb-clerk-on-primary)",
    colorBackground: "var(--hb-clerk-bg)",
    colorText: "var(--hb-clerk-text)",
    colorTextSecondary: "var(--hb-clerk-muted)",
    colorInputBackground: "var(--hb-clerk-input-bg)",
    colorInputText: "var(--hb-clerk-text)",
    colorBorder: "var(--hb-clerk-border)",
    colorNeutral: "var(--hb-clerk-text)",
    colorDanger: "var(--hb-clerk-danger)",
    colorSuccess: "var(--hb-clerk-good)",
    fontFamily: "var(--hb-font-ui)",
    borderRadius: "var(--hb-radius-btn)",
  },
  elements: {
    card: "hb-clerk-card",
    formFieldInput: "hb-clerk-input",
    socialButtonsBlockButton: "hb-clerk-social-btn",
    socialButtonsIconButton: "hb-clerk-social-btn",
    formButtonPrimary: "hb-clerk-primary-btn",
    organizationSwitcherTrigger: "hb-clerk-switcher-btn",
  },
} as const;
