import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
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
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { type EditorAnchor, locateAnchors } from "./anchors";
import { addColumn, addRow, cellOffset, formatTable, parseTable, tableBounds } from "./table";
import { ScholiaYjsProvider } from "./yjs-provider";

export type EditorCommand =
  | "heading"
  | "bold"
  | "italic"
  | "code"
  | "table"
  | "image"
  | "table-row"
  | "table-column"
  | "table-format";

export type { EditorAnchor };

export interface CollaborativeEditor {
  view: EditorView;
  provider: ScholiaYjsProvider;
  run: (command: EditorCommand) => void;
  insert: (text: string) => void;
  destroy: () => void;
}

const SLASH_BLOCKS = [
  { label: "/heading", detail: "Section heading", insert: "## " },
  { label: "/callout", detail: "Obsidian callout", insert: "> [!NOTE] Title\n> " },
  { label: "/warning", detail: "Warning callout", insert: "> [!WARNING] Title\n> " },
  { label: "/table", detail: "GFM table", insert: "| Column | Column |\n| --- | --- |\n|  |  |\n" },
  { label: "/code", detail: "Code block", insert: "```ts\n\n```\n" },
  {
    label: "/mermaid",
    detail: "Mermaid diagram · flowchart, sequence, state",
    insert: "```mermaid\nflowchart LR\n  A --> B\n```\n",
  },
  { label: "/math", detail: "KaTeX block", insert: "$$\n\n$$\n" },
];

function slashCommands(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/(^|\s)\/[a-z]*$/);
  if (!word) return null;
  const from = word.text.startsWith("/") ? word.from : word.from + 1;
  return {
    from,
    options: SLASH_BLOCKS.map((block) => ({ label: block.label, detail: block.detail, apply: block.insert })),
  };
}

const livePreviewStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.8em", fontWeight: "700" },
  { tag: tags.heading2, fontSize: "1.4em", fontWeight: "700" },
  { tag: tags.heading3, fontSize: "1.2em", fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "#2453D6", textDecoration: "underline" },
  { tag: tags.monospace, fontFamily: "var(--mono)", background: "#F4F5F7" },
  { tag: tags.quote, color: "#3D424C" },
  { tag: tags.processingInstruction, color: "#9AA0AB" },
  { tag: tags.meta, color: "#9AA0AB" },
]);

const refreshAnchors = StateEffect.define<null>();
const anchorMark = Decoration.mark({ class: "cm-comment-anchor" });

/**
 * Comment highlights inside the editor: anchors are pinned as Y.RelativePositions once the doc syncs, so they
 * follow the text through local, remote and agent edits exactly like the server-side anchors do.
 */
function commentHighlights(doc: Y.Doc, anchors: { start: Y.RelativePosition; end: Y.RelativePosition }[]) {
  const build = (): DecorationSet => {
    const ranges = anchors
      .map((a) => ({
        from: Y.createAbsolutePositionFromRelativePosition(a.start, doc)?.index ?? -1,
        to: Y.createAbsolutePositionFromRelativePosition(a.end, doc)?.index ?? -1,
      }))
      .filter((r) => r.from >= 0 && r.to > r.from)
      .sort((a, b) => a.from - b.from);
    return Decoration.set(ranges.map((r) => anchorMark.range(r.from, r.to)));
  };
  return ViewPlugin.fromClass(
    class {
      decorations = build();
      update(update: ViewUpdate) {
        if (update.docChanged || update.transactions.some((t) => t.effects.some((e) => e.is(refreshAnchors)))) {
          this.decorations = build();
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

const COLORS = ["#B45309", "#1F7A4D", "#7C3AED", "#BE123C", "#0E7490"];

/**
 * Lazy-loaded CodeMirror 6 + y-codemirror.next editor (spec §5.2). Imported only after a human clicks
 * "Edit manually", so none of this code ships in the default reader bundle.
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
  const pickImage = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/avif";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file && options.uploadImage) void options.uploadImage(file).then((md) => insert(`${md}\n`));
    };
    input.click();
  };

  const view = new EditorView({
    parent: options.parent,
    extensions: [
      tableKeymap,
      keymap.of([...yUndoManagerKeymap, ...defaultKeymap]),
      commentHighlights(doc, pinned),
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet && !update.docChanged) return;
        const line = update.state.doc.lineAt(update.state.selection.main.head);
        options.onTableContext?.(line.text.trimStart().startsWith("|"));
      }),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(livePreviewStyle),
      EditorView.lineWrapping,
      placeholder("Start writing… type / for blocks"),
      autocompletion({ override: [slashCommands] }),
      yCollab(text, provider.awareness, { undoManager }),
      EditorView.domEventHandlers({
        drop(event) {
          const file = event.dataTransfer?.files[0];
          if (!file?.type.startsWith("image/") || !options.uploadImage) return false;
          event.preventDefault();
          void options.uploadImage(file).then((md) => insert(`${md}\n`));
          return true;
        },
      }),
    ],
  });

  return {
    view,
    provider,
    insert,
    run(command) {
      if (command === "heading") {
        const line = view.state.doc.lineAt(view.state.selection.main.from);
        view.dispatch({ changes: { from: line.from, insert: line.text.startsWith("#") ? "#" : "## " } });
      } else if (command === "bold") wrap("**");
      else if (command === "italic") wrap("*");
      else if (command === "code") wrap("`");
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
