import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export type ColorPaletteId = "scholia" | "catppuccin" | "rose-pine" | "tokyo-night" | "gruvbox" | "flexoki" | "nord";

export type FontPresetId = "geist" | "editorial" | "humanist" | "plex" | "mono";

export interface PaletteSwatch {
  paper: string;
  surface: string;
  rail: string;
  ink: string;
  accent: string;
  warm: string;
}

export interface PaletteInfo {
  id: ColorPaletteId;
  name: string;
  tagline: string;
  lightName: string;
  darkName: string;
  shiki: Record<ResolvedTheme, string>;
  swatch: Record<ResolvedTheme, PaletteSwatch>;
}

export interface FontPresetInfo {
  id: FontPresetId;
  name: string;
  tagline: string;
  stackLabel: string;
  displayFont: string;
  proseFont: string;
  monoFont: string;
}

export const COLOR_PALETTES: readonly [PaletteInfo, ...PaletteInfo[]] = [
  {
    id: "scholia",
    name: "Scholia",
    tagline: "Warm editorial paper & crisp obsidian",
    lightName: "Paper",
    darkName: "Obsidian",
    shiki: { light: "github-light", dark: "github-dark" },
    swatch: {
      light: {
        paper: "#f5f4f1",
        surface: "#ffffff",
        rail: "#16171b",
        ink: "#17181c",
        accent: "#4954d8",
        warm: "#d06a12",
      },
      dark: {
        paper: "#121318",
        surface: "#1b1d24",
        rail: "#0c0d10",
        ink: "#f4f5f8",
        accent: "#7b86ff",
        warm: "#f2933a",
      },
    },
  },
  {
    id: "catppuccin",
    name: "Catppuccin",
    tagline: "Soothing pastel comfort — Latte & Mocha",
    lightName: "Latte",
    darkName: "Mocha",
    shiki: { light: "catppuccin-latte", dark: "catppuccin-mocha" },
    swatch: {
      light: {
        paper: "#eff1f5",
        surface: "#fafbfd",
        rail: "#1e1e2e",
        ink: "#4c4f69",
        accent: "#1e66f5",
        warm: "#c94d05",
      },
      dark: {
        paper: "#1e1e2e",
        surface: "#26263a",
        rail: "#11111b",
        ink: "#cdd6f4",
        accent: "#89b4fa",
        warm: "#fab387",
      },
    },
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    tagline: "All natural pine, faux fur & soho vibes",
    lightName: "Dawn",
    darkName: "Main",
    shiki: { light: "rose-pine-dawn", dark: "rose-pine" },
    swatch: {
      light: {
        paper: "#faf4ed",
        surface: "#fffaf3",
        rail: "#1f1d2e",
        ink: "#575279",
        accent: "#286983",
        warm: "#b4637a",
      },
      dark: {
        paper: "#191724",
        surface: "#211f32",
        rail: "#12101c",
        ink: "#e0def4",
        accent: "#c4a7e7",
        warm: "#f6c177",
      },
    },
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    tagline: "Clean indigo lights inspired by downtown Tokyo",
    lightName: "Day",
    darkName: "Night",
    shiki: { light: "one-light", dark: "tokyo-night" },
    swatch: {
      light: {
        paper: "#e6e7ed",
        surface: "#f5f6fa",
        rail: "#1a1b26",
        ink: "#343b58",
        accent: "#2959aa",
        warm: "#965027",
      },
      dark: {
        paper: "#1a1b26",
        surface: "#24283b",
        rail: "#13141c",
        ink: "#c0caf5",
        accent: "#7aa2f7",
        warm: "#ff9e64",
      },
    },
  },
  {
    id: "gruvbox",
    name: "Gruvbox",
    tagline: "Retro groove with warm, earthy contrast",
    lightName: "Light",
    darkName: "Dark",
    shiki: { light: "gruvbox-light-medium", dark: "gruvbox-dark-medium" },
    swatch: {
      light: {
        paper: "#f2e5bc",
        surface: "#fbf1c7",
        rail: "#282828",
        ink: "#282828",
        accent: "#076678",
        warm: "#af3a03",
      },
      dark: {
        paper: "#1d2021",
        surface: "#282828",
        rail: "#141617",
        ink: "#fbf1c7",
        accent: "#83a598",
        warm: "#fe8019",
      },
    },
  },
  {
    id: "flexoki",
    name: "Flexoki",
    tagline: "Inky analog tones designed for long-form reading",
    lightName: "Paper",
    darkName: "Ink",
    shiki: { light: "vitesse-light", dark: "vitesse-dark" },
    swatch: {
      light: {
        paper: "#f2f0e5",
        surface: "#fffcf0",
        rail: "#1c1b1a",
        ink: "#100f0f",
        accent: "#205ea6",
        warm: "#bc5215",
      },
      dark: {
        paper: "#100f0f",
        surface: "#1c1b1a",
        rail: "#0a0a09",
        ink: "#cecdc3",
        accent: "#66a0c8",
        warm: "#da702c",
      },
    },
  },
  {
    id: "nord",
    name: "Nord",
    tagline: "Arctic north-bluish calm for focused work",
    lightName: "Snow Storm",
    darkName: "Polar Night",
    shiki: { light: "github-light", dark: "nord" },
    swatch: {
      light: {
        paper: "#eceff4",
        surface: "#f8fafc",
        rail: "#2e3440",
        ink: "#2e3440",
        accent: "#43648c",
        warm: "#a85232",
      },
      dark: {
        paper: "#242933",
        surface: "#2e3440",
        rail: "#1b1f27",
        ink: "#eceff4",
        accent: "#88c0d0",
        warm: "#ebcb8b",
      },
    },
  },
] as const;

export const FONT_PRESETS: readonly [FontPresetInfo, ...FontPresetInfo[]] = [
  {
    id: "geist",
    name: "Geist",
    tagline: "Crisp geometric sans & matching mono",
    stackLabel: "Geist · Geist Mono",
    displayFont: '"Geist Variable", Geist, system-ui, sans-serif',
    proseFont: '"Geist Variable", Geist, system-ui, sans-serif',
    monoFont: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
  },
  {
    id: "editorial",
    name: "Editorial",
    tagline: "Bookish optical serif for deep reading",
    stackLabel: "Newsreader · Source Serif 4 · JetBrains Mono",
    displayFont: '"Newsreader Variable", Georgia, serif',
    proseFont: '"Source Serif 4 Variable", Georgia, serif',
    monoFont: '"JetBrains Mono Variable", ui-monospace, monospace',
  },
  {
    id: "humanist",
    name: "Humanist",
    tagline: "Literary headings with effortless sans body",
    stackLabel: "Newsreader · Inter · JetBrains Mono",
    displayFont: '"Newsreader Variable", Georgia, serif',
    proseFont: '"Inter Variable", Inter, system-ui, sans-serif',
    monoFont: '"JetBrains Mono Variable", ui-monospace, monospace',
  },
  {
    id: "plex",
    name: "IBM Plex",
    tagline: "Engineered superfamily for technical specs",
    stackLabel: "IBM Plex Sans · IBM Plex Mono",
    displayFont: '"IBM Plex Sans Variable", system-ui, sans-serif',
    proseFont: '"IBM Plex Sans Variable", system-ui, sans-serif',
    monoFont: '"IBM Plex Mono", ui-monospace, monospace',
  },
  {
    id: "mono",
    name: "Manuscript",
    tagline: "Focused monospace prose for RFC & code lovers",
    stackLabel: "JetBrains Mono · Inter UI",
    displayFont: '"JetBrains Mono Variable", ui-monospace, monospace',
    proseFont: '"JetBrains Mono Variable", ui-monospace, monospace',
    monoFont: '"JetBrains Mono Variable", ui-monospace, monospace',
  },
] as const;

const MODE_KEY = "scholia.theme";
const PALETTE_KEY = "scholia.palette";
const FONT_KEY = "scholia.font";

const VALID_PALETTES = new Set<string>(COLOR_PALETTES.map((p) => p.id));
const VALID_FONTS = new Set<string>(FONT_PRESETS.map((f) => f.id));

interface ThemeSnapshot {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  palette: ColorPaletteId;
  font: FontPresetId;
}

const listeners = new Set<() => void>();

function readMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
  } catch {
    return "system";
  }
}

function readPalette(): ColorPaletteId {
  try {
    const raw = localStorage.getItem(PALETTE_KEY);
    return raw && VALID_PALETTES.has(raw) ? (raw as ColorPaletteId) : "scholia";
  } catch {
    return "scholia";
  }
}

function readFont(): FontPresetId {
  try {
    const raw = localStorage.getItem(FONT_KEY);
    return raw && VALID_FONTS.has(raw) ? (raw as FontPresetId) : "geist";
  } catch {
    return "geist";
  }
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "light" || mode === "dark") return mode;
  return systemPrefersDark() ? "dark" : "light";
}

export function getPaletteInfo(id: ColorPaletteId): PaletteInfo {
  return COLOR_PALETTES.find((p) => p.id === id) ?? COLOR_PALETTES[0];
}

export function getFontPresetInfo(id: FontPresetId): FontPresetInfo {
  return FONT_PRESETS.find((f) => f.id === id) ?? FONT_PRESETS[0];
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = Number.parseInt((clean[0] ?? "0") + (clean[0] ?? "0"), 16);
    const g = Number.parseInt((clean[1] ?? "0") + (clean[1] ?? "0"), 16);
    const b = Number.parseInt((clean[2] ?? "0") + (clean[2] ?? "0"), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  return null;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function wcagContrast(fgHex: string, bgHex: string): number {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) return 21;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Keeps a Shiki syntax token's hue intact while nudging luminance toward black (light bg)
 * or white (dark bg) only if needed to meet WCAG 2.1 AA contrast against the active code background.
 */
export function ensureReadableTokenColor(
  tokenHex: string | undefined,
  bgHex: string,
  minRatio = 4.6,
): string | undefined {
  if (!tokenHex) return undefined;
  const fg = parseHexRgb(tokenHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) return tokenHex;
  const bgLum = relativeLuminance(bg);
  const curLum = relativeLuminance(fg);
  const curRatio = (Math.max(curLum, bgLum) + 0.05) / (Math.min(curLum, bgLum) + 0.05);
  if (curRatio >= minRatio) return tokenHex;

  // Darken toward deep ink on light backgrounds, lighten toward bright white on dark backgrounds.
  const target: [number, number, number] = bgLum > 0.35 ? [16, 16, 20] : [248, 249, 252];
  let lo = 0;
  let hi = 1;
  let best = fg;
  for (let step = 0; step < 12; step++) {
    const mid = (lo + hi) / 2;
    const candidate: [number, number, number] = [
      Math.round(fg[0] + (target[0] - fg[0]) * mid),
      Math.round(fg[1] + (target[1] - fg[1]) * mid),
      Math.round(fg[2] + (target[2] - fg[2]) * mid),
    ];
    const lum = relativeLuminance(candidate);
    const ratio = (Math.max(lum, bgLum) + 0.05) / (Math.min(lum, bgLum) + 0.05);
    if (ratio >= minRatio) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${toHex(best[0])}${toHex(best[1])}${toHex(best[2])}`;
}

function applyToDom(next: ThemeSnapshot): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = next.resolved;
  root.dataset.palette = next.palette;
  root.dataset.font = next.font;
  root.style.colorScheme = next.resolved;
}

function buildSnapshot(mode: ThemeMode, palette: ColorPaletteId, font: FontPresetId): ThemeSnapshot {
  return { mode, resolved: resolveTheme(mode), palette, font };
}

let snapshot: ThemeSnapshot = buildSnapshot(readMode(), readPalette(), readFont());
applyToDom(snapshot);

function emit(next: ThemeSnapshot): void {
  snapshot = next;
  applyToDom(next);
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", () => {
    if (snapshot.mode === "system") {
      emit(buildSnapshot("system", snapshot.palette, snapshot.font));
    }
  });
}

export function setThemeMode(next: ThemeMode): void {
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch {
    // ignore storage errors
  }
  emit(buildSnapshot(next, snapshot.palette, snapshot.font));
}

export function setColorPalette(next: ColorPaletteId): void {
  try {
    localStorage.setItem(PALETTE_KEY, next);
  } catch {
    // ignore storage errors
  }
  emit(buildSnapshot(snapshot.mode, next, snapshot.font));
}

export function setFontPreset(next: FontPresetId): void {
  try {
    localStorage.setItem(FONT_KEY, next);
  } catch {
    // ignore storage errors
  }
  emit(buildSnapshot(snapshot.mode, snapshot.palette, next));
}

export function cycleThemeMode(): void {
  const order: ThemeMode[] = ["light", "dark", "system"];
  const next = order[(order.indexOf(snapshot.mode) + 1) % order.length] ?? "light";
  setThemeMode(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ThemeSnapshot {
  return snapshot;
}

const SERVER_SNAPSHOT: ThemeSnapshot = {
  mode: "light",
  resolved: "light",
  palette: "scholia",
  font: "geist",
};

export function useTheme() {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => SERVER_SNAPSHOT);
  const paletteInfo = getPaletteInfo(state.palette);
  const fontInfo = getFontPresetInfo(state.font);
  return {
    mode: state.mode,
    resolved: state.resolved,
    palette: state.palette,
    paletteInfo,
    shikiTheme: paletteInfo.shiki[state.resolved],
    font: state.font,
    fontInfo,
    setMode: setThemeMode,
    setPalette: setColorPalette,
    setFont: setFontPreset,
    cycle: cycleThemeMode,
  };
}
