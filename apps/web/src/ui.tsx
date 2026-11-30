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

const PALETTE = [
  ["#FCE3B6", "#7A3E06"],
  ["#D7E8DF", "#1F5A3D"],
  ["#E3E0F7", "#3F3486"],
  ["#F9DCDC", "#8A2424"],
  ["#DCEBF7", "#1D4F7A"],
];

export function Avatar({ name, agent = false, size = 28 }: { name: string; agent?: boolean; size?: number }) {
  if (agent) {
    return (
      <span className="avatar agent" style={{ width: size, height: size }} title={name}>
        <Sparkles size={size / 2} aria-hidden="true" />
      </span>
    );
  }
  const hash = [...name].reduce((h, c) => h + c.charCodeAt(0), 0);
  const [bg, fg] = PALETTE[hash % PALETTE.length] ?? ["#eee", "#333"];
  return (
    <span className="avatar" style={{ width: size, height: size, background: bg, color: fg }} title={name}>
      {initials(name)}
    </span>
  );
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "amber" | "blue" | "green" | "red";
  children: ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
