import type { AppContext } from "./auth";
import type { ArtifactRow, CommentMessageRow, CommentThreadRow } from "./env";
import { HttpError } from "./http";

/** Subquery resolving `:id` (artifact id or slug) inside the current workspace. */
export const ARTIFACT_ID_SQL =
  "(SELECT id FROM artifacts WHERE workspace_id = ?1 AND (id = ?2 OR slug = ?2) AND deleted_at IS NULL)";

export async function findArtifact(c: AppContext, key = c.req.param("id") ?? ""): Promise<ArtifactRow> {
  const row = await c.env.DB.prepare(`SELECT * FROM artifacts WHERE id = ${ARTIFACT_ID_SQL}`)
    .bind(c.get("workspace").id, key)
    .first<ArtifactRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

/** One D1 batch: artifact row + threads + messages (spec §4.1 step 3). */
export async function readArtifactWithComments(
  c: AppContext,
  key: string,
  status: "open" | "all",
): Promise<{ artifact: ArtifactRow; threads: CommentThreadRow[]; messages: CommentMessageRow[] }> {
  const db = c.env.DB;
  const ws = c.get("workspace").id;
  const statusSql = status === "open" ? "AND status = 'open'" : "";
  const [artifact, threads, messages] = await db.batch([
    db
      .prepare(
        `SELECT a.*, COALESCE(u.display_name, t.name) AS updated_by_name,
                CASE WHEN t.id IS NOT NULL THEN 'agent' ELSE 'user' END AS updated_by_type
         FROM artifacts a LEFT JOIN users u ON u.id = a.updated_by LEFT JOIN agent_tokens t ON t.id = a.updated_by
         WHERE a.id = ${ARTIFACT_ID_SQL}`,
      )
      .bind(ws, key),
    db
      .prepare(
        `SELECT * FROM comment_threads WHERE artifact_id = ${ARTIFACT_ID_SQL} ${statusSql}
         ORDER BY start_offset_utf16 ASC, created_at ASC`,
      )
      .bind(ws, key),
    db
      .prepare(`SELECT * FROM comment_messages WHERE artifact_id = ${ARTIFACT_ID_SQL} ORDER BY created_at ASC, id ASC`)
      .bind(ws, key),
  ]);
  const row = artifact?.results[0] as ArtifactRow | undefined;
  if (!row) throw new HttpError(404, "not_found");
  return {
    artifact: row,
    threads: (threads?.results ?? []) as CommentThreadRow[],
    messages: (messages?.results ?? []) as CommentMessageRow[],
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
