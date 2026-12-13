import { Sparkles } from "lucide-react";
import type { ReactNode } from "react";

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 172_800) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : (parts[0]?.[1] ?? ""))).toUpperCase();
}

const PALETTE: readonly [string, string][] = [
  ["var(--color-avatar-1-bg)", "var(--color-avatar-1-fg)"],
  ["var(--color-avatar-2-bg)", "var(--color-avatar-2-fg)"],
  ["var(--color-avatar-3-bg)", "var(--color-avatar-3-fg)"],
  ["var(--color-avatar-4-bg)", "var(--color-avatar-4-fg)"],
  ["var(--color-avatar-5-bg)", "var(--color-avatar-5-fg)"],
];

export function Avatar({ name, agent = false, size = 28 }: { name: string; agent?: boolean; size?: number }) {
  if (agent) {
    return (
      <span
        className="inline-flex flex-none items-center justify-center rounded-full bg-indigo text-on-accent"
        style={{ width: size, height: size }}
        title={name}
      >
        <Sparkles size={Math.max(10, size / 2)} aria-hidden="true" />
      </span>
    );
  }
  const hash = [...name].reduce((h, c) => h + c.charCodeAt(0), 0);
  const [bg, fg] = PALETTE[hash % PALETTE.length] ?? ["#eee", "#333"];
  return (
    <span
      className="inline-flex flex-none items-center justify-center rounded-full text-[11px] font-bold leading-none"
      style={{ width: size, height: size, background: bg, color: fg }}
      title={name}
    >
      {initials(name)}
    </span>
  );
}

const BADGE_TONES = {
  neutral: "bg-paper-2 text-ink-2",
  amber: "bg-orange-soft text-orange-ink",
  blue: "bg-indigo-tint text-indigo-ink",
  green: "bg-green-tint text-green-ink",
  red: "bg-red-tint text-red-ink",
} as const;

export function Badge({ tone = "neutral", children }: { tone?: keyof typeof BADGE_TONES; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${BADGE_TONES[tone]}`}
    >
      {children}
    </span>
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/* ---------- Shared utility strings (Tailwind, co-located with the components that use them) ---------- */

export const btnBase =
  "inline-flex items-center justify-center gap-[7px] min-h-10 whitespace-nowrap rounded-[9px] px-3.5 text-[13.5px] font-semibold no-underline";

export const btnDark = `${btnBase} bg-ink text-surface hover:opacity-90 hover:text-surface hover:no-underline`;
export const btnPrimary = `${btnBase} bg-indigo text-on-accent hover:bg-indigo-hover hover:text-on-accent hover:no-underline`;
export const btnOutline = `${btnBase} border border-field-strong bg-surface text-ink hover:bg-paper hover:text-ink hover:no-underline`;

export const field =
  "min-h-[38px] rounded-[9px] border border-field-strong bg-surface px-3 py-2 text-ink placeholder:text-faint";

export const card = "rounded-2xl border border-line bg-surface";

export const chipOff =
  "min-h-[34px] whitespace-nowrap rounded-full border border-field bg-surface px-3 text-[13px] font-medium text-ink hover:bg-paper";
export const chipOn =
  "min-h-[34px] whitespace-nowrap rounded-full border border-ink bg-ink px-3 text-[13px] font-medium text-surface";

export const skeleton = "animate-pulse rounded-lg bg-paper-2";

/** Clipboard writes only count when the browser actually resolves them. */
export async function copyText(value: string): Promise<void> {
  if (!navigator.clipboard) throw new Error("clipboard_unavailable");
  await navigator.clipboard.writeText(value);
}
