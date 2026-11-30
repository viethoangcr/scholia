import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { ScholiaYjsProvider } from "./yjs-provider";

export type EditorCommand = "heading" | "bold" | "italic" | "code" | "table" | "image";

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
}): CollaborativeEditor {
  const doc = new Y.Doc();
  const text = doc.getText("markdown");
  const provider = new ScholiaYjsProvider(options.url, doc, { onEvent: options.onEvent, onStatus: options.onStatus });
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
      keymap.of([...yUndoManagerKeymap, ...defaultKeymap]),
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
      view.focus();
    },
    destroy() {
      provider.destroy();
      view.destroy();
      doc.destroy();
    },
  };
}
