import fs from "node:fs";
import path from "node:path";
import postcss, { type AtRule, type Declaration, type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const ROOT_DIR = path.resolve(__dirname, "..");
const TOKENS_PATH = path.join(ROOT_DIR, "design", "tokens.css");
const KIT_PATH = path.join(ROOT_DIR, "design", "kit.css");

it("uses the same weight for both segment states and marks selection with an underline", () => {
  const kit = postcss.parse(fs.readFileSync(KIT_PATH, "utf8"));
  const selected: Rule[] = [];
  kit.walkRules((rule) => {
    if (rule.selector.includes(".hb-seg-item") && /aria-(pressed|selected)/.test(rule.selector)) selected.push(rule);
  });
  expect(selected).toHaveLength(1);
  expect(selected[0].nodes).toContainEqual(expect.objectContaining({ prop: "text-decoration", value: "underline" }));
  expect(selected[0].nodes).not.toContainEqual(expect.objectContaining({ prop: "font-weight" }));
});

it("gives both guide note tones a neutral border and keeps their icon tones", () => {
  const kit = postcss.parse(fs.readFileSync(KIT_PATH, "utf8"));
  const properties = new Map<string, string>();
  kit.walkRules((rule) => {
    if (rule.selector.startsWith(".hb-guide-note")) {
      rule.walkDecls((decl) => { properties.set(`${rule.selector}:${decl.prop}`, decl.value); });
    }
  });
  expect([...properties.keys()].filter((key) => key.includes(":border"))).toEqual([
    ".hb-guide-note:border", ".hb-guide-note:border-radius",
  ]);
  expect(properties.get(".hb-guide-note:border")).toBe("var(--hb-border) solid var(--hb-color-line)");
  expect(properties.get(".hb-guide-note:border-radius")).toBe("var(--hb-radius-md)");
  expect(properties.get(".hb-guide-note>.hb-icon:color")).toBe("var(--hb-color-accent)");
  expect(properties.get(".hb-guide-note[data-tone=caution]>.hb-icon:color")).toBe("var(--hb-color-warn)");
});

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function parseHex(hex: string): [number, number, number] {
  const raw = hex.replace("#", "").trim();
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Paper and ink tokens (design/tokens.css)", () => {
  const css = fs.readFileSync(TOKENS_PATH, "utf8");
  const root = postcss.parse(css);

  function collectProps(rule: Rule): Record<string, string> {
    const props: Record<string, string> = {};
    rule.walkDecls((decl) => {
      props[decl.prop] = decl.value;
    });
    return props;
  }

  let lightTokens: Record<string, string> = {};
  let darkAttrTokens: Record<string, string> = {};
  let darkMediaTokens: Record<string, string> = {};

  root.each((node) => {
    if (node.type === "rule") {
      if (node.selector.trim() === ":root") {
        lightTokens = collectProps(node);
      } else if (node.selector.trim() === ":root[data-theme=dark]") {
        darkAttrTokens = collectProps(node);
      }
    } else if (
      node.type === "atrule" &&
      node.name === "media" &&
      node.params.replace(/\s+/g, "").includes("prefers-color-scheme:dark")
    ) {
      node.walkRules((rule) => {
        if (rule.selector.trim() === ":root:not([data-theme])") {
          darkMediaTokens = collectProps(rule);
        }
      });
    }
  });

  it("scopes light and both dark sets directly on :root without descendant .look-paper-ink", () => {
    expect(css).not.toContain(".look-paper-ink");
    expect(Object.keys(lightTokens).length).toBeGreaterThan(80);
    expect(Object.keys(darkAttrTokens).length).toBeGreaterThan(40);
    expect(Object.keys(darkMediaTokens).length).toBeGreaterThan(40);
  });

  it("keeps both dark token blocks identical name for name and value for value", () => {
    expect(Object.keys(darkAttrTokens).sort()).toEqual(
      Object.keys(darkMediaTokens).sort()
    );
    for (const [name, value] of Object.entries(darkAttrTokens)) {
      expect(darkMediaTokens[name], `mismatch on ${name}`).toBe(value);
    }
  });

  it("declares the required kit token floor", () => {
    const requiredTokens = [
      "--hb-font-ui",
      "--hb-font-doc",
      "--hb-font-sig",
      "--hb-text-xs",
      "--hb-text-sm",
      "--hb-text-md",
      "--hb-text-lg",
      "--hb-text-xl",
      "--hb-leading-tight",
      "--hb-leading-normal",
      "--hb-weight-regular",
      "--hb-weight-semibold",
      "--hb-space-1",
      "--hb-space-4",
      "--hb-radius-btn",
      "--hb-radius-lg",
      "--hb-shadow-1",
      "--hb-shadow-2",
      "--hb-dur-fast",
      "--hb-ease",
      "--hb-z-sticky",
      "--hb-z-overlay",
      "--hb-control-h",
      "--hb-icon-md",
      "--hb-icon-stroke",
      "--hb-page-max",
      "--hb-main-max",
    ];
    for (const name of requiredTokens) {
      expect(lightTokens[name], `missing token ${name}`).toBeTruthy();
    }
    expect(lightTokens["--hb-control-h"]).toBe("44px");
  });

  it("meets WCAG text (4.5:1) and edge (3:1) contrast floors in light and dark sets", () => {
    const mergedDark = { ...lightTokens, ...darkAttrTokens };

    const textPairs: Array<[string, string]> = [
      ["--hb-color-ink", "--hb-color-bg"],
      ["--hb-color-ink", "--hb-color-rail"],
      ["--hb-color-muted", "--hb-color-bg"],
      ["--hb-color-muted", "--hb-color-current"],
      ["--hb-color-muted", "--hb-color-surface"],
      ["--hb-color-accent", "--hb-color-bg"],
      ["--hb-color-accent", "--hb-color-accent-wash"],
      ["--hb-color-on-accent", "--hb-color-accent-fill"],
      ["--hb-color-danger", "--hb-color-raised"],
      ["--hb-color-good", "--hb-color-good-wash"],
      ["--hb-color-wait", "--hb-color-wait-wash"],
      ["--hb-color-warn", "--hb-color-warn-wash"],
      ["--hb-color-paper-ink", "--hb-color-paper"],
      ["--hb-color-paper-muted", "--hb-color-paper"],
      ["--hb-color-paper-accent", "--hb-color-paper"],
      ["--hb-color-s1-ink", "--hb-color-s1-wash"],
      ["--hb-color-s2-ink", "--hb-color-s2-wash"],
    ];

    const edgePairs: Array<[string, string]> = [
      ["--hb-color-edge", "--hb-color-bg"],
      ["--hb-color-edge", "--hb-color-rail"],
      ["--hb-color-edge", "--hb-color-raised"],
      ["--hb-color-focus", "--hb-color-bg"],
      ["--hb-color-focus", "--hb-color-surface"],
      ["--hb-color-paper-accent", "--hb-color-paper"],
      ["--hb-color-current-mark", "--hb-color-current"],
      ["--hb-color-danger", "--hb-color-raised"],
    ];

    for (const [themeName, tokens] of [
      ["light", lightTokens],
      ["dark", mergedDark],
    ] as const) {
      for (const [fg, bg] of textPairs) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        expect(
          ratio,
          `${themeName} text contrast ${fg} on ${bg}`
        ).toBeGreaterThanOrEqual(4.5);
      }
      for (const [fg, bg] of edgePairs) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        expect(
          ratio,
          `${themeName} edge contrast ${fg} on ${bg}`
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("Paper and ink primitives (design/kit.css)", () => {
  const css = fs.readFileSync(KIT_PATH, "utf8");
  const root = postcss.parse(css);

  it("contains zero raw colour literals", () => {
    const colorLiteralPattern =
      /(#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(|\boklab\s*\()/;
    root.walkDecls((decl) => {
      expect(
        decl.value,
        `colour literal in ${decl.parent?.toString()} -> ${decl.prop}: ${decl.value}`
      ).not.toMatch(colorLiteralPattern);
    });
  });

  it("sets overflow-wrap: anywhere on :root outside media queries and refuses truncation or overflow-x: hidden", () => {
    let hasRootAnywhere = false;

    const allowedNowrapSelectors = new Set([
      ".hb-token",
      ".hb-sr",
      ".hb-topbar .hb-product-name",
      ".hb-site-head-inner .hb-product-name",
      ".hb-btn",
      ".hb-site-head-inner .hb-btn",
      ".hb-mobile-row .hb-btn",
      ".hb-count",
      ".hb-count-quiet",
      ".hb-seg-item",
      ".hb-tag",
      ".hb-av",
      ".hb-table th",
      ".hb-cell-end",
      ".hb-fbox-chip",
      ".hb-sig",
      ".hb-guide",
      ".hb-step",
      // Miniature visual picture of the scaled PDF page; full wrapping values sit in the 44 px list below (design/README.md).
      ".hb-placed-field",
      ".hb-placed-field .hb-fbox-label",
    ]);

    root.walkDecls((decl: Declaration) => {
      const parentRule = decl.parent as Rule | undefined;
      const selector = parentRule?.selector?.trim() ?? "";
      const insideMedia = Boolean(
        parentRule?.parent &&
          (parentRule.parent as AtRule).type === "atrule" &&
          (parentRule.parent as AtRule).name === "media"
      );

      if (
        selector === ":root" &&
        !insideMedia &&
        decl.prop === "overflow-wrap" &&
        decl.value === "anywhere"
      ) {
        hasRootAnywhere = true;
      }

      if (decl.prop === "overflow-wrap") {
        expect(decl.value, `weak wrap on ${selector}`).toBe("anywhere");
      }
      if (decl.prop === "text-overflow") {
        expect(decl.value, `ellipsis on ${selector}`).not.toBe("ellipsis");
      }
      expect(decl.prop).not.toBe("-webkit-line-clamp");
      if (decl.prop === "overflow-x") {
        expect(decl.value, `overflow-x: hidden on ${selector}`).not.toBe(
          "hidden"
        );
      }

      if (decl.prop === "white-space" && decl.value === "nowrap") {
        const parts = selector.split(",").map((s) => s.trim());
        for (const part of parts) {
          expect(
            allowedNowrapSelectors.has(part),
            `disallowed white-space: nowrap on "${part}"`
          ).toBe(true);
        }
      }
    });

    expect(hasRootAnywhere).toBe(true);
  });

  it("pins native dialog, popover, table-wrap, prose ol/ul, and destructive button invariants", () => {
    const rulesBySelector = new Map<string, Record<string, string>>();
    root.walkRules((rule) => {
      const key = rule.selector.trim();
      const map = rulesBySelector.get(key) ?? {};
      rule.walkDecls((decl) => {
        map[decl.prop] = decl.value;
      });
      rulesBySelector.set(key, map);
    });

    // Native modal <dialog> resets margin:auto & text inheritance, and never sets display on closed dialog
    const dialogClosed = rulesBySelector.get("dialog.hb-dialog");
    expect(dialogClosed).toBeDefined();
    expect(dialogClosed?.margin).toBe("auto");
    expect(dialogClosed?.["text-align"]).toBe("start");
    expect(dialogClosed?.["white-space"]).toBe("normal");
    expect(dialogClosed?.["font-size"]).toBe("var(--hb-text-md)");
    expect(dialogClosed?.display).toBeUndefined();

    // Popover carries no author display on the popover element itself
    const popover = rulesBySelector.get(".hb-popover");
    expect(popover).toBeDefined();
    expect(popover?.display).toBeUndefined();

    // Table wrapper is position: relative so .hb-sr headers never escape
    const tableWrap = rulesBySelector.get(".hb-table-wrap");
    expect(tableWrap?.position).toBe("relative");

    // .hb-prose ol pinned beside .hb-prose ul
    const proseUl = rulesBySelector.get(".hb-prose ul");
    const proseOl = rulesBySelector.get(".hb-prose ol");
    expect(proseUl?.["list-style"]).toBe("disc");
    expect(proseOl?.["list-style"]).toBe("decimal");
    expect(proseOl?.["padding-left"]).toBe(proseUl?.["padding-left"]);
    expect(proseOl?.gap).toBe(proseUl?.gap);

    // Destructive button shares secondary geometry and switches only colour/border/hover wash
    const dangerBtn = rulesBySelector.get(".hb-btn-danger");
    expect(dangerBtn?.color).toBe("var(--hb-color-danger)");
    expect(dangerBtn?.["border-color"]).toBe("var(--hb-color-danger)");
    expect(dangerBtn?.background).toBeUndefined();

    // A long run of initials must wrap inside the viewport.
    const meter = rulesBySelector.get(".hb-sign-meter");
    expect(meter?.["flex-wrap"]).toBe("wrap");
    expect(meter?.flex).not.toBe("none");

    // Phone layout guards: mobile row text enforces minmax(0, 1fr) so titles never slide under action buttons
    const mobileRowText = rulesBySelector.get(".hb-mobile-row-text");
    expect(mobileRowText?.["grid-template-columns"]).toBe("minmax(0,1fr)");
    expect(mobileRowText?.["min-width"]).toBe("0");

    // Rings on paper use --hb-color-paper-accent; rings off paper use --hb-color-focus
    const placedSelected = rulesBySelector.get(".hb-placed-field-selected");
    expect(placedSelected?.outline).toContain("var(--hb-color-paper-accent)");
    const fboxActiveOffPaper = rulesBySelector.get(".hb-fbox-active");
    expect(fboxActiveOffPaper?.outline).toContain("var(--hb-color-focus)");
    const fboxActiveOnPaper = rulesBySelector.get(".hb-paper .hb-fbox-active");
    expect(fboxActiveOnPaper?.["outline-color"]).toBe(
      "var(--hb-color-paper-accent)"
    );

    // Selects never blow out narrow viewports; segmented controls never clip focus rings
    const selectRule = rulesBySelector.get(".hb-select");
    expect(selectRule?.["max-width"]).toBe("100%");
    const segRule = rulesBySelector.get(".hb-seg");
    expect(segRule?.overflow).toBeUndefined();

    expect(rulesBySelector.get(".hb-crumbs a")?.["min-height"]).toBe("var(--hb-control-h)");
  });

  it("keeps 44 px footer rows by default and tightens them only under a mouse", () => {
    const tapRules: { selector: string; media: string | null }[] = [];
    root.walkRules(/\.hb-site-foot\b/u, (rule) => {
      rule.walkDecls(/^(?:min-)?(?:height|block-size)$/u, ({ value }) => {
        if (value !== "var(--hb-control-h)" && value !== "44px") return;
        const parent = rule.parent;
        const media = parent?.type === "atrule" && parent.name === "media" ? parent.params : null;
        tapRules.push({ selector: rule.selector, media });
      });
    });
    expect(tapRules).toEqual([{ selector: ".hb-site-foot a,.hb-site-foot-heading", media: null }]);
    const fineRows: string[] = [];
    root.walkAtRules("media", (at) => {
      if (at.params !== "(hover: hover) and (pointer: fine)") return;
      at.walkRules(/\.hb-site-foot\b/u, (rule) => rule.walkDecls("min-height", ({ value }) => { fineRows.push(`${rule.selector}|${value}`); }));
    });
    expect(fineRows).toEqual([".hb-site-foot a,.hb-site-foot-heading|var(--hb-footer-row-h)"]);
  });
});

describe("Source architecture and quiet-button invariants", () => {
  it("prevents screens, UI components, and the runtime data provider from importing sample fixtures directly", () => {
    const dirs = [
      path.join(ROOT_DIR, "src", "app"),
      path.join(ROOT_DIR, "src", "components"),
    ];
    const files = [
      ...dirs.flatMap((dir) => walkFiles(dir, [".ts", ".tsx"])),
      path.join(ROOT_DIR, "src", "lib", "data", "provider.tsx"),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(
        content,
        `direct sample import in ${path.relative(ROOT_DIR, file)}`
      ).not.toMatch(/lib\/data\/sample/);
    }
  });

  it("holds the quiet icon button variant to icon-only controls with aria-label", () => {
    const files = walkFiles(path.join(ROOT_DIR, "src"), [".tsx"]);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      // ButtonLink never supports icon variant; ensure no raw hb-btn-icon on <a> or <Link>
      expect(
        content,
        `hb-btn-icon on anchor in ${path.relative(ROOT_DIR, file)}`
      ).not.toMatch(/<(?:a|Link|ButtonLink)\b[^>]*hb-btn-icon/);

      // Every Button variant="icon" usage must declare aria-label
      const iconButtons = content.match(/<Button\b[^>]*variant="icon"[^>]*>/g);
      for (const tag of iconButtons ?? []) {
        expect(
          tag,
          `missing aria-label on icon Button in ${path.relative(ROOT_DIR, file)}`
        ).toContain("aria-label=");
      }
    }
  });
});
