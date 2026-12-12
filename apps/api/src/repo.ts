import type { AppContext } from "./auth";
import type { ArtifactEnrichment } from "./dto";
import type { ArtifactRow, CommentMessageRow, CommentThreadRow } from "./env";
import { HttpError } from "./http";
import { activeEditorsByArtifact } from "./lib/activity";

/** Subquery resolving `:id` (artifact id or slug) inside the current workspace. */
export const ARTIFACT_ID_SQL =
  "(SELECT id FROM artifacts WHERE workspace_id = ?1 AND (id = ?2 OR slug = ?2) AND deleted_at IS NULL)";

export type EnrichedArtifactRow = ArtifactRow & ArtifactEnrichment;

export async function findArtifact(c: AppContext, key = c.req.param("id") ?? ""): Promise<ArtifactRow> {
  const row = await c.env.DB.prepare(`SELECT * FROM artifacts WHERE id = ${ARTIFACT_ID_SQL}`)
    .bind(c.get("workspace").id, key)
    .first<ArtifactRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

/** One D1 batch: enriched artifact row + threads + messages (spec §4.1 step 3). */
export async function readArtifactWithComments(
  c: AppContext,
  key: string,
  status: "open" | "all",
): Promise<{
  artifact: EnrichedArtifactRow;
  threads: CommentThreadRow[];
  messages: CommentMessageRow[];
  activeEditors: string[];
}> {
  const db = c.env.DB;
  const ws = c.get("workspace").id;
  const actor = c.get("actor");
  const viewerId = actor?.type === "user" ? actor.id : "";
  const statusSql = status === "open" ? "AND status = 'open'" : "";
  const [artifact, threads, messages] = await db.batch([
    db
      .prepare(
        `SELECT a.*, COALESCE(u.display_name, t.name) AS updated_by_name,
                CASE WHEN t.id IS NOT NULL THEN 'agent' ELSE 'user' END AS updated_by_type,
                f.name AS folder_name, f.color AS folder_color,
                CASE WHEN fav.artifact_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite,
                COALESCE(r.last_seen_seq, 0) AS last_seen_seq,
                (SELECT COUNT(*) FROM comment_threads t2 WHERE t2.artifact_id = a.id AND t2.status = 'resolved')
                  AS resolved_comment_count,
                (SELECT rv.lines_added FROM artifact_revisions rv WHERE rv.artifact_id = a.id
                  ORDER BY rv.seq DESC LIMIT 1) AS lines_added,
                (SELECT rv.lines_deleted FROM artifact_revisions rv WHERE rv.artifact_id = a.id
                  ORDER BY rv.seq DESC LIMIT 1) AS lines_deleted,
                (SELECT e.kind FROM activity_events e WHERE e.artifact_id = a.id
                  ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_activity_kind,
                (SELECT e.summary FROM activity_events e WHERE e.artifact_id = a.id
                  ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_activity_summary,
                (SELECT e.actor_name FROM activity_events e WHERE e.artifact_id = a.id
                  ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_activity_actor_name,
                (SELECT e.actor_type FROM activity_events e WHERE e.artifact_id = a.id
                  ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_activity_actor_type,
                (SELECT e.created_at FROM activity_events e WHERE e.artifact_id = a.id
                  ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_activity_at
         FROM artifacts a
         LEFT JOIN users u ON u.id = a.updated_by
         LEFT JOIN agent_tokens t ON t.id = a.updated_by
         LEFT JOIN folders f ON f.id = a.folder_id
         LEFT JOIN artifact_favorites fav ON fav.artifact_id = a.id AND fav.user_id = ?3
         LEFT JOIN artifact_reads r ON r.artifact_id = a.id AND r.user_id = ?3
         WHERE a.id = ${ARTIFACT_ID_SQL}`,
      )
      .bind(ws, key, viewerId),
    db
      .prepare(
        `SELECT * FROM comment_threads WHERE artifact_id = ${ARTIFACT_ID_SQL} ${statusSql}
         ORDER BY CASE anchor_kind WHEN 'document' THEN 0 ELSE 1 END, start_offset_utf16 ASC, created_at ASC`,
      )
      .bind(ws, key),
    db
      .prepare(`SELECT * FROM comment_messages WHERE artifact_id = ${ARTIFACT_ID_SQL} ORDER BY created_at ASC, id ASC`)
      .bind(ws, key),
  ]);
  const row = artifact?.results[0] as EnrichedArtifactRow | undefined;
  if (!row) throw new HttpError(404, "not_found");
  const editors = row.edit_mode === "live_yjs" ? (await activeEditorsByArtifact(db, [row.id])).get(row.id) : undefined;
  return {
    artifact: row,
    threads: (threads?.results ?? []) as CommentThreadRow[],
    messages: (messages?.results ?? []) as CommentMessageRow[],
    activeEditors: editors ?? [],
  };
}

export function webOrigin(c: AppContext): string {
  return (c.env.ALLOWED_ORIGIN ?? "http://localhost:5173").split(",")[0]?.trim() || "http://localhost:5173";
}

export function artifactUrls(c: AppContext, row: Pick<ArtifactRow, "slug" | "public_slug" | "is_public">) {
  const origin = webOrigin(c);
  return {
    workspace: `${origin}/w/${c.get("workspace").slug}/a/${row.slug}`,
    public: row.is_public && row.public_slug ? `${origin}/p/${row.public_slug}` : null,
  };
}
