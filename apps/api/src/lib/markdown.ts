/**
 * Pure Markdown offset helpers. All offsets are UTF-16 code units (JS string indices).
 */

export const QUOTE_CONTEXT_CHARS = 48;

export interface Heading {
  level: number;
  /** Full heading line without trailing newline, e.g. "## 3. Data Schema". */
  line: string;
  /** Heading text without leading hashes. */
  title: string;
  lineStart: number;
  /** Index just after the heading line's newline (or end of document). */
  lineEnd: number;
}

export interface Range {
  start: number;
  end: number;
}

const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

export function parseHeadings(markdown: string): Heading[] {
  const headings: Heading[] = [];
  let fence: string | null = null;
  let pos = 0;
  while (pos <= markdown.length) {
    const newline = markdown.indexOf("\n", pos);
    const lineEndNoNl = newline === -1 ? markdown.length : newline;
    const line = markdown.slice(pos, lineEndNoNl).replace(/\r$/, "");
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    } else if (!fence) {
      const m = HEADING_RE.exec(line);
      if (m?.[1]) {
        headings.push({
          level: m[1].length,
          line: line.trim(),
          title: (m[2] ?? "").trim(),
          lineStart: pos,
          lineEnd: newline === -1 ? markdown.length : newline + 1,
        });
      }
    }
    if (newline === -1) break;
    pos = newline + 1;
  }
  return headings;
}

/** Nearest enclosing heading line for an offset, e.g. "## 3. Data Schema". */
export function sectionHeadingAt(markdown: string, offset: number): string | null {
  let found: Heading | null = null;
  for (const h of parseHeadings(markdown)) {
    if (h.lineStart > offset) break;
    found = h;
  }
  return found?.line ?? null;
}

function normalizeHeading(value: string): string {
  return value
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export interface Section {
  heading: Heading;
  /** Whole section including the heading line. */
  range: Range;
  /** Section body after the heading line. */
  body: Range;
}

/** Resolves a nested heading path (e.g. ["## 3. Data", "### 3.1 D1"]) to a section. */
export function findSection(markdown: string, headingPath: string[]): Section | null {
  const headings = parseHeadings(markdown);
  let scope: Range = { start: 0, end: markdown.length };
  let section: Section | null = null;
  for (const segment of headingPath) {
    const wanted = normalizeHeading(segment);
    const index = headings.findIndex(
      (h) => h.lineStart >= scope.start && h.lineStart < scope.end && normalizeHeading(h.line) === wanted,
    );
    const heading = headings[index];
    if (!heading) return null;
    const next = headings.slice(index + 1).find((h) => h.level <= heading.level);
    const end = Math.min(next?.lineStart ?? markdown.length, scope.end);
    section = { heading, range: { start: heading.lineStart, end }, body: { start: heading.lineEnd, end } };
    scope = section.range;
  }
  return section;
}

export function quoteContext(markdown: string, start: number, end: number): { prefix: string; suffix: string } {
  return {
    prefix: markdown.slice(Math.max(0, start - QUOTE_CONTEXT_CHARS), start),
    suffix: markdown.slice(end, end + QUOTE_CONTEXT_CHARS),
  };
}

function commonSuffixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

export interface QuoteMatch extends Range {
  score: number;
  /** True when another occurrence scored equally and no proximity hint broke the tie. */
  ambiguous: boolean;
}

/**
 * W3C TextQuoteSelector matching: every occurrence of `exact` within `within` is scored by
 * how much of `prefix`/`suffix` surrounds it; ties are broken by proximity to `near`.
 */
export function findQuote(
  markdown: string,
  exact: string,
  options: { prefix?: string; suffix?: string; near?: number; within?: Range } = {},
): QuoteMatch | null {
  if (!exact) return null;
  const within = options.within ?? { start: 0, end: markdown.length };
  const candidates: { start: number; score: number; distance: number }[] = [];
  let from = within.start;
  for (;;) {
    const idx = markdown.indexOf(exact, from);
    if (idx === -1 || idx + exact.length > within.end) break;
    const score =
      commonSuffixLength(options.prefix ?? "", markdown.slice(Math.max(0, idx - QUOTE_CONTEXT_CHARS), idx)) +
      commonPrefixLength(
        options.suffix ?? "",
        markdown.slice(idx + exact.length, idx + exact.length + QUOTE_CONTEXT_CHARS),
      );
    candidates.push({ start: idx, score, distance: options.near === undefined ? 0 : Math.abs(idx - options.near) });
    from = idx + 1;
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.distance - b.distance);
  const [best, second] = candidates;
  if (!best) return null;
  const ambiguous = !!second && second.score === best.score && second.distance === best.distance;
  return { start: best.start, end: best.start + exact.length, score: best.score, ambiguous };
}

export interface Splice extends Range {
  text: string;
}

export function applySplice(markdown: string, splice: Splice): string {
  return markdown.slice(0, splice.start) + splice.text + markdown.slice(splice.end);
}

export type ShiftResult = { kind: "kept"; range: Range } | { kind: "overlap" };

/**
 * Deterministic anchor shifting for one splice (spec §4.3 step 2):
 * before → unchanged, after → shifted by Δ, overlap → caller re-anchors or orphans.
 * A pure insertion strictly inside an anchor grows the anchor instead of orphaning it.
 */
export function shiftRange(range: Range, splice: Splice): ShiftResult {
  const delta = splice.text.length - (splice.end - splice.start);
  if (range.end <= splice.start) return { kind: "kept", range };
  if (range.start >= splice.end) return { kind: "kept", range: { start: range.start + delta, end: range.end + delta } };
  if (splice.start === splice.end) return { kind: "kept", range: { start: range.start, end: range.end + delta } };
  return { kind: "overlap" };
}
