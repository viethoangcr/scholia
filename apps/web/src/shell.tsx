import { Bell, FileText, Home, LogOut, Monitor, Moon, Plus, Search, Settings, Sparkles, Sun } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type Me, type NeedItem, post, type Workspace } from "./api";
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
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number } | null>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!menuOpen || !avatarRef.current) return;
    const rect = avatarRef.current.getBoundingClientRect();
    setMenuPos({ left: rect.right + 10, bottom: window.innerHeight - rect.bottom });
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!avatarRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  async function signOut() {
    setMenuOpen(false);
    await post("/v1/auth/logout", {}).catch(() => undefined);
    window.location.assign("/login");
  }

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
          ref={avatarRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="mt-1.5 h-[34px] w-[34px] cursor-pointer rounded-full border-0 bg-orange-tint text-xs font-bold text-orange-ink hover:opacity-90 max-lg:hidden"
          title={`${me.user.displayName}${info.needs ? ` · ${info.needs} waiting on you` : ""}`}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {initialsOf(me.user.displayName)}
        </button>
        {menuOpen && menuPos
          ? createPortal(
              <div
                ref={menuRef}
                role="menu"
                aria-label="Account"
                style={{ left: menuPos.left, bottom: menuPos.bottom }}
                className="fixed z-[100] w-56 rounded-xl border border-line bg-surface p-1.5 shadow-popover"
              >
                <div className="px-2.5 py-2">
                  <div className="truncate text-[13px] font-semibold text-ink">{me.user.displayName}</div>
                  <div className="truncate text-xs text-muted">{me.user.email}</div>
                </div>
                <div className="my-1 border-t border-line-soft" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate(`/w/${ws}/settings`);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-1.5 text-left text-[13px] text-ink-2 hover:bg-paper-2 hover:text-ink"
                >
                  <Settings size={14} aria-hidden="true" /> Workspace settings
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate("/login");
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-1.5 text-left text-[13px] text-ink-2 hover:bg-paper-2 hover:text-ink"
                >
                  <Plus size={14} aria-hidden="true" /> New workspace
                </button>
                <div className="my-1 border-t border-line-soft" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void signOut()}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-1.5 text-left text-[13px] text-red hover:bg-red-soft"
                >
                  <LogOut size={14} aria-hidden="true" /> Sign out
                </button>
              </div>,
              document.body,
            )
          : null}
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
