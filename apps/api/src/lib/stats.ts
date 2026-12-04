import { diffLines } from "diff";

/** Line diffstats for `artifact_revisions.lines_added` / `lines_deleted` (Board 02 patch card). */
export function lineDiffStats(before: string, after: string): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const part of diffLines(before, after)) {
    if (part.added) added += part.count ?? 0;
    else if (part.removed) deleted += part.count ?? 0;
  }
  return { added, deleted };
}
