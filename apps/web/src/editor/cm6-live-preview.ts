import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { StateEffect } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { type EditorAnchor, locateAnchors } from "./anchors";
import { addColumn, addRow, cellOffset, formatTable, parseTable, tableBounds } from "./table";
import { ScholiaYjsProvider } from "./yjs-provider";

export type EditorCommand =
  | "paragraph"
  | "heading"
  | "bold"
  | "italic"
  | "strike"
  | "link"
  | "code"
  | "bullet"
  | "checklist"
  | "table"
  | "image"
  | "table-row"
  | "table-column"
  | "table-format";

export type { EditorAnchor };

export interface MentionOption {
  label: string;
  detail: string;
}

export interface HoverBlock {
  /** Viewport coordinates of the block's first line, for the floating gutter. */
  top: number;
  left: number;
  from: number;
  to: number;
  text: string;
}

export interface CollaborativeEditor {
  view: EditorView;
  provider: ScholiaYjsProvider;
  run: (command: EditorCommand) => void;
  insert: (text: string) => void;
  getSelection: () => { from: number; to: number; quote: string } | null;
  addAnchorByQuote: (quote: string) => void;
  scrollToHeading: (heading: string) => void;
  removeSlashTrigger: () => void;
  destroy: () => void;
}

const MENTION_RE = /@[\p{L}\p{N}_.-]*$/u;

const mentionCompletion = (mentions: MentionOption[]) => (context: CompletionContext) => {
  const word = context.matchBefore(MENTION_RE);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  return {
    from: word.from,
    options: mentions.map((mention) => ({
      label: `@${mention.label}`,
      detail: mention.detail,
      apply: `@${mention.label.replaceAll(" ", "-")} `,
    })),
  } satisfies CompletionResult;
};

const livePreviewStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.8em", fontWeight: "800", lineHeight: "1.2", color: "#17181C" },
  { tag: tags.heading2, fontSize: "1.4em", fontWeight: "700", lineHeight: "1.25", color: "#17181C" },
  { tag: tags.heading3, fontSize: "1.2em", fontWeight: "700", lineHeight: "1.3", color: "#17181C" },
  { tag: tags.heading4, fontSize: "1.05em", fontWeight: "700", lineHeight: "1.35", color: "#17181C" },
  { tag: tags.strong, fontWeight: "700", color: "#17181C" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "#626875" },
  { tag: tags.link, color: "#2F38A8", textDecoration: "underline" },
  { tag: tags.url, color: "#9A9EA8" },
  {
    tag: tags.monospace,
    fontFamily: "var(--font-mono)",
    background: "#F1F0EC",
    borderRadius: "5px",
    padding: "1px 4px",
  },
  { tag: tags.quote, color: "#3F434C" },
  { tag: tags.processingInstruction, color: "#9A9EA8" },
  { tag: tags.meta, color: "#9A9EA8" },
]);

const refreshAnchors = StateEffect.define<null>();
const anchorMark = Decoration.mark({ class: "cm-comment-anchor" });

/** Formatting markers that are hidden on inactive lines (Obsidian Live Preview). */
const HIDDEN_MARKS = new Set([
  "HeaderMark",
  "EmphasisMark",
  "StrongMark",
  "StrikethroughMark",
  "CodeMark",
  "QuoteMark",
  "LinkMark",
  "URL",
  "Escape",
]);

function activeLineNumbers(view: EditorView): Set<number> {
  const lines = new Set<number>();
  for (const range of view.state.selection.ranges) lines.add(view.state.doc.lineAt(range.head).number);
  return lines;
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const ranges: { from: number; to: number; value: Decoration }[] = [];
      const active = activeLineNumbers(view);
      for (const visible of view.visibleRanges) {
        syntaxTree(view.state).iterate({
          from: visible.from,
          to: visible.to,
          enter: (node) => {
            if (!HIDDEN_MARKS.has(node.name) || node.to <= node.from) return;
            if (active.has(view.state.doc.lineAt(node.from).number)) return;
            // Block markers keep their trailing space visible unless it is hidden with them.
            const eatsSpace = node.name === "HeaderMark" || node.name === "QuoteMark";
            const to = eatsSpace && view.state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            ranges.push({ from: node.from, to, value: Decoration.replace({}) });
          },
        });
      }
      return Decoration.set(
        ranges.map((range) => range.value.range(range.from, range.to)),
        true,
      );
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Callout lines (`> [!NOTE]`) get the reader's callout background inside the editor. */
const calloutLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged)
        this.decorations = this.build(update.view);
    }
    build(view: EditorView): DecorationSet {
      const ranges: { from: number; to: number; value: Decoration }[] = [];
      const active = activeLineNumbers(view);
      for (const visible of view.visibleRanges) {
        let pos = visible.from;
        while (pos <= visible.to) {
          const line = view.state.doc.lineAt(pos);
          const marker = /^>\s*\[!\w+\][+-]?/.exec(line.text);
          if (marker) {
            ranges.push({ from: line.from, to: line.from, value: Decoration.line({ class: "cm-callout-line" }) });
            if (!active.has(line.number)) {
              ranges.push({ from: line.from, to: line.from + marker[0].length, value: Decoration.replace({}) });
            }
          }
          if (line.to >= view.state.doc.length) break;
          pos = line.to + 1;
        }
      }
      return Decoration.set(
        ranges.map((range) => range.value.range(range.from, range.to)),
        true,
      );
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** `@mention` chips, drawn as a mark rather than raw text. */
const mentionChips = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view);
    }
    build(view: EditorView): DecorationSet {
      const ranges: { from: number; to: number; value: Decoration }[] = [];
      for (const visible of view.visibleRanges) {
        const text = view.state.doc.sliceString(visible.from, visible.to);
        const regex = /@[\p{L}\p{N}_.-]+/gu;
        let match = regex.exec(text);
        while (match) {
          ranges.push({
            from: visible.from + match.index,
            to: visible.from + match.index + match[0].length,
            value: Decoration.mark({ class: "cm-mention" }),
          });
          match = regex.exec(text);
        }
      }
      return Decoration.set(
        ranges.map((range) => range.value.range(range.from, range.to)),
        true,
      );
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

class CommentBubble extends WidgetType {
  constructor(readonly count: number) {
    super();
  }
  eq(other: CommentBubble) {
    return other.count === this.count;
  }
  toDOM() {
    const bubble = document.createElement("span");
    bubble.className = "cm-comment-bubble";
    bubble.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span>${this.count}</span>`;
    bubble.setAttribute("aria-label", `${this.count} open comment${this.count === 1 ? "" : "s"}`);
    return bubble;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * Comment highlights inside the editor: anchors are pinned as Y.RelativePositions once the doc syncs, so they
 * follow the text through local, remote and agent edits exactly like the server-side anchors do.
 */
function commentHighlights(doc: Y.Doc, anchors: { start: Y.RelativePosition; end: Y.RelativePosition }[]) {
  const build = (view: EditorView): DecorationSet => {
    const ranges: { from: number; to: number; value: Decoration }[] = [];
    const byLine = new Map<number, number>();
    for (const anchor of anchors) {
      const from = Y.createAbsolutePositionFromRelativePosition(anchor.start, doc)?.index ?? -1;
      const to = Y.createAbsolutePositionFromRelativePosition(anchor.end, doc)?.index ?? -1;
      if (from < 0 || to <= from || from > view.state.doc.length) continue;
      ranges.push({ from, to, value: anchorMark });
      const line = view.state.doc.lineAt(from);
      byLine.set(line.to, (byLine.get(line.to) ?? 0) + 1);
    }
    for (const [to, count] of byLine) {
      ranges.push({ from: to, to, value: Decoration.widget({ widget: new CommentBubble(count), side: 1 }) });
    }
    return Decoration.set(
      ranges.sort((a, b) => a.from - b.from || a.to - b.to).map((range) => range.value.range(range.from, range.to)),
      true,
    );
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.transactions.some((t) => t.effects.some((e) => e.is(refreshAnchors)))) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** Rewrites the table around the cursor via `transform`, re-formatting it, and returns false outside tables. */
function editTable(
  view: EditorView,
  transform: (
    table: NonNullable<ReturnType<typeof parseTable>>,
    row: number,
    col: number,
  ) => {
    table: NonNullable<ReturnType<typeof parseTable>>;
    row: number;
    col: number;
  },
): boolean {
  const state = view.state;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const lines = state.doc.toString().split("\n");
  const bounds = tableBounds(lines, line.number - 1);
  if (!bounds) return false;
  const table = parseTable(lines.slice(bounds.from, bounds.to + 1));
  if (!table) return false;
  const rowIndex = line.number - 1 - bounds.from;
  const col = Math.min(
    table.header.length - 1,
    Math.max(0, line.text.slice(0, head - line.from).split("|").length - 2),
  );
  const next = transform(table, rowIndex, col);
  const text = formatTable(next.table);
  const from = state.doc.line(bounds.from + 1).from;
  const to = state.doc.line(bounds.to + 1).to;
  const rowLines = text.split("\n");
  const targetRow = Math.min(next.row, rowLines.length - 1);
  const offset =
    rowLines.slice(0, targetRow).reduce((n, l) => n + l.length + 1, 0) +
    cellOffset(rowLines[targetRow] ?? "", next.col);
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + offset } });
  return true;
}

/** Tab / Shift-Tab move between cells (adding a row at the end) and keep the table formatted. */
const tableKeymap = keymap.of([
  {
    key: "Tab",
    run: (view) =>
      editTable(view, (table, row, col) => {
        const lastCol = table.header.length - 1;
        if (col < lastCol) return { table, row, col: col + 1 };
        const bodyRow = row <= 1 ? 2 : row + 1;
        const grown = bodyRow - 2 >= table.rows.length ? addRow(table) : table;
        return { table: grown, row: bodyRow, col: 0 };
      }),
  },
  {
    key: "Shift-Tab",
    run: (view) =>
      editTable(view, (table, row, col) =>
        col > 0 ? { table, row, col: col - 1 } : { table, row: row > 2 ? row - 1 : 0, col: table.header.length - 1 },
      ),
  },
]);

/** The contiguous non-empty, non-heading block around a line (for the gutter drag handle). */
function blockAt(view: EditorView, lineNumber: number): { from: number; to: number; text: string } {
  const doc = view.state.doc;
  let start = lineNumber;
  let end = lineNumber;
  const isBreak = (n: number) => {
    const text = doc.line(n).text;
    return text.trim() === "" || /^#{1,6}\s/.test(text);
  };
  if (!isBreak(lineNumber)) {
    while (start > 1 && !isBreak(start - 1)) start--;
    while (end < doc.lines && !isBreak(end + 1)) end++;
  }
  const from = doc.line(start).from;
  const to = doc.line(end).to;
  return { from, to, text: doc.sliceString(from, to) };
}

class EmptyHint extends WidgetType {
  toDOM() {
    const hint = document.createElement("span");
    hint.className = "cm-empty-hint";
    hint.textContent = "Type / for blocks, @ to mention a person or agent";
    return hint;
  }
  ignoreEvent() {
    return true;
  }
}

/** Board 04 empty-line hint, shown on the active empty line (not merely an empty document). */
const emptyLineHint = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) this.decorations = this.build(update.view);
    }
    build(view: EditorView): DecorationSet {
      const ranges: { from: number; value: Decoration }[] = [];
      for (const range of view.state.selection.ranges) {
        const line = view.state.doc.lineAt(range.head);
        if (line.text.trim() === "") {
          ranges.push({ from: line.to, value: Decoration.widget({ widget: new EmptyHint(), side: 1 }) });
        }
      }
      return Decoration.set(
        ranges.map((range) => range.value.range(range.from)),
        true,
      );
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const COLORS = ["#B45309", "#1F7A4D", "#7C3AED", "#BE123C", "#0E7490"];

/**
 * Lazy-loaded CodeMirror 6 + y-codemirror.next editor (spec §5.2). Imported only after a human clicks
 * "Edit", so none of this code ships in the default reader bundle.
 */
export function mountCollaborativeEditor(options: {
  parent: HTMLElement;
  url: string;
  userName: string;
  onEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
  onStatus?: (status: "connecting" | "synced" | "closed", reason?: string) => void;
  uploadImage?: (file: File) => Promise<string>;
  /** Open comment anchors at `baseMarkdown` (the reader's head) to highlight inside the editor. */
  anchors?: EditorAnchor[];
  baseMarkdown?: string;
  onTableContext?: (inTable: boolean) => void;
  /** Slash menu state: the typed `/query` and where it starts, or null when closed. */
  onSlash?: (state: { query: string; lineFrom: number } | null) => void;
  /** Left-margin `+` / drag handle target, in viewport coordinates. */
  onHoverBlock?: (block: HoverBlock | null) => void;
  mentions?: MentionOption[];
  onNotice?: (message: string) => void;
}): CollaborativeEditor {
  const doc = new Y.Doc();
  const text = doc.getText("markdown");
  const pinned: { start: Y.RelativePosition; end: Y.RelativePosition }[] = [];
  const provider = new ScholiaYjsProvider(options.url, doc, {
    onEvent: options.onEvent,
    onStatus: (status, reason) => {
      if (status === "synced" && options.anchors?.length && pinned.length === 0) {
        for (const range of locateAnchors(text.toString(), options.baseMarkdown ?? "", options.anchors)) {
          pinned.push({
            start: Y.createRelativePositionFromTypeIndex(text, range.start, 0),
            end: Y.createRelativePositionFromTypeIndex(text, range.end, -1),
          });
        }
        queueMicrotask(() => view.dispatch({ effects: refreshAnchors.of(null) }));
      }
      options.onStatus?.(status, reason);
    },
  });
  const color = COLORS[[...options.userName].reduce((h, c) => h + c.charCodeAt(0), 0) % COLORS.length] ?? "#B45309";
  provider.awareness.setLocalStateField("user", { name: options.userName, color, colorLight: `${color}33` });
  // Undo only this user's own changes, never an agent's or another editor's.
  const undoManager = new Y.UndoManager(text);

  const insert = (value: string) => {
    const { from, to } = view.state.selection.main;
    view.dispatch({ changes: { from, to, insert: value }, selection: { anchor: from + value.length } });
    view.focus();
  };
  const wrap = (mark: string) => {
    const { from, to } = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to);
    view.dispatch({
      changes: { from, to, insert: `${mark}${selected}${mark}` },
      selection: { anchor: from + mark.length, head: to + mark.length },
    });
    view.focus();
  };
  const selectedLines = (view: EditorView) => {
    const lines: { from: number; to: number; text: string }[] = [];
    const seen = new Set<number>();
    for (const range of view.state.selection.ranges) {
      const first = view.state.doc.lineAt(range.from).number;
      const last = view.state.doc.lineAt(range.to).number;
      for (let n = first; n <= last; n++) {
        if (seen.has(n)) continue;
        seen.add(n);
        const line = view.state.doc.line(n);
        lines.push({ from: line.from, to: line.to, text: line.text });
      }
    }
    return lines;
  };
  const togglePrefix = (view: EditorView, prefix: string) => {
    const lines = selectedLines(view);
    const strip = /^\s*(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|#{1,6}\s+)?/;
    const all = lines.every((line) => line.text.startsWith(prefix));
    const changes = lines.map((line) => ({
      from: line.from,
      to: line.from + (line.text.match(strip)?.[0].length ?? 0),
      insert: all ? "" : prefix,
    }));
    view.dispatch({ changes });
    view.focus();
  };
  const setHeading = (view: EditorView, level: number) => {
    const line = view.state.doc.lineAt(view.state.selection.main.from);
    const match = /^(#{1,6})\s+/.exec(line.text);
    const changes = {
      from: line.from,
      to: line.from + (match?.[0].length ?? 0),
      insert: match?.[1]?.length === level ? "" : `${"#".repeat(level)} `,
    };
    view.dispatch({ changes });
    view.focus();
  };
  const applyLink = (view: EditorView) => {
    const { from, to } = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to) || "text";
    const inserted = `[${selected}](https://)`;
    view.dispatch({
      changes: { from, to, insert: inserted },
      selection: { anchor: from + selected.length + 3, head: from + inserted.length - 1 },
    });
    view.focus();
  };
  const pickImage = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/avif";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file && options.uploadImage) {
        void options
          .uploadImage(file)
          .then((md) => insert(`${md}\n`))
          .catch(() => options.onNotice?.("Image upload failed"));
      }
    };
    input.click();
  };
  const reportSlash = (state: EditorView["state"]) => {
    if (!options.onSlash) return;
    const line = state.doc.lineAt(state.selection.main.head);
    const before = line.text.slice(0, state.selection.main.head - line.from);
    const match = /(^|\s)\/([\p{L}\p{N}-]*)$/u.exec(before);
    options.onSlash(match ? { query: match[2] ?? "", lineFrom: line.from } : null);
  };

  const view = new EditorView({
    parent: options.parent,
    extensions: [
      tableKeymap,
      keymap.of([
        {
          key: "Mod-b",
          run: () => {
            wrap("**");
            return true;
          },
        },
        {
          key: "Mod-i",
          run: () => {
            wrap("*");
            return true;
          },
        },
        {
          key: "Mod-Shift-x",
          run: () => {
            wrap("~~");
            return true;
          },
        },
        {
          key: "Mod-k",
          run: (v) => {
            applyLink(v);
            return true;
          },
        },
        ...yUndoManagerKeymap,
        ...defaultKeymap,
      ]),
      livePreview,
      calloutLines,
      mentionChips,
      emptyLineHint,
      commentHighlights(doc, pinned),
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet && !update.docChanged) return;
        const line = update.state.doc.lineAt(update.state.selection.main.head);
        options.onTableContext?.(line.text.trimStart().startsWith("|"));
        reportSlash(update.state);
      }),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(livePreviewStyle),
      EditorView.lineWrapping,
      placeholder("Type / for blocks, @ to mention a person or agent"),
      autocompletion({ override: [mentionCompletion(options.mentions ?? [])], icons: false }),
      yCollab(text, provider.awareness, { undoManager }),
      EditorView.domEventHandlers({
        drop(event) {
          const raw = event.dataTransfer?.getData("application/x-scholia-block");
          if (raw) {
            try {
              const block = JSON.parse(raw) as { from: number; to: number; text: string };
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
              if (pos === null || (pos >= block.from && pos <= block.to)) return false;
              event.preventDefault();
              // CodeMirror resolves every change against the original document, so the
              // insertion stays at the original target offset.
              const doc = view.state.doc;
              if (doc.sliceString(block.from, block.to) !== block.text) return false;
              // Drop on Markdown block boundaries, never inside a paragraph, list, fence or table.
              const dropBlock = blockAt(view, doc.lineAt(pos).number);
              if (dropBlock.from >= block.from && dropBlock.from <= block.to) return false;
              const trailing = doc.sliceString(block.to, block.to + 1);
              const removeTo = trailing === "\n" ? block.to + 1 : block.to;
              view.dispatch({
                changes: [
                  { from: block.from, to: removeTo },
                  // The blank line keeps the moved block a block instead of merging it.
                  { from: dropBlock.from, insert: `${block.text}\n\n` },
                ],
              });
              return true;
            } catch {
              return false;
            }
          }
          const file = event.dataTransfer?.files[0];
          if (!file?.type.startsWith("image/") || !options.uploadImage) return false;
          event.preventDefault();
          void options
            .uploadImage(file)
            .then((md) => insert(`${md}\n`))
            .catch(() => options.onNotice?.("Image upload failed"));
          return true;
        },
        mousemove(event) {
          if (!options.onHoverBlock) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos === null) return false;
          const line = view.state.doc.lineAt(pos);
          const block = blockAt(view, line.number);
          const coords = view.coordsAtPos(block.from);
          if (!coords) return false;
          options.onHoverBlock({ top: coords.top, left: coords.left, ...block });
          return false;
        },
      }),
    ],
  });

  reportSlash(view.state);

  return {
    view,
    provider,
    insert,
    getSelection() {
      const { from, to } = view.state.selection.main;
      if (from === to) return null;
      return { from, to, quote: view.state.sliceDoc(from, to) };
    },
    addAnchorByQuote(quote: string) {
      const index = text.toString().indexOf(quote);
      if (index < 0) return;
      pinned.push({
        start: Y.createRelativePositionFromTypeIndex(text, index, 0),
        end: Y.createRelativePositionFromTypeIndex(text, index + quote.length, -1),
      });
      view.dispatch({ effects: refreshAnchors.of(null) });
    },
    scrollToHeading(heading: string) {
      const needle = heading.replace(/^#+\s*/, "").trim();
      if (!needle) return;
      const index = view.state.doc.toString().indexOf(needle);
      if (index < 0) return;
      view.dispatch({ selection: { anchor: index }, effects: EditorView.scrollIntoView(index, { y: "start" }) });
      view.focus();
    },
    removeSlashTrigger() {
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      const before = line.text.slice(0, view.state.selection.main.head - line.from);
      const match = /(^|\s)\/([\p{L}\p{N}-]*)$/u.exec(before);
      if (!match) return;
      const length = (match[2]?.length ?? 0) + 1;
      view.dispatch({ changes: { from: view.state.selection.main.head - length, to: view.state.selection.main.head } });
      reportSlash(view.state);
      view.focus();
    },
    run(command) {
      if (command === "paragraph") setHeading(view, 0);
      else if (command === "heading") setHeading(view, 2);
      else if (command === "bold") wrap("**");
      else if (command === "italic") wrap("*");
      else if (command === "strike") wrap("~~");
      else if (command === "link") applyLink(view);
      else if (command === "code") wrap("`");
      else if (command === "bullet") togglePrefix(view, "- ");
      else if (command === "checklist") togglePrefix(view, "- [ ] ");
      else if (command === "table") insert("\n| Column | Column |\n| --- | --- |\n|  |  |\n");
      else if (command === "image") pickImage();
      else if (command === "table-row")
        editTable(view, (t, row, col) => ({
          table: addRow(t, row >= 2 ? row - 2 : -1),
          row: row >= 2 ? row + 1 : 2,
          col,
        }));
      else if (command === "table-column")
        editTable(view, (t, row, col) => ({ table: addColumn(t, col), row, col: col + 1 }));
      else if (command === "table-format") editTable(view, (t, row, col) => ({ table: t, row, col }));
      view.focus();
    },
    destroy() {
      provider.destroy();
      view.destroy();
      doc.destroy();
    },
  };
}
