export interface SourceSelection {
  start: number;
  end: number;
  quote: string;
  rect: DOMRect;
  /** Sequence the offsets were measured against, so a stale anchor is rejected instead of guessed. */
  seq?: number;
}

function offsetElement(node: Node, root: HTMLElement): HTMLElement | null {
  let current: Node | null = node.nodeType === Node.TEXT_NODE ? node.parentNode : node;
  while (current && current !== root) {
    if (current instanceof HTMLElement && current.dataset.utf16Start !== undefined) return current;
    current = current.parentNode;
  }
  return null;
}

/** Maps one DOM boundary point to a UTF-16 offset in the Markdown source. */
function boundaryOffset(node: Node, offset: number, root: HTMLElement, edge: "start" | "end"): number | null {
  const el = offsetElement(node, root);
  if (!el) return null;
  const start = Number(el.dataset.utf16Start);
  const end = Number(el.dataset.utf16End);
  const exactText = el.dataset.approx === undefined && el.childNodes.length === 1 && el.firstChild === node;
  if (node.nodeType === Node.TEXT_NODE && exactText) return start + offset;
  return edge === "start" ? start : end;
}

/** Nearest occurrence of `needle` to `near` (used when the DOM text is not a 1:1 copy of the source). */
export function nearestOccurrence(source: string, needle: string, near: number): number {
  let best = -1;
  for (let i = source.indexOf(needle); i !== -1; i = source.indexOf(needle, i + 1)) {
    if (best === -1 || Math.abs(i - near) < Math.abs(best - near)) best = i;
  }
  return best;
}

/** Trims whitespace at both ends of a source range. */
export function trimRange(source: string, start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(source[s] ?? "")) s++;
  while (e > s && /\s/.test(source[e - 1] ?? "")) e--;
  return [s, e];
}

/**
 * Converts the current DOM selection inside `root` into exact Markdown source offsets via the
 * `data-utf16-start` attributes, falling back to a nearest-quote search for escaped/approximate text.
 */
export function selectionToSource(
  selection: Selection | null,
  root: HTMLElement,
  source: string,
): SourceSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const rawStart = boundaryOffset(range.startContainer, range.startOffset, root, "start");
  const rawEnd = boundaryOffset(range.endContainer, range.endOffset, root, "end");
  if (rawStart === null || rawEnd === null) return null;

  let [start, end] = trimRange(source, Math.min(rawStart, rawEnd), Math.max(rawStart, rawEnd));
  const text = range.toString().trim();
  const normalize = (value: string) => value.replace(/[\s*_`~[\]()#>\\|-]/g, "");
  if (text && !normalize(source.slice(start, end)).includes(normalize(text).slice(0, 40))) {
    const found = nearestOccurrence(source, text, start);
    if (found !== -1) [start, end] = [found, found + text.length];
  }
  if (end <= start) return null;
  return { start, end, quote: source.slice(start, end), rect: range.getBoundingClientRect() };
}
