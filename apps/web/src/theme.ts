import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "scholia.theme";
const listeners = new Set<() => void>();

function readMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
  } catch {
    return "system";
  }
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "light" || mode === "dark") return mode;
  return systemPrefersDark() ? "dark" : "light";
}

function applyTheme(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(mode);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

let currentMode: ThemeMode = readMode();
applyTheme(currentMode);

if (typeof window !== "undefined") {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", () => {
    if (currentMode === "system") {
      applyTheme("system");
      for (const listener of listeners) listener();
    }
  });
}

export function setThemeMode(next: ThemeMode): void {
  currentMode = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  applyTheme(next);
  for (const listener of listeners) listener();
}

export function cycleThemeMode(): void {
  const order: ThemeMode[] = ["light", "dark", "system"];
  const next = order[(order.indexOf(currentMode) + 1) % order.length] ?? "light";
  setThemeMode(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ThemeMode {
  return currentMode;
}

export function useTheme() {
  const mode = useSyncExternalStore(subscribe, getSnapshot, () => "light" as ThemeMode);
  return {
    mode,
    resolved: resolveTheme(mode),
    setMode: setThemeMode,
    cycle: cycleThemeMode,
  };
}
