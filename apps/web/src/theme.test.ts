import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COLOR_PALETTES, ensureReadableTokenColor, FONT_PRESETS, type ResolvedTheme, wcagContrast } from "./theme";

/** Relative luminance per WCAG 2.1 §1.4.3. */
function hexToLuminance(hex: string): number {
  const clean = hex.replace("#", "").trim();
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const r = Number.parseInt(full.slice(0, 2), 16) / 255;
  const g = Number.parseInt(full.slice(2, 4), 16) / 255;
  const b = Number.parseInt(full.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = hexToLuminance(fg);
  const l2 = hexToLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractVars(blockBody: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of blockBody.matchAll(/(--color-[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/g)) {
    const [, key, value] = match;
    if (key && value) vars[key] = value.toLowerCase();
  }
  return vars;
}

function parsePaletteTokens(css: string): Map<string, Record<string, string>> {
  const baseLight = {
    ...extractVars(/@theme\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ""),
    ...extractVars(/:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ""),
  };
  const baseDark = {
    ...baseLight,
    ...extractVars(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ""),
  };

  const palettes = new Map<string, Record<string, string>>();
  palettes.set("scholia:light", baseLight);
  palettes.set("scholia:dark", baseDark);

  for (const match of css.matchAll(
    /:root\[data-palette="([\w-]+)"\]\[data-theme="(light|dark)"\]\s*\{([\s\S]*?)\n\}/g,
  )) {
    const [, id, mode, body] = match;
    if (!id || !mode || !body) continue;
    const base = mode === "dark" ? baseDark : baseLight;
    palettes.set(`${id}:${mode}`, { ...base, ...extractVars(body) });
  }
  return palettes;
}

const tokensCss = readFileSync(resolve(import.meta.dirname, "styles/tokens.css"), "utf8");
const parsedPalettes = parsePaletteTokens(tokensCss);

const CONTRAST_PAIRS: ReadonlyArray<{ fg: string; bg: string; min: number; label: string }> = [
  // Core reading & UI text (AAA target >= 7.0 on primary ink/prose)
  { fg: "--color-ink", bg: "--color-paper", min: 7.0, label: "primary ink on paper" },
  { fg: "--color-ink", bg: "--color-surface", min: 7.0, label: "primary ink on surface" },
  { fg: "--color-ink", bg: "--color-pane", min: 7.0, label: "primary ink on pane" },
  { fg: "--color-ink-3", bg: "--color-surface", min: 7.0, label: "prose body on surface" },
  { fg: "--color-ink-3", bg: "--color-paper", min: 6.5, label: "prose body on paper" },
  { fg: "--color-ink-2", bg: "--color-surface", min: 4.5, label: "secondary text on surface" },
  { fg: "--color-ink-2", bg: "--color-paper", min: 4.5, label: "secondary text on paper" },
  { fg: "--color-ink-2", bg: "--color-paper-2", min: 4.5, label: "secondary text on neutral badge" },
  { fg: "--color-muted", bg: "--color-surface", min: 4.5, label: "muted text on surface" },
  { fg: "--color-muted", bg: "--color-paper", min: 4.5, label: "muted text on paper" },
  { fg: "--color-muted", bg: "--color-pane", min: 4.5, label: "muted text on pane" },
  { fg: "--color-faint", bg: "--color-surface", min: 4.5, label: "faint placeholder on surface" },
  { fg: "--color-faint", bg: "--color-paper", min: 4.5, label: "faint marker on paper" },

  // Interactive buttons & accents (AA >= 4.5)
  { fg: "--color-on-accent", bg: "--color-indigo", min: 4.5, label: "primary button label" },
  { fg: "--color-on-accent", bg: "--color-indigo-hover", min: 4.5, label: "primary button hover label" },
  { fg: "--color-on-orange", bg: "--color-orange", min: 4.5, label: "active comment pin label" },
  { fg: "--color-surface", bg: "--color-ink", min: 7.0, label: "dark button & active chip" },

  // Links, badges & callouts (AA >= 4.5)
  { fg: "--color-indigo-ink", bg: "--color-surface", min: 4.5, label: "link on surface" },
  { fg: "--color-indigo-ink", bg: "--color-indigo-tint", min: 4.5, label: "accent badge" },
  { fg: "--color-indigo-ink", bg: "--color-indigo-soft", min: 4.5, label: "info callout title" },
  { fg: "--color-callout-info-ink", bg: "--color-indigo-soft", min: 4.5, label: "info callout body" },
  { fg: "--color-orange-ink", bg: "--color-orange-soft", min: 4.5, label: "amber badge" },
  { fg: "--color-orange-ink", bg: "--color-orange-tint", min: 4.5, label: "amber highlight badge" },
  { fg: "--color-orange-ink", bg: "--color-callout-warn-bg", min: 4.5, label: "warning callout title" },
  { fg: "--color-quote-ink", bg: "--color-quote-bg", min: 4.5, label: "comment quote text" },
  { fg: "--color-quote-ink", bg: "--color-quote-active", min: 4.5, label: "active comment quote text" },
  { fg: "--color-green-ink", bg: "--color-green-tint", min: 4.5, label: "green badge" },
  { fg: "--color-green-ink", bg: "--color-callout-tip-bg", min: 4.5, label: "tip callout title" },
  { fg: "--color-red-ink", bg: "--color-red-tint", min: 4.5, label: "red badge" },
  { fg: "--color-red-ink", bg: "--color-red-soft", min: 4.5, label: "danger callout title" },
  { fg: "--color-red", bg: "--color-surface", min: 4.5, label: "error text on surface" },

  // Rail, floating bars & code blocks (AA >= 4.5)
  { fg: "--color-rail-icon", bg: "--color-rail", min: 4.5, label: "rail icon on rail" },
  { fg: "--color-rail-ink", bg: "--color-rail-active", min: 4.5, label: "active rail icon" },
  { fg: "--color-rail-brand-ink", bg: "--color-rail-brand", min: 7.0, label: "rail brand monogram" },
  { fg: "--color-floating-ink", bg: "--color-floating", min: 7.0, label: "toast / selection bar text" },
  { fg: "--color-floating-muted", bg: "--color-floating", min: 4.5, label: "toast / selection bar muted" },
  { fg: "--color-floating-green", bg: "--color-floating", min: 4.5, label: "toast positive indicator" },
  { fg: "--color-floating-red", bg: "--color-floating", min: 4.5, label: "toast / handoff error text" },
  { fg: "--color-code-ink", bg: "--color-code-bg", min: 7.0, label: "code block text" },
  { fg: "--color-code-muted", bg: "--color-code-toolbar", min: 4.5, label: "code toolbar label" },
  { fg: "--color-code-line-no", bg: "--color-code-bg", min: 4.5, label: "code block line numbers" },
  { fg: "--color-avatar-1-fg", bg: "--color-avatar-1-bg", min: 4.5, label: "avatar palette 1" },
  { fg: "--color-avatar-2-fg", bg: "--color-avatar-2-bg", min: 4.5, label: "avatar palette 2" },
  { fg: "--color-avatar-3-fg", bg: "--color-avatar-3-bg", min: 4.5, label: "avatar palette 3" },
  { fg: "--color-avatar-4-fg", bg: "--color-avatar-4-bg", min: 4.5, label: "avatar palette 4" },
  { fg: "--color-avatar-5-fg", bg: "--color-avatar-5-bg", min: 4.5, label: "avatar palette 5" },
];

describe("theme catalog & WCAG 2.1 contrast", () => {
  it("defines CSS rules for every palette in both light and dark modes", () => {
    for (const palette of COLOR_PALETTES) {
      for (const mode of ["light", "dark"] as ResolvedTheme[]) {
        expect(parsedPalettes.has(`${palette.id}:${mode}`), `missing ${palette.id}:${mode}`).toBe(true);
      }
    }
  });

  it("defines CSS font rules for every font preset", () => {
    for (const preset of FONT_PRESETS) {
      expect(tokensCss, `missing data-font="${preset.id}"`).toContain(`:root[data-font="${preset.id}"]`);
    }
  });

  it("nudges low-contrast Shiki token colors to meet WCAG AA while preserving already-readable tokens", () => {
    const cases = [
      { token: "#d7827e", bg: "#faf4ed" }, // Rosé Pine Dawn rose
      { token: "#56949f", bg: "#faf4ed" }, // Rosé Pine Dawn foam
      { token: "#b57614", bg: "#f5eccf" }, // Gruvbox Light yellow
      { token: "#e36209", bg: "#faf9f6" }, // GitHub Light orange
      { token: "#666666", bg: "#141312" }, // Vitesse Dark punctuation
    ];
    for (const { token, bg } of cases) {
      const adjusted = ensureReadableTokenColor(token, bg);
      expect(adjusted).toBeDefined();
      expect(wcagContrast(adjusted ?? token, bg)).toBeGreaterThanOrEqual(4.6);
    }
    // Already-readable tokens stay untouched.
    expect(ensureReadableTokenColor("#89b4fa", "#181825")).toBe("#89b4fa");
    expect(ensureReadableTokenColor("#286983", "#faf4ed")).toBe("#286983");
  });

  for (const palette of COLOR_PALETTES) {
    for (const mode of ["light", "dark"] as ResolvedTheme[]) {
      it(`passes WCAG contrast checks for ${palette.name} (${mode})`, () => {
        const vars = parsedPalettes.get(`${palette.id}:${mode}`);
        expect(vars).toBeDefined();
        if (!vars) return;

        const failures: string[] = [];
        for (const check of CONTRAST_PAIRS) {
          const fg = vars[check.fg];
          const bg = vars[check.bg];
          if (!fg || !bg) {
            failures.push(`${check.label}: missing ${check.fg} or ${check.bg}`);
            continue;
          }
          const ratio = contrastRatio(fg, bg);
          if (ratio < check.min) {
            failures.push(
              `${check.label} (${check.fg}=${fg} on ${check.bg}=${bg}): ${ratio.toFixed(2)}:1 < ${check.min}:1`,
            );
          }
        }
        expect(failures, failures.join("\n")).toEqual([]);
      });
    }
  }
});
