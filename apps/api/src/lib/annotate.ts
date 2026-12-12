import type { AnchorKind } from "../env";

export interface AnnotationMessage {
  authorName: string;
  bodyMarkdown: string;
  choices?: string[] | null;
  answeredChoice?: string | null;
}

export interface AnnotationThread {
  id: string;
  anchorKind?: AnchorKind;
  /** Null for whole-document threads. */
  start: number | null;
  end: number | null;
  sectionHeading?: string | null;
  authorName: string;
  createdAt: number;
  messages: AnnotationMessage[];
}

function attr(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function safeComment(value: string): string {
  // Keep bodies from closing the surrounding HTML comment early.
  return value.replaceAll("-->", "--\\>").replaceAll("\n", "\n    ");
}

function timestamp(createdAt: number): string {
  return new Date(createdAt).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function messageLines(message: AnnotationMessage): string[] {
  const lines = [`  ${message.authorName}: "${safeComment(message.bodyMarkdown)}"`];
  if (message.choices && message.choices.length > 0) {
    lines.push(`  choices: ${message.choices.map(safeComment).join(" | ")}`);
  }
  if (message.answeredChoice) lines.push(`  answered: ${safeComment(message.answeredChoice)}`);
  return lines;
}

/**
 * Splices `<!-- @comment_start[...] -->` / `<!-- @comment_end[...] -->` markers around each
 * open range thread and puts whole-document threads ("Message everyone on this doc") in one
 * header block, so an agent reading the artifact sees both (spec §4.2). Markers are inserted in
 * descending offset order so every original offset stays exact while splicing.
 */
export function annotateMarkdown(markdown: string, threads: AnnotationThread[]): string {
  const documentThreads = threads.filter((thread) => thread.anchorKind === "document" || thread.start === null);
  const rangeThreads = threads.filter((thread) => thread.anchorKind !== "document" && thread.start !== null);

  const header =
    documentThreads.length === 0
      ? ""
      : [
          "<!-- @document_comments",
          ...documentThreads.flatMap((thread) => {
            const [first, ...rest] = thread.messages;
            const choices = [...thread.messages].reverse().find((message) => message.choices?.length)?.choices;
            const answered = [...thread.messages].reverse().find((message) => message.answeredChoice)?.answeredChoice;
            return [
              `  [${attr(thread.id)}] ${thread.authorName} · ${timestamp(thread.createdAt)}: "${safeComment(first?.bodyMarkdown ?? "")}"`,
              ...rest.map((message) => `  ${message.authorName}: "${safeComment(message.bodyMarkdown)}"`),
              ...(choices && choices.length > 0 ? [`  choices: ${choices.map(safeComment).join(" | ")}`] : []),
              ...(answered ? [`  answered: ${safeComment(answered)}`] : []),
            ];
          }),
          "-->",
          "",
        ].join("\n");

  type Marker = { pos: number; order: number; text: string };
  const markers: Marker[] = [];
  rangeThreads.forEach((thread, index) => {
    const start = Math.max(0, Math.min(thread.start ?? 0, markdown.length));
    const end = Math.max(start, Math.min(thread.end ?? start, markdown.length));
    const lines = thread.messages.flatMap(messageLines).join("\n");
    markers.push({
      pos: start,
      // Starts sort after ends at the same position, and earlier-starting threads open first.
      order: 1_000_000 + index,
      text: `<!-- @comment_start[id="${attr(thread.id)}" author="${attr(thread.authorName)}" created="${timestamp(thread.createdAt)}"]\n${lines}\n-->`,
    });
    markers.push({ pos: end, order: -index, text: `<!-- @comment_end[id="${attr(thread.id)}"] -->` });
  });
  // Descending position; within a position, splice the marker that must end up last first.
  markers.sort((a, b) => b.pos - a.pos || b.order - a.order);
  let out = markdown;
  for (const marker of markers) out = out.slice(0, marker.pos) + marker.text + out.slice(marker.pos);
  return header + out;
}
