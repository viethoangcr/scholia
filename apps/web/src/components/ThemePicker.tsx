import { Check, Monitor, Moon, Palette, Sun, Type } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  COLOR_PALETTES,
  type ColorPaletteId,
  FONT_PRESETS,
  type FontPresetId,
  type PaletteInfo,
  type ResolvedTheme,
  type ThemeMode,
  useTheme,
} from "../theme";
import { Badge, card } from "../ui";

const MODES: readonly { id: ThemeMode; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
];

/**
 * Compact Appearance button + popover for the AppRail, Login, and PublicReader.
 * Gives one-click access to Light/Dark/System mode, all 7 color palettes, and all 5 font pairings.
 */
export function ThemePopoverButton({
  variant = "surface",
  className = "",
}: {
  variant?: "rail" | "surface";
  className?: string;
}) {
  const { mode, resolved, palette, paletteInfo, font, setMode, setPalette, setFont } = useTheme();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = 376;
    const pad = 12;
    if (variant === "rail" && window.innerWidth >= 1024) {
      setPos({
        left: Math.min(rect.right + 10, window.innerWidth - width - pad),
        bottom: Math.max(pad, window.innerHeight - rect.bottom),
      });
    } else if (variant === "rail") {
      // Mobile bottom bar: open upward centered/clamped in viewport.
      setPos({
        left: Math.max(pad, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - pad)),
        bottom: window.innerHeight - rect.top + 10,
      });
    } else {
      // Surface top-right button (Login / PublicReader): open downward, right-aligned.
      setPos({
        left: Math.max(pad, Math.min(rect.right - width, window.innerWidth - width - pad)),
        top: rect.bottom + 8,
      });
    }
  }, [open, variant]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const variantName = resolved === "dark" ? paletteInfo.darkName : paletteInfo.lightName;
  const triggerLabel = `Appearance: ${paletteInfo.name} ${variantName}`;

  const triggerClass =
    variant === "rail"
      ? `relative flex h-11 w-11 cursor-pointer items-center justify-center rounded-[10px] border-0 transition-colors ${
          open
            ? "bg-rail-active text-rail-ink"
            : "bg-transparent text-rail-icon hover:bg-rail-active hover:text-rail-ink"
        } ${className}`
      : `inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink ${className}`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={() => setOpen((was) => !was)}
        className={triggerClass}
      >
        <Palette size={variant === "rail" ? 20 : 15} aria-hidden="true" />
        {variant === "surface" ? (
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <span>{paletteInfo.name}</span>
            <span
              className="h-2.5 w-2.5 rounded-full border border-line"
              style={{ background: paletteInfo.swatch[resolved].accent }}
              aria-hidden="true"
            />
          </span>
        ) : null}
      </button>

      {open && pos
        ? createPortal(
            <div
              ref={panelRef}
              role="dialog"
              aria-label="Theme and typography"
              style={{ left: pos.left, top: pos.top, bottom: pos.bottom }}
              className="fixed z-[110] flex max-h-[calc(100vh-24px)] w-[376px] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-y-auto rounded-2xl border border-line bg-surface p-3.5 shadow-popover"
            >
              {/* Appearance Mode */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">Appearance</span>
                  <span className="text-[11px] text-muted">
                    {paletteInfo.name} · {variantName}
                  </span>
                </div>
                <fieldset
                  aria-label="Appearance mode"
                  className="grid min-w-0 grid-cols-3 gap-1 rounded-[10px] border-0 bg-paper-2 p-1"
                >
                  {MODES.map(({ id, label, icon: Icon }) => {
                    const active = mode === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setMode(id)}
                        className={`flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] border-0 text-xs font-semibold transition-colors ${
                          active ? "bg-surface text-ink shadow-sm" : "bg-transparent text-ink-2 hover:text-ink"
                        }`}
                      >
                        <Icon size={13} aria-hidden="true" />
                        {label}
                      </button>
                    );
                  })}
                </fieldset>
              </div>

              {/* Color Palettes */}
              <div className="flex flex-col gap-1.5">
                <span className="px-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">
                  Color theme
                </span>
                <fieldset aria-label="Color theme" className="grid min-w-0 grid-cols-2 gap-1.5 border-0 p-0">
                  {COLOR_PALETTES.map((item) => (
                    <PaletteCompactButton
                      key={item.id}
                      item={item}
                      resolved={resolved}
                      active={palette === item.id}
                      onSelect={setPalette}
                    />
                  ))}
                </fieldset>
              </div>

              {/* Font Presets */}
              <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2.5">
                <span className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">
                  <Type size={12} aria-hidden="true" /> Typography
                </span>
                <fieldset aria-label="Typography preset" className="grid min-w-0 grid-cols-2 gap-1.5 border-0 p-0">
                  {FONT_PRESETS.map((preset) => {
                    const active = font === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setFont(preset.id)}
                        className={`flex cursor-pointer items-center gap-2 rounded-xl border px-2 py-1.5 text-left transition-colors ${
                          active
                            ? "border-indigo bg-indigo-soft text-ink"
                            : "border-line-soft bg-paper/50 text-ink-2 hover:border-field-strong hover:bg-paper-2 hover:text-ink"
                        }`}
                      >
                        <span
                          className="flex h-6 w-6 flex-none items-center justify-center rounded-md border border-line bg-surface text-xs font-semibold text-ink"
                          style={{ fontFamily: preset.displayFont }}
                          aria-hidden="true"
                        >
                          Aa
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-semibold leading-tight text-ink">
                            {preset.name}
                          </span>
                          <span className="block truncate text-[10.5px] leading-tight text-muted">
                            {preset.stackLabel.split(" · ").slice(0, 2).join(" · ")}
                          </span>
                        </span>
                        {active ? <Check size={13} className="flex-none text-indigo-ink" aria-hidden="true" /> : null}
                      </button>
                    );
                  })}
                </fieldset>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function PaletteCompactButton({
  item,
  resolved,
  active,
  onSelect,
}: {
  item: PaletteInfo;
  resolved: ResolvedTheme;
  active: boolean;
  onSelect: (id: ColorPaletteId) => void;
}) {
  const sw = item.swatch[resolved];
  const sublabel = resolved === "dark" ? item.darkName : item.lightName;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => onSelect(item.id)}
      className={`flex cursor-pointer items-center gap-2 rounded-xl border px-2 py-1.5 text-left transition-colors ${
        active
          ? "border-indigo bg-indigo-soft text-ink"
          : "border-line-soft bg-paper/50 text-ink-2 hover:border-field-strong hover:bg-paper-2"
      }`}
    >
      {/* Miniature theme preview tile */}
      <span
        className="relative flex h-7 w-7 flex-none overflow-hidden rounded-lg border border-black/15"
        style={{ background: sw.paper }}
        aria-hidden="true"
      >
        <span className="h-full w-2 flex-none" style={{ background: sw.rail }} />
        <span className="flex flex-1 flex-col justify-center gap-1 px-1" style={{ background: sw.surface }}>
          <span className="block h-1 w-full rounded-full" style={{ background: sw.ink }} />
          <span className="flex gap-0.5">
            <span className="block h-1.5 w-2 rounded-full" style={{ background: sw.accent }} />
            <span className="block h-1.5 w-1.5 rounded-full" style={{ background: sw.warm }} />
          </span>
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-semibold leading-tight text-ink">{item.name}</span>
        <span className="block truncate text-[11px] leading-tight text-muted">{sublabel}</span>
      </span>
      {active ? <Check size={13} className="flex-none text-indigo-ink" aria-hidden="true" /> : null}
    </button>
  );
}

/**
 * Full-page Appearance settings panel for Settings → Appearance.
 * Includes a live reading specimen, mode switcher, rich palette cards, and typography specimens.
 */
export function AppearanceSettings() {
  const { mode, resolved, palette, paletteInfo, font, fontInfo, setMode, setPalette, setFont } = useTheme();
  const variantName = resolved === "dark" ? paletteInfo.darkName : paletteInfo.lightName;

  return (
    <div className="flex flex-col gap-6">
      {/* Live Specimen Preview */}
      <section aria-labelledby="appearance-preview" className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft px-5 py-3.5">
          <div>
            <h2 id="appearance-preview" className="text-base font-semibold">
              Live preview
            </h2>
            <p className="text-[13px] text-muted">
              {paletteInfo.name} ({variantName}) · {fontInfo.name} ({fontInfo.stackLabel})
            </p>
          </div>
          <fieldset
            aria-label="Appearance mode"
            className="inline-flex min-w-0 gap-1 rounded-[10px] border-0 bg-paper-2 p-1"
          >
            {MODES.map(({ id, label, icon: Icon }) => {
              const active = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMode(id)}
                  className={`flex min-h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border-0 px-3 text-xs font-semibold transition-colors ${
                    active ? "bg-surface text-ink shadow-sm" : "bg-transparent text-ink-2 hover:text-ink"
                  }`}
                >
                  <Icon size={13} aria-hidden="true" />
                  {label}
                </button>
              );
            })}
          </fieldset>
        </div>
        <div className="bg-paper p-5">
          <div className="mx-auto max-w-[680px] rounded-xl border border-line bg-surface p-6 shadow-sm">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <Badge tone="blue">Architecture RFC</Badge>
              <Badge tone="amber">1 open comment</Badge>
              <span className="font-mono text-xs text-muted">v14</span>
            </div>
            <h3
              className="mb-2 text-[22px] font-bold leading-snug tracking-[-0.02em] text-ink"
              style={{ fontFamily: "var(--font-display)" }}
            >
              Durable coordination with atomic agent patches
            </h3>
            <p className="mb-3.5 text-[15.5px] leading-[1.7] text-ink-3" style={{ fontFamily: "var(--font-prose)" }}>
              Readers inspect live Markdown directly from the edge while{" "}
              <mark className="rounded-sm bg-[var(--color-quote-bg)] px-1 text-ink shadow-[inset_0_-2px_0_var(--color-orange-line)]">
                inline comment anchors shift deterministically
              </mark>{" "}
              across every patch revision.
            </p>
            <div className="overflow-hidden rounded-lg border border-[var(--color-code-border)] bg-[var(--color-code-bg)]">
              <div className="flex items-center justify-between border-b border-[var(--color-code-border)] bg-[var(--color-code-toolbar)] px-3 py-1.5 font-mono text-[11.5px] text-[var(--color-code-muted)]">
                <span>typescript</span>
                <span>{paletteInfo.shiki[resolved]}</span>
              </div>
              <pre className="m-0 overflow-x-auto px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed text-[var(--color-code-ink)]">
                <code>
                  <span className="text-indigo-ink">export async function</span> applyPatch(seq:{" "}
                  <span className="text-green-ink">number</span>) {"{"}
                  {"\n  "}
                  <span className="text-indigo-ink">return</span> coordinator.commit({"{ "}baseSeq: seq{" }"});
                  {"\n}"}
                </code>
              </pre>
            </div>
          </div>
        </div>
      </section>

      {/* Color Theme Cards */}
      <section aria-labelledby="color-themes-heading" className={`${card} p-5`}>
        <div className="mb-4">
          <h2 id="color-themes-heading" className="text-base font-semibold">
            Color themes
          </h2>
          <p className="text-[13px] text-muted">
            Every theme pairs authentic light and dark palettes with matched syntax highlighting and diagram colors.
          </p>
        </div>
        <fieldset aria-label="Color theme" className="grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {COLOR_PALETTES.map((item) => {
            const active = palette === item.id;
            const sw = item.swatch[resolved];
            const sublabel = resolved === "dark" ? item.darkName : item.lightName;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setPalette(item.id)}
                className={`group flex cursor-pointer flex-col gap-3 rounded-xl border p-3.5 text-left transition-all ${
                  active
                    ? "border-indigo bg-indigo-soft ring-1 ring-indigo"
                    : "border-line bg-paper/40 hover:border-field-strong hover:bg-paper"
                }`}
              >
                {/* Miniature workspace canvas */}
                <div
                  className="flex h-20 w-full overflow-hidden rounded-lg border border-black/10 shadow-xs"
                  style={{ background: sw.paper }}
                  aria-hidden="true"
                >
                  <div
                    className="flex w-5 flex-none flex-col items-center gap-1.5 py-2"
                    style={{ background: sw.rail }}
                  >
                    <span className="h-2 w-2 rounded-xs" style={{ background: sw.surface }} />
                    <span className="h-1.5 w-1.5 rounded-full opacity-70" style={{ background: sw.accent }} />
                    <span className="h-1.5 w-1.5 rounded-full opacity-45" style={{ background: sw.surface }} />
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5 p-2">
                    <div
                      className="flex flex-1 flex-col justify-between rounded-md p-2"
                      style={{ background: sw.surface }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="h-2 w-20 rounded-full" style={{ background: sw.ink }} />
                        <span className="h-2.5 w-7 rounded-full" style={{ background: sw.accent }} />
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="h-1.5 w-full rounded-full opacity-35" style={{ background: sw.ink }} />
                        <div className="flex items-center gap-1.5">
                          <span className="h-1.5 w-14 rounded-full opacity-35" style={{ background: sw.ink }} />
                          <span className="h-1.5 w-10 rounded-full" style={{ background: sw.warm }} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-ink">{item.name}</span>
                      <span className="rounded-md bg-paper-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                        {sublabel}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs leading-snug text-muted">{item.tagline}</p>
                  </div>
                  {active ? (
                    <span className="flex h-5 w-5 flex-none items-center justify-center rounded-full bg-indigo text-on-accent">
                      <Check size={12} aria-hidden="true" />
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </fieldset>
      </section>

      {/* Typography Cards */}
      <section aria-labelledby="typography-heading" className={`${card} p-5`}>
        <div className="mb-4">
          <h2 id="typography-heading" className="text-base font-semibold">
            Typography
          </h2>
          <p className="text-[13px] text-muted">
            Curated reading and coding font pairings — self-hosted with optical sizing and true italics.
          </p>
        </div>
        <fieldset
          aria-label="Typography preset"
          className="grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-3"
        >
          {FONT_PRESETS.map((preset) => (
            <FontCard key={preset.id} preset={preset} active={font === preset.id} onSelect={setFont} />
          ))}
        </fieldset>
      </section>
    </div>
  );
}

function FontCard({
  preset,
  active,
  onSelect,
}: {
  preset: (typeof FONT_PRESETS)[number];
  active: boolean;
  onSelect: (id: FontPresetId) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => onSelect(preset.id)}
      className={`flex cursor-pointer flex-col justify-between gap-3 rounded-xl border p-4 text-left transition-all ${
        active
          ? "border-indigo bg-indigo-soft ring-1 ring-indigo"
          : "border-line bg-paper/40 hover:border-field-strong hover:bg-paper"
      }`}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2">
          <span
            className="text-xl font-bold leading-tight tracking-[-0.02em] text-ink"
            style={{ fontFamily: preset.displayFont }}
          >
            {preset.name}
          </span>
          {active ? (
            <span className="flex h-5 w-5 flex-none items-center justify-center rounded-full bg-indigo text-on-accent">
              <Check size={12} aria-hidden="true" />
            </span>
          ) : null}
        </div>
        <p className="text-[13.5px] leading-relaxed text-ink-3" style={{ fontFamily: preset.proseFont }}>
          Agents write clear specs; humans annotate in the margins.
        </p>
        <code
          className="mt-1 inline-block w-max rounded-md bg-paper-2 px-2 py-0.5 text-[11.5px] text-ink-2"
          style={{ fontFamily: preset.monoFont }}
        >
          head_seq += 1
        </code>
      </div>
      <div className="border-t border-line-soft pt-2 text-[11.5px] text-muted">{preset.stackLabel}</div>
    </button>
  );
}
