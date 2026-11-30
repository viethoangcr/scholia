import type { Element, ElementContent, Root as HastRoot, Properties, Text } from "hast";
import type { Blockquote, Root as MdastRoot, Text as MdText, Paragraph } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toHast } from "mdast-util-to-hast";
import { gfm } from "micromark-extension-gfm";
import { visit } from "unist-util-visit";

export interface HighlightRange {
  id: string;
  start: number;
  end: number;
}

export const CALLOUT_TYPES = [
  "note",
  "tip",
  "info",
  "warning",
  "danger",
  "caution",
  "important",
  "success",
  "question",
];
const CALLOUT_RE = /^\[!([a-zA-Z]+)\]([+-]?)[ \t]*([^\n]*)\n?/;

/** Obsidian callouts: `> [!NOTE] Title` blockquotes become `<aside class="callout callout-note">`. */
export function remarkCallouts() {
  return (tree: MdastRoot) => {
    visit(tree, "blockquote", (node: Blockquote) => {
      const paragraph = node.children[0] as Paragraph | undefined;
      const first = paragraph?.type === "paragraph" ? (paragraph.children[0] as MdText | undefined) : undefined;
      if (first?.type !== "text") return;
      const m = CALLOUT_RE.exec(first.value);
      if (!m?.[1]) return;
      const type = m[1].toLowerCase();
      // Strip the marker but keep the text node's source position exact.
      first.value = first.value.slice(m[0].length);
      if (first.position) {
        first.position.start.offset = (first.position.start.offset ?? 0) + m[0].length;
      }
      if (!first.value && paragraph) paragraph.children.shift();
      node.data = {
        hName: "aside",
        hProperties: {
          className: ["callout", `callout-${CALLOUT_TYPES.includes(type) ? type : "note"}`],
          dataCallout: type,
          dataTitle: m[3] || type[0]?.toUpperCase() + type.slice(1),
          dataFold: m[2] || undefined,
        },
      };
    });
  };
}

interface SyntaxExtension {
  micromark: ReturnType<typeof gfm>;
  fromMarkdown: ReturnType<typeof gfmFromMarkdown>;
}

// Parse-only syntax: remark-gfm/remark-math (and unified/vfile) would also ship Markdown serializers the reader never
// uses, so the default bundle calls micromark + mdast-util-to-hast directly.
const GFM: SyntaxExtension = { micromark: gfm(), fromMarkdown: gfmFromMarkdown() };
let syntax: SyntaxExtension[] = [GFM];
let mathReady = false;

function parse(source: string): MdastRoot {
  const tree = fromMarkdown(source, {
    extensions: syntax.map((e) => e.micromark),
    mdastExtensions: syntax.flatMap((e) => e.fromMarkdown),
  });
  remarkCallouts()(tree);
  return tree;
}

/** `$` delimiters are the only trigger for the (lazy) math syntax. */
export function needsMath(source: string): boolean {
  return source.includes("$");
}

export function mathLoaded(): boolean {
  return mathReady;
}

/** Loads the math syntax on demand (only documents containing `$` pay for it). */
export async function loadMath(): Promise<void> {
  if (mathReady) return;
  const [{ math }, { mathFromMarkdown }] = await Promise.all([
    import("micromark-extension-math"),
    import("mdast-util-math"),
  ]);
  syntax = [GFM, { micromark: math(), fromMarkdown: [mathFromMarkdown()] }];
  mathReady = true;
}

/** Elements whose text is rendered by a dedicated component (code, math) and must stay intact. */
function isAtomic(element: Element): boolean {
  const className = element.properties.className;
  const classes = Array.isArray(className) ? className.map(String) : [];
  return element.tagName === "pre" || classes.includes("math-inline") || classes.includes("math-display");
}

/** Exact source start of a text node, or null when the rendered text differs from the source (escapes, entities). */
export function exactTextStart(source: string, node: Text): number | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  const slice = source.slice(start, end);
  if (slice === node.value) return start;
  const idx = slice.indexOf(node.value);
  return idx === -1 ? null : start + idx;
}

function segment(start: number, end: number, value: string, highlights: HighlightRange[]): ElementContent[] {
  const cuts = new Set([start, end]);
  for (const h of highlights) {
    if (h.end <= start || h.start >= end) continue;
    cuts.add(Math.max(start, h.start));
    cuts.add(Math.min(end, h.end));
  }
  const points = [...cuts].sort((a, b) => a - b);
  const out: ElementContent[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i] ?? start;
    const b = points[i + 1] ?? end;
    if (b <= a) continue;
    const threads = highlights.filter((h) => h.start < b && h.end > a).map((h) => h.id);
    const properties: Properties = { dataUtf16Start: a, dataUtf16End: b };
    if (threads.length > 0) {
      properties.className = ["comment-anchor"];
      properties.dataThreadId = threads.join(" ");
    }
    out.push({
      type: "element",
      tagName: threads.length > 0 ? "mark" : "span",
      properties,
      children: [{ type: "text", value: value.slice(a - start, b - start) }],
    });
  }
  return out;
}

/**
 * Attaches `data-utf16-start/end` to every element and text span (spec §5.1) and wraps open-comment ranges
 * in `<mark class="comment-anchor" data-thread-id>`.
 */
export function annotateOffsets(tree: HastRoot, source: string, highlights: HighlightRange[]): void {
  const walk = (parent: HastRoot | Element) => {
    const next: (typeof parent.children)[number][] = [];
    for (const child of parent.children) {
      if (child.type === "element") {
        const { start, end } = child.position ?? {};
        if (start?.offset !== undefined && end?.offset !== undefined) {
          child.properties.dataUtf16Start = start.offset;
          child.properties.dataUtf16End = end.offset;
        }
        if (!isAtomic(child)) walk(child);
        next.push(child);
      } else if (child.type === "text" && child.value.trim() !== "" && child.position) {
        const exact = exactTextStart(source, child);
        if (exact !== null) {
          next.push(...segment(exact, exact + child.value.length, child.value, highlights));
        } else {
          const s = child.position.start.offset ?? 0;
          const e = child.position.end.offset ?? s;
          const hit = highlights.filter((h) => h.start < e && h.end > s).map((h) => h.id);
          next.push({
            type: "element",
            tagName: hit.length > 0 ? "mark" : "span",
            properties: {
              dataUtf16Start: s,
              dataUtf16End: e,
              dataApprox: "true",
              ...(hit.length > 0 ? { className: ["comment-anchor"], dataThreadId: hit.join(" ") } : {}),
            },
            children: [child],
          });
        }
      } else {
        next.push(child);
      }
    }
    parent.children = next as typeof parent.children;
  };
  walk(tree);
}

export function markdownToHast(source: string, highlights: HighlightRange[] = []): HastRoot {
  const tree = toHast(parse(source)) as HastRoot;
  annotateOffsets(tree, source, highlights);
  return tree;
}

export interface OutlineItem {
  depth: number;
  text: string;
  offset: number;
}

/** ATX headings for the outline, with their source offsets. */
export function outline(source: string): OutlineItem[] {
  const tree = parse(source);
  const items: OutlineItem[] = [];
  visit(tree, "heading", (node) => {
    const text = node.children
      .map((child) => ("value" in child ? String(child.value) : ""))
      .join("")
      .trim();
    items.push({ depth: node.depth, text, offset: node.position?.start.offset ?? 0 });
  });
  return items;
}
