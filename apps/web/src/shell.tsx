import { Bell, FileText, Home, Monitor, Moon, Search, Sparkles, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Me, type NeedItem, type Workspace } from "./api";
import { Link, navigate } from "./router";
import { useTheme } from "./theme";

export interface ShellInfo {
  workspace: Workspace | null;
  unread: number;
  needs: number;
}

const cache = new Map<string, ShellInfo>();

/** Rail counts (unread updates, things waiting on a human); cached per workspace to keep navigation cheap. */
export function useShellInfo(ws: string): ShellInfo {
  const [info, setInfo] = useState<ShellInfo>(() => cache.get(ws) ?? { workspace: null, unread: 0, needs: 0 });
  useEffect(() => {
    let alive = true;
    Promise.all([
      api<{ workspace: Workspace }>(`/v1/workspaces/${ws}`).catch(() => null),
      api<{ artifacts: unknown[] }>(`/v1/workspaces/${ws}/updates?filter=unread`).catch(() => null),
      api<{ items: NeedItem[] }>(`/v1/workspaces/${ws}/needs-you`).catch(() => null),
    ]).then(([workspace, updates, needs]) => {
      if (!alive) return;
      const next: ShellInfo = {
        workspace: workspace?.workspace ?? null,
        unread: updates?.artifacts.length ?? 0,
        needs: needs?.items.length ?? 0,
      };
      cache.set(ws, next);
      setInfo(next);
    });
    return () => {
      alive = false;
    };
  }, [ws]);
  return info;
}

export type RailActive = "home" | "documents" | "settings";

const railShell =
  "sticky top-0 z-30 flex h-screen w-16 flex-none flex-col items-center gap-1.5 bg-rail py-3.5 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:top-auto max-lg:h-[60px] max-lg:w-full max-lg:flex-row max-lg:justify-around max-lg:px-2 max-lg:py-1.5";

/** 64px dark icon rail shared by boards 01–06 (UI/UX v2). */
export function AppRail({ ws, me, active, info }: { ws: string; me: Me; active: RailActive; info: ShellInfo }) {
  const { mode, cycle } = useTheme();
  const ThemeIcon = mode === "dark" ? Moon : mode === "light" ? Sun : Monitor;
  const themeLabel = mode === "dark" ? "Theme: Dark" : mode === "light" ? "Theme: Light" : "Theme: System";
  const slug = info.workspace?.slug ?? ws;
  const mark = slug
    .split("-")
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2)
    .toLowerCase();
  return (
    <nav className={railShell} aria-label="Workspace">
      <Link
        href={`/w/${ws}`}
        className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-[11px] bg-white text-sm font-extrabold tracking-[-0.02em] text-rail no-underline hover:text-rail hover:no-underline max-lg:hidden"
        aria-label={`${info.workspace?.name ?? ws} home`}
      >
        {mark}
      </Link>
      <RailLink to={`/w/${ws}`} label="Home" active={active === "home"}>
        <Home size={20} />
      </RailLink>
      <RailLink
        to={`/w/${ws}?view=updates`}
        label={`Updates, ${info.unread} unread`}
        active={false}
        dot={info.unread > 0}
      >
        <Bell size={20} />
      </RailLink>
      <RailLink to={`/w/${ws}?view=recent`} label="Documents" active={active === "documents"}>
        <FileText size={20} />
      </RailLink>
      <RailLink to={`/w/${ws}?focus=search`} label="Search" active={false}>
        <Search size={20} />
      </RailLink>
      <div className="mt-auto flex flex-col items-center gap-1.5 max-lg:mt-0 max-lg:flex-row">
        <button
          type="button"
          onClick={cycle}
          aria-label={`${themeLabel} (click to switch)`}
          title={`${themeLabel} (click to switch)`}
          className="relative flex h-11 w-11 cursor-pointer items-center justify-center rounded-[10px] border-0 bg-transparent text-rail-icon hover:bg-rail-active hover:text-white"
        >
          <ThemeIcon size={20} />
        </button>
        <RailLink to={`/w/${ws}/settings`} label="Agents and members" active={active === "settings"}>
          <Sparkles size={20} />
        </RailLink>
        <button
          type="button"
          className="mt-1.5 h-[34px] w-[34px] rounded-full border-0 bg-orange-tint text-xs font-bold text-orange-ink max-lg:hidden"
          title={`${me.user.displayName}${info.needs ? ` · ${info.needs} waiting on you` : ""}`}
          onClick={() => navigate(`/w/${ws}/settings`)}
        >
          {initialsOf(me.user.displayName)}
        </button>
      </div>
    </nav>
  );
}

function RailLink({
  to,
  label,
  active,
  dot = false,
  children,
}: {
  to: string;
  label: string;
  active: boolean;
  dot?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={to}
      className={`relative flex h-11 w-11 items-center justify-center rounded-[10px] no-underline hover:bg-rail-active hover:text-white hover:no-underline ${
        active ? "bg-rail-active text-white" : "text-rail-icon"
      }`}
      aria-label={label}
      aria-current={active ? "page" : undefined}
    >
      {children}
      {dot ? (
        <span
          className="absolute right-2 top-2 h-[9px] w-[9px] rounded-full border-2 border-rail bg-[#F08A2C]"
          aria-hidden="true"
        />
      ) : null}
    </Link>
  );
}

/** Compact 2-letter initials used by the rail and avatars. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? "";
  const second = parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : (parts[0]?.[1] ?? "");
  return (first + second).toUpperCase();
}
