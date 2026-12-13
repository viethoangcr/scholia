import type { Element, ElementContent, Root } from "hast";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  CircleHelp,
  Copy,
  Info,
  Lightbulb,
  OctagonAlert,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { assetUrl } from "../api";
import { Select } from "../components/Select";
import { ensureReadableTokenColor, useTheme } from "../theme";

const iconButton =
  "inline-flex items-center justify-center gap-1.5 min-h-[34px] rounded-lg border-0 bg-transparent px-2 text-[12.5px] font-medium text-ink-2 hover:bg-paper-2";

import { hastToReact } from "./hast-react";
import { type HighlightRange, loadMath, markdownToHast, mathLoaded, needsMath } from "./pipeline";

type WithNode<T extends keyof React.JSX.IntrinsicElements> = ComponentProps<T> & { node?: Element };

export function hastText(node: Root | ElementContent): string {
  if (node.type === "text") return node.value;
  if ("children" in node) return node.children.map((child) => hastText(child as ElementContent)).join("");
  return "";
}

function classes(node?: Element): string[] {
  const value = node?.properties.className;
  return Array.isArray(value) ? value.map(String) : [];
}

function CopyButton({ text, label = "Copy", code = false }: { text: string; label?: string; code?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={
        code
          ? "inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border-0 bg-transparent px-2 text-[12.5px] font-medium text-[var(--color-code-muted)] hover:bg-paper-2 hover:text-[var(--color-code-ink)]"
          : iconButton
      }
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : label}
    </button>
  );
}

type Token = { content: string; color?: string };

/** Shiki is loaded on demand, only for documents that contain code blocks. */
function useShikiTokens(code: string, lang: string): Token[][] | null {
  const [tokens, setTokens] = useState<Token[][] | null>(null);
  const { shikiTheme, palette, resolved } = useTheme();
  // biome-ignore lint/correctness/useExhaustiveDependencies: palette and resolved update --color-code-bg read via getComputedStyle
  useEffect(() => {
    if (!lang || lang === "diff" || lang === "text") return;
    let alive = true;
    const codeBg = getComputedStyle(document.documentElement).getPropertyValue("--color-code-bg").trim() || "#ffffff";
    import("shiki")
      .then(({ codeToTokens }) => codeToTokens(code, { lang: lang as "ts", theme: shikiTheme }))
      .then((result) => {
        if (!alive) return;
        setTokens(
          result.tokens.map((line) =>
            line.map((tok) => ({
              content: tok.content,
              color: ensureReadableTokenColor(tok.color, codeBg),
            })),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [code, lang, shikiTheme, palette, resolved]);
  return tokens;
}

function CodeBlock({ node, ...props }: WithNode<"pre">) {
  const code = node?.children.find((c): c is Element => c.type === "element" && c.tagName === "code");
  const lang =
    classes(code)
      .find((c) => c.startsWith("language-"))
      ?.slice(9) ?? "";
  const text = code ? hastText(code).replace(/\n$/, "") : "";
  if (lang === "mermaid") return <MermaidDiagram code={text} {...dataProps(props)} />;
  if (lang === "math") return <MathBlock tex={text} display {...dataProps(props)} />;
  return <HighlightedCode text={text} lang={lang} dataProps={dataProps(props)} />;
}

function HighlightedCode({ text, lang, dataProps: data }: { text: string; lang: string; dataProps: object }) {
  const tokens = useShikiTokens(text, lang);
  const lines = text.split("\n");
  const isDiff = lang === "diff";
  return (
    <div className="code-block" {...data}>
      <div className="code-toolbar">
        <span className="font-mono text-[var(--color-code-muted)]">{lang || "text"}</span>
        <CopyButton text={text} code />
      </div>
      <pre>
        <code>
          {lines.map((line, i) => {
            const diff = isDiff && line.startsWith("+") ? "add" : isDiff && line.startsWith("-") ? "del" : "";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
              <span key={i} className={`code-line ${diff}`}>
                <span className="line-no">{i + 1}</span>
                <span className="line-text">
                  {tokens?.[i]
                    ? tokens[i].map((t, j) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional
                        <span key={j} style={{ color: t.color }}>
                          {t.content}
                        </span>
                      ))
                    : line || " "}
                </span>
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}

function dataProps(props: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(props).filter(([k]) => k.startsWith("data-")));
}

let mermaidCounter = 0;

function MermaidDiagram({ code, ...rest }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const { resolved, palette, font } = useTheme();
  // biome-ignore lint/correctness/useExhaustiveDependencies: palette and font update CSS custom properties read via getComputedStyle
  useEffect(() => {
    let alive = true;
    import("mermaid")
      .then(async ({ default: mermaid }) => {
        const css = getComputedStyle(document.documentElement);
        const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "base",
          themeVariables: {
            darkMode: resolved === "dark",
            background: token("--color-surface", "#ffffff"),
            primaryColor: token("--color-indigo-tint", "#eef0fd"),
            primaryTextColor: token("--color-ink", "#17181c"),
            primaryBorderColor: token("--color-indigo-line", "#c9cef6"),
            secondaryColor: token("--color-paper-2", "#efeee9"),
            secondaryTextColor: token("--color-ink", "#17181c"),
            secondaryBorderColor: token("--color-line", "#e7e5e1"),
            tertiaryColor: token("--color-orange-soft", "#fff1de"),
            tertiaryTextColor: token("--color-ink", "#17181c"),
            tertiaryBorderColor: token("--color-orange-line", "#e89e4c"),
            lineColor: token("--color-muted", "#5d6370"),
            textColor: token("--color-ink", "#17181c"),
            mainBkg: token("--color-indigo-tint", "#eef0fd"),
            nodeBorder: token("--color-indigo-line", "#c9cef6"),
            clusterBkg: token("--color-paper", "#f5f4f1"),
            clusterBorder: token("--color-line", "#e7e5e1"),
            edgeLabelBackground: token("--color-surface", "#ffffff"),
            fontFamily: token("--font-sans", "sans-serif"),
          },
        });
        const { svg: out } = await mermaid.render(`mermaid-${++mermaidCounter}`, code);
        if (alive) setSvg(out);
      })
      .catch((err: unknown) => alive && setError(String(err)));
    return () => {
      alive = false;
    };
  }, [code, resolved, palette, font]);
  return (
    <figure className="mermaid" {...rest}>
      <div className="code-toolbar">
        <span className="font-mono text-muted">mermaid</span>
        <span>
          <button
            type="button"
            className={iconButton}
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.4, z - 0.2))}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className={iconButton}
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(3, z + 0.2))}
          >
            <ZoomIn size={14} />
          </button>
        </span>
      </div>
      <div className="mermaid-canvas">
        {error ? (
          <pre className="text-muted">{code}</pre>
        ) : svg ? (
          <RawHtml html={svg} style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }} />
        ) : (
          <span className="text-muted">Rendering diagram…</span>
        )}
      </div>
    </figure>
  );
}

/** Only for trusted renderer output: mermaid (securityLevel strict) SVG and KaTeX (trust disabled) HTML. */
function RawHtml({ html, tag: Tag = "div", ...rest }: { html: string; tag?: "div" | "span" } & ComponentProps<"div">) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: trusted, sanitized renderer output only
  return <Tag {...rest} dangerouslySetInnerHTML={{ __html: html }} />;
}

function MathBlock({ tex, display, ...rest }: { tex: string; display: boolean }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    import("./katex").then(({ renderTex }) => alive && setHtml(renderTex(tex, display))).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [tex, display]);
  const className = display ? "math-display" : "math-inline";
  if (html) return <RawHtml html={html} tag={display ? "div" : "span"} className={className} {...rest} />;
  const Tag = display ? "div" : "span";
  return (
    <Tag className={className} {...rest}>
      {tex}
    </Tag>
  );
}

function InlineCode({ node, children, ...props }: WithNode<"code">) {
  if (classes(node).includes("math-inline"))
    return <MathBlock tex={node ? hastText(node) : ""} display={false} {...dataProps(props)} />;
  return <code {...props}>{children}</code>;
}

const CALLOUT_ICONS: Record<string, typeof Info> = {
  note: Info,
  info: Info,
  tip: Lightbulb,
  success: Check,
  question: CircleHelp,
  warning: AlertTriangle,
  caution: AlertTriangle,
  important: AlertTriangle,
  danger: OctagonAlert,
};

function Callout({ node, children, className, ...props }: WithNode<"aside">) {
  const type = String(node?.properties.dataCallout ?? "note");
  const title = String(node?.properties.dataTitle ?? "Note");
  const fold = node?.properties.dataFold;
  const [open, setOpen] = useState(fold !== "-");
  const Icon = CALLOUT_ICONS[type] ?? Info;
  return (
    <aside className={className} {...props}>
      <button type="button" className="callout-title" onClick={() => fold && setOpen((o) => !o)} aria-expanded={open}>
        <Icon size={18} aria-hidden="true" />
        <strong>{title}</strong>
        {fold ? <ChevronDown size={16} className={open ? "" : "rotated"} /> : null}
      </button>
      {open ? <div className="callout-body">{children}</div> : null}
    </aside>
  );
}

const TableSort = createContext<{ col: number; dir: 1 | -1 } | null>(null);

function rowsOf(node?: Element): Element[] {
  return (node?.children ?? []).filter((c): c is Element => c.type === "element" && c.tagName === "tr");
}

function cellTexts(row: Element): string[] {
  return row.children.filter((c): c is Element => c.type === "element").map((c) => hastText(c).trim());
}

function SortableTable({ node, children, ...props }: WithNode<"table">) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keyboard users sort from the toolbar; the header row mirrors the state for screen readers.
  useEffect(() => {
    const cells = scrollRef.current?.querySelectorAll("th") ?? [];
    cells.forEach((cell, index) => {
      cell.setAttribute("aria-sort", sort?.col === index ? (sort.dir === 1 ? "ascending" : "descending") : "none");
    });
  }, [sort]);
  const sections = (node?.children ?? []).filter((c): c is Element => c.type === "element");
  const header = rowsOf(sections.find((s) => s.tagName === "thead"))[0];
  const body = rowsOf(sections.find((s) => s.tagName === "tbody"));
  const headers = header ? cellTexts(header) : [];
  const rows = body.map(cellTexts);
  const csv = [headers, ...rows].map((r) => r.map((v) => `"${v.replaceAll('"', '""')}"`).join(",")).join("\n");
  const md = [headers, headers.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
  return (
    <div className="table-wrap">
      <div className="code-toolbar">
        <span className="flex items-center gap-1.5 text-[12.5px] text-muted">
          Sort
          <Select
            size="sm"
            ariaLabel="Sort by column"
            value={sort ? String(sort.col) : ""}
            onChange={(next) => setSort(next === "" ? null : { col: Number(next), dir: 1 })}
            options={[
              { value: "", label: "None" },
              ...headers.map((header, index) => ({
                value: String(index),
                label: header || `Column ${index + 1}`,
              })),
            ]}
          />
          {sort ? (
            <button
              type="button"
              className="min-h-7 rounded-md border border-field bg-surface px-1.5 text-xs text-ink hover:bg-paper"
              aria-label={sort.dir === 1 ? "Sort descending" : "Sort ascending"}
              onClick={() => setSort((current) => (current ? { ...current, dir: current.dir === 1 ? -1 : 1 } : null))}
            >
              {sort.dir === 1 ? "↑" : "↓"}
            </button>
          ) : null}
        </span>
        <span>
          <CopyButton text={csv} label="CSV" />
          <CopyButton text={md} label="Markdown" />
        </span>
      </div>
      {/* Sorting lives on the header cells, which already print the column names. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: header clicks only reorder rows; the data stays readable either way */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the same data is available in the unified diff and CSV copy */}
      <div
        ref={scrollRef}
        className="table-scroll"
        onClick={(event) => {
          const cell = (event.target as HTMLElement).closest("th");
          if (!cell) return;
          const index = Array.from(cell.parentElement?.children ?? []).indexOf(cell);
          if (index < 0) return;
          setSort((s) => (s?.col === index ? { col: index, dir: s.dir === 1 ? -1 : 1 } : { col: index, dir: 1 }));
        }}
      >
        <TableSort.Provider value={sort}>
          <table {...props}>{children}</table>
        </TableSort.Provider>
      </div>
    </div>
  );
}

function SortedBody({ node, children, ...props }: WithNode<"tbody">) {
  const sort = useContext(TableSort);
  const rendered = (Array.isArray(children) ? children : [children]).filter(
    (c): c is ReactNode => typeof c === "object" && c !== null,
  );
  if (!sort) return <tbody {...props}>{rendered}</tbody>;
  const keys = rowsOf(node).map((r) => cellTexts(r)[sort.col] ?? "");
  const order = keys
    .map((key, i) => ({ key, i }))
    .sort((a, b) => sort.dir * a.key.localeCompare(b.key, undefined, { numeric: true }))
    .map(({ i }) => rendered[i]);
  return <tbody {...props}>{order}</tbody>;
}

function LazyImage({ node: _node, src, alt, ...props }: WithNode<"img">) {
  const [zoomed, setZoomed] = useState(false);
  const safe = safeUrl(src, false);
  const url = safe ? assetUrl(safe) : undefined;
  return (
    <>
      <button type="button" className="image-button" onClick={() => setZoomed(true)}>
        <img {...props} src={url} alt={alt ?? ""} loading="lazy" decoding="async" />
      </button>
      {zoomed ? (
        <button type="button" className="lightbox" onClick={() => setZoomed(false)} aria-label="Close image">
          <img src={url} alt={alt ?? ""} />
        </button>
      ) : null}
    </>
  );
}

/** Only http(s), mailto and relative/fragment URLs survive; `javascript:`/`data:` etc. are dropped. */
export function safeUrl(url: unknown, allowMailto = true): string | undefined {
  if (typeof url !== "string") return undefined;
  // Browsers ignore control characters and whitespace inside schemes ("java\tscript:").
  const probe = [...url]
    .filter((ch) => ch.charCodeAt(0) > 0x20)
    .join("")
    .toLowerCase();
  if (probe.startsWith("//")) return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(probe)?.[1];
  if (!scheme || scheme === "http" || scheme === "https" || (allowMailto && scheme === "mailto")) return url.trim();
  return undefined;
}

function ExternalLink({ node: _node, href: rawHref, ...props }: WithNode<"a">) {
  const href = safeUrl(rawHref);
  const external = typeof href === "string" && /^https?:/.test(href);
  return <a {...props} href={href} {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})} />;
}

const components = {
  pre: CodeBlock,
  code: InlineCode,
  aside: Callout,
  table: SortableTable,
  tbody: SortedBody,
  img: LazyImage,
  a: ExternalLink,
};

/** Default-bundle block reader: Remark/Rehype → React with source offsets and comment highlights. */
export function MarkdownView({
  source,
  highlights,
  activeThreadId,
  onAnchorClick,
}: {
  source: string;
  highlights: HighlightRange[];
  activeThreadId?: string | null;
  onAnchorClick?: (threadId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [mathReady, setMathReady] = useState(mathLoaded);
  useEffect(() => {
    if (!mathReady && needsMath(source)) void loadMath().then(() => setMathReady(true));
  }, [source, mathReady]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: mathReady swaps the processor inside the pipeline
  const content = useMemo(
    () => hastToReact(markdownToHast(source, highlights), components),
    [source, highlights, mathReady],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-apply after every re-render of the marks
  useEffect(() => {
    for (const mark of ref.current?.querySelectorAll<HTMLElement>("mark.comment-anchor") ?? []) {
      mark.classList.toggle(
        "active",
        !!activeThreadId && (mark.dataset.threadId ?? "").split(" ").includes(activeThreadId),
      );
    }
  }, [activeThreadId, content]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: highlight clicks mirror the comment list, which is keyboard accessible
    <div
      ref={ref}
      className="markdown-body"
      onClick={(event) => {
        const mark = (event.target as HTMLElement).closest<HTMLElement>("mark.comment-anchor");
        const id = mark?.dataset.threadId?.split(" ")[0];
        if (id) onAnchorClick?.(id);
      }}
    >
      {content}
    </div>
  );
}
