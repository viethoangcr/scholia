import { diffLines } from "diff";
import {
  applySplice,
  findQuote,
  findSection,
  quoteContext,
  type Range,
  type Splice,
  sectionHeadingAt,
  shiftRange,
} from "./markdown";

export interface AgentPatchOperation {
  op: "replace_section" | "insert_after_heading" | "replace_text" | "append";
  headingPath?: string[];
  /** Replace exactly the text anchored by this open comment thread. */
  targetCommentId?: string;
  /** Exact substring within scope (heading section, comment anchor, or whole document). */
  search?: string;
  content: string;
}

export interface AgentCommentAction {
  threadId: string;
  replyMarkdown?: string;
  /** true resolves (resolved_in_seq = new seq); false reopens a resolved/orphaned thread. */
  resolve?: boolean;
}

export interface EngineThread {
  id: string;
  status: "open" | "resolved" | "orphaned";
  /** Whole-document threads carry no offsets and never shift with the text. */
  document?: boolean;
  start: number;
  end: number;
  quoteExact: string;
  quotePrefix: string;
  quoteSuffix: string;
  sectionHeading: string | null;
}

export class PatchError extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

function overlaps(target: Range, changed: Range): boolean {
  if (changed.start === changed.end) return target.start < changed.start && changed.start < target.end;
  if (target.start === target.end) return changed.start < target.start && target.start < changed.end;
  return target.start < changed.end && changed.start < target.end;
}

/** Ranges in `current` that changed since `base` (line granularity; deletions are zero-width points). */
export function changedRanges(base: string, current: string): Range[] {
  const ranges: Range[] = [];
  let pos = 0;
  for (const part of diffLines(base, current)) {
    if (part.added) {
      ranges.push({ start: pos, end: pos + part.value.length });
      pos += part.value.length;
    } else if (part.removed) {
      ranges.push({ start: pos, end: pos });
    } else {
      pos += part.value.length;
    }
  }
  return ranges;
}

function withTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/** Resolves one operation to a single splice against the current text. */
export function resolveOperation(markdown: string, op: AgentPatchOperation, threads: EngineThread[]): Splice {
  const section = op.headingPath?.length ? findSection(markdown, op.headingPath) : null;
  if (op.headingPath?.length && !section) throw new PatchError("heading_not_found", { headingPath: op.headingPath });

  let scope: Range = section?.range ?? { start: 0, end: markdown.length };
  if (op.targetCommentId) {
    const thread = threads.find((t) => t.id === op.targetCommentId);
    if (thread?.status !== "open") throw new PatchError("target_comment_not_open", { threadId: op.targetCommentId });
    if (thread.document) throw new PatchError("target_comment_not_anchored", { threadId: op.targetCommentId });
    scope = { start: thread.start, end: thread.end };
  }

  switch (op.op) {
    case "replace_section": {
      if (!section) throw new PatchError("heading_path_required", { op: op.op });
      const followedByHeading = section.body.end < markdown.length;
      let text = withTrailingNewline(op.content);
      if (followedByHeading && !text.endsWith("\n\n")) text += "\n";
      return { ...section.body, text };
    }
    case "insert_after_heading": {
      if (!section) throw new PatchError("heading_path_required", { op: op.op });
      return { start: section.body.start, end: section.body.start, text: `${op.content.replace(/\n+$/, "")}\n\n` };
    }
    case "append": {
      const pos = scope.end;
      const before = markdown.slice(0, pos);
      const sep = before.length === 0 || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
      let text = sep + withTrailingNewline(op.content);
      if (pos < markdown.length) text += "\n";
      return { start: pos, end: pos, text };
    }
    case "replace_text": {
      if (op.search === undefined) {
        if (!op.targetCommentId) throw new PatchError("search_or_target_required", { op: op.op });
        return { ...scope, text: op.content };
      }
      if (!op.search) throw new PatchError("empty_search");
      const first = markdown.indexOf(op.search, scope.start);
      if (first === -1 || first + op.search.length > scope.end) {
        throw new PatchError("search_not_found", { search: op.search });
      }
      const second = markdown.indexOf(op.search, first + 1);
      if (second !== -1 && second + op.search.length <= scope.end) {
        throw new PatchError("ambiguous_search", { search: op.search });
      }
      return { start: first, end: first + op.search.length, text: op.content };
    }
  }
}

export interface EngineResult {
  markdown: string;
  splices: Splice[];
  threads: EngineThread[];
  orphanedThreadIds: string[];
}

/**
 * Applies operations sequentially, shifting every open anchor after each splice (spec §4.3 step 2).
 * Threads overlapped by an edit are kept if resolved in this patch, otherwise re-anchored by quote
 * inside the modified region, otherwise orphaned.
 */
export function applyOperations(
  original: string,
  operations: AgentPatchOperation[],
  threads: EngineThread[],
  options: { resolvingIds?: Set<string>; foreignChanges?: Range[] } = {},
): EngineResult {
  return runSplices(
    original,
    operations.map((op) => ({
      op,
      resolve: (markdown: string, current: EngineThread[]) => resolveOperation(markdown, op, current),
    })),
    threads,
    options,
  );
}

/**
 * Minimal line-level splices turning `current` into `target`, in descending order so each splice is
 * expressed in coordinates that earlier (later-in-text) splices have not moved.
 */
export function diffSplices(current: string, target: string): Splice[] {
  const splices: Splice[] = [];
  let pos = 0;
  let pending: Splice | null = null;
  for (const part of diffLines(current, target)) {
    if (part.added || part.removed) {
      pending ??= { start: pos, end: pos, text: "" };
      if (part.removed) {
        pending.end += part.value.length;
        pos += part.value.length;
      } else {
        pending.text += part.value;
      }
    } else {
      if (pending) splices.push(pending);
      pending = null;
      pos += part.value.length;
    }
  }
  if (pending) splices.push(pending);
  return splices.reverse();
}

/** Applies a whole-document replacement (e.g. a restore) as minimal splices so untouched anchors survive. */
export function applyDiff(original: string, target: string, threads: EngineThread[]): EngineResult {
  return runSplices(
    original,
    diffSplices(original, target).map((splice) => ({ resolve: () => splice })),
    threads,
  );
}

function runSplices(
  original: string,
  steps: { op?: AgentPatchOperation; resolve: (markdown: string, threads: EngineThread[]) => Splice }[],
  threads: EngineThread[],
  options: { resolvingIds?: Set<string>; foreignChanges?: Range[] } = {},
): EngineResult {
  let markdown = original;
  let current = threads.map((t) => ({ ...t }));
  let foreign = options.foreignChanges ?? [];
  const splices: Splice[] = [];
  const orphaned = new Set<string>();

  for (const step of steps) {
    const splice = step.resolve(markdown, current);
    const clash = foreign.find((range) => overlaps(splice, range));
    if (clash) throw new PatchError("conflict", { op: step.op, overlaps: clash });

    markdown = applySplice(markdown, splice);
    splices.push(splice);
    const editedRegion: Range = { start: splice.start, end: splice.start + splice.text.length };
    foreign = foreign.map((range) => {
      const shifted = shiftRange(range, splice);
      return shifted.kind === "kept" ? shifted.range : editedRegion;
    });

    current = current.map((thread) => {
      if (thread.status !== "open" || thread.document) return thread;
      const shifted = shiftRange(thread, splice);
      if (shifted.kind === "kept") return { ...thread, ...shifted.range };
      if (options.resolvingIds?.has(thread.id)) {
        return { ...thread, start: editedRegion.start, end: editedRegion.start };
      }
      const slack = thread.quoteExact.length;
      const match = findQuote(markdown, thread.quoteExact, {
        prefix: thread.quotePrefix,
        suffix: thread.quoteSuffix,
        near: splice.start,
        within: { start: Math.max(0, splice.start - slack), end: Math.min(markdown.length, editedRegion.end + slack) },
      });
      if (match) return { ...thread, start: match.start, end: match.end };
      orphaned.add(thread.id);
      return { ...thread, status: "orphaned" as const };
    });
  }

  // Refresh the TextQuoteSelector of every surviving anchor against the final text.
  current = current.map((thread) => {
    if (thread.status !== "open" || thread.document || options.resolvingIds?.has(thread.id)) return thread;
    const { prefix, suffix } = quoteContext(markdown, thread.start, thread.end);
    return {
      ...thread,
      quoteExact: markdown.slice(thread.start, thread.end),
      quotePrefix: prefix,
      quoteSuffix: suffix,
      sectionHeading: sectionHeadingAt(markdown, thread.start),
    };
  });

  return { markdown, splices, threads: current, orphanedThreadIds: [...orphaned] };
}

/** Maps a range from pre-patch coordinates through a patch's splices (used for late-arriving comments). */
export function mapRangeThroughSplices(range: Range, splices: Splice[]): Range | null {
  let current: Range = range;
  for (const splice of splices) {
    const shifted = shiftRange(current, splice);
    if (shifted.kind === "overlap") return null;
    current = shifted.range;
  }
  return current;
}
