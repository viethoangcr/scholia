export interface AnnotationMessage {
  authorName: string;
  bodyMarkdown: string;
}

export interface AnnotationThread {
  id: string;
  start: number;
  end: number;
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

/**
 * Splices `<!-- @comment_start[...] -->` / `<!-- @comment_end[...] -->` markers around each
 * open thread's anchored text (spec §4.2). Markers are inserted in descending offset order so
 * every original offset stays exact while splicing.
 */
export function annotateMarkdown(markdown: string, threads: AnnotationThread[]): string {
  type Marker = { pos: number; order: number; text: string };
  const markers: Marker[] = [];
  threads.forEach((thread, index) => {
    const start = Math.max(0, Math.min(thread.start, markdown.length));
    const end = Math.max(start, Math.min(thread.end, markdown.length));
    const lines = thread.messages.map((m) => `  ${m.authorName}: "${safeComment(m.bodyMarkdown)}"`).join("\n");
    const created = new Date(thread.createdAt).toISOString().replace(/\.\d{3}Z$/, "Z");
    markers.push({
      pos: start,
      // Starts sort after ends at the same position, and earlier-starting threads open first.
      order: 1_000_000 + index,
      text: `<!-- @comment_start[id="${attr(thread.id)}" author="${attr(thread.authorName)}" created="${created}"]\n${lines}\n-->`,
    });
    markers.push({ pos: end, order: -index, text: `<!-- @comment_end[id="${attr(thread.id)}"] -->` });
  });
  // Descending position; within a position, splice the marker that must end up last first.
  markers.sort((a, b) => b.pos - a.pos || b.order - a.order);
  let out = markdown;
  for (const marker of markers) out = out.slice(0, marker.pos) + marker.text + out.slice(marker.pos);
  return out;
}
