import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  name?: string;
  ariaLabel?: string;
  placeholder?: string;
  size?: "sm" | "md" | "ghost";
  menuAlign?: "left" | "right";
  className?: string;
  disabled?: boolean;
}

const TRIGGER_SIZE = {
  sm: "h-7 rounded-md border border-field bg-surface px-2.5 text-xs",
  md: "min-h-[38px] rounded-[9px] border border-field-strong bg-surface px-3 py-1.5 text-sm",
  ghost: "h-[34px] rounded-lg border-0 bg-transparent px-2.5 text-[13px] font-medium hover:bg-paper-2",
} as const;

/** Custom accessible combobox/listbox replacing native `<select>` so carets, popovers, and alignment stay crisp across platforms. */
export function Select({
  value,
  onChange,
  options,
  name,
  ariaLabel,
  placeholder = "Select…",
  size = "md",
  menuAlign = "left",
  className = "",
  disabled = false,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => option.value === value),
    ),
  );
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const selected = options.find((option) => option.value === value);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 150);
    const left =
      menuAlign === "right"
        ? Math.max(8, rect.right - minWidth)
        : Math.min(rect.left, Math.max(8, window.innerWidth - minWidth - 8));
    setMenuPos({ top: rect.bottom + 6, left, minWidth });
  }, [open, menuAlign]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open]);

  function openMenu() {
    if (disabled || options.length === 0) return;
    const currentIdx = options.findIndex((option) => option.value === value);
    setActiveIndex(Math.max(currentIdx, 0));
    setOpen(true);
  }

  function commit(nextValue: string) {
    onChange(nextValue);
    setOpen(false);
  }

  function onTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled || options.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((idx) => (idx + delta + options.length) % options.length);
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(options.length - 1);
    } else if ((event.key === "Enter" || event.key === " ") && open) {
      event.preventDefault();
      const option = options[activeIndex];
      if (option) commit(option.value);
    }
  }

  return (
    <div ref={rootRef} className="relative inline-flex max-w-full">
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
        className={`inline-flex cursor-pointer items-center justify-between gap-2 text-left text-ink focus-visible:outline-2 focus-visible:outline-indigo ${TRIGGER_SIZE[size]} ${className}`}
      >
        <span className={`min-w-0 truncate ${selected ? "" : "text-muted"}`}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          size={size === "sm" ? 13 : 15}
          aria-hidden="true"
          className={`flex-none text-muted transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && menuPos
        ? createPortal(
            <div
              ref={menuRef}
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              style={{ top: menuPos.top, left: menuPos.left, minWidth: menuPos.minWidth }}
              className="fixed z-[100] max-h-64 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-popover"
            >
              {options.map((option, index) => {
                const isSelected = option.value === value;
                const isActive = index === activeIndex;
                return (
                  <div
                    key={option.value}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={-1}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => commit(option.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        commit(option.value);
                      }
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] ${
                      isSelected
                        ? "bg-indigo-tint font-semibold text-indigo-ink"
                        : isActive
                          ? "bg-paper-2 text-ink"
                          : "text-ink-2 hover:bg-paper-2 hover:text-ink"
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {isSelected ? <Check size={14} aria-hidden="true" className="flex-none text-indigo-ink" /> : null}
                  </div>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
