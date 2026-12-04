export type UpdatesFilter = "all" | "unread" | "open" | "agent";
export type UpdatesView = "updates" | "favorites" | "recent";

export interface ListingOptions {
  workspaceId: string;
  viewerId: string;
  filter?: UpdatesFilter;
  folderId?: string;
  view?: UpdatesView;
  query?: string;
  onlyWithOpenComments?: boolean;
  onlyPublic?: boolean;
  /** "Agent is waiting for an answer" documents only (MCP `needsAgent`). */
  needsAgent?: boolean;
  limit?: number;
}

const COLUMNS = `
  a.id, a.workspace_id, a.title, a.slug, a.head_seq, a.edit_mode, a.content_storage, a.byte_size,
  a.content_sha256, a.open_comment_count, a.is_public, a.public_slug, a.folder_id, a.live_viewers, a.created_by,
  a.created_by_type, a.created_by_name, a.updated_by, a.created_at, a.updated_at,
  COALESCE(u.display_name, t.name, a.updated_by) AS updated_by_name,
  CASE WHEN t.id IS NOT NULL THEN 'agent' ELSE 'user' END AS updated_by_type,
  f.name AS folder_name, f.color AS folder_color,
  CASE WHEN fav.artifact_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite,
  COALESCE(r.last_seen_seq, 0) AS last_seen_seq,
  (SELECT COUNT(*) FROM comment_threads ct WHERE ct.artifact_id = a.id AND ct.status = 'resolved')
    AS resolved_comment_count,
  le.kind AS last_activity_kind, le.summary AS last_activity_summary,
  le.actor_name AS last_activity_actor_name, le.actor_type AS last_activity_actor_type,
  le.created_at AS last_activity_at`;

/** Stateless workspace listing (Board 01 "Updates") shared by the list route and the MCP filter. */
export function artifactListingSql(options: ListingOptions): { sql: string; binds: (string | number)[] } {
  const where = ["a.workspace_id = ?", "a.deleted_at IS NULL"];
  const binds: (string | number)[] = [options.viewerId, options.viewerId, options.workspaceId, options.workspaceId];
  const filter = options.filter ?? "all";

  if (filter === "unread") where.push("COALESCE(r.last_seen_seq, 0) < a.head_seq");
  if (filter === "open") where.push("a.open_comment_count > 0");
  if (filter === "agent") where.push("le.actor_type = 'agent'");
  if (options.folderId) {
    where.push("a.folder_id = ?");
    binds.push(options.folderId);
  }
  if (options.view === "favorites") where.push("fav.artifact_id IS NOT NULL");
  if (options.onlyWithOpenComments) where.push("a.open_comment_count > 0");
  if (options.onlyPublic) where.push("a.is_public = 1");
  if (options.query) {
    where.push("(a.title LIKE ? ESCAPE '\\' OR a.content_markdown LIKE ? ESCAPE '\\')");
    const pattern = likePattern(options.query);
    binds.push(pattern, pattern);
  }
  if (options.needsAgent) {
    where.push(`EXISTS (
      SELECT 1 FROM comment_threads ct WHERE ct.artifact_id = a.id AND ct.status = 'open'
        AND (SELECT m.author_type FROM comment_messages m WHERE m.thread_id = ct.id
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1) = 'agent')`);
  }

  const order = options.view === "recent" ? "a.updated_at DESC" : "COALESCE(le.created_at, a.updated_at) DESC";
  const limit = options.limit ?? 200;
  return {
    sql: `SELECT ${COLUMNS}
      FROM artifacts a
      LEFT JOIN users u ON u.id = a.updated_by
      LEFT JOIN agent_tokens t ON t.id = a.updated_by
      LEFT JOIN folders f ON f.id = a.folder_id
      LEFT JOIN artifact_favorites fav ON fav.artifact_id = a.id AND fav.user_id = ?
      LEFT JOIN artifact_reads r ON r.artifact_id = a.id AND r.user_id = ?
      LEFT JOIN (
        SELECT artifact_id, kind, summary, actor_name, actor_type, created_at,
               ROW_NUMBER() OVER (PARTITION BY artifact_id ORDER BY created_at DESC, id DESC) AS rn
        FROM activity_events WHERE workspace_id = ?
      ) le ON le.artifact_id = a.id AND le.rn = 1
      WHERE ${where.join(" AND ")}
      ORDER BY ${order} LIMIT ${limit}`,
    binds,
  };
}

/** Escapes LIKE wildcards so a search term is matched literally. */
export function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
