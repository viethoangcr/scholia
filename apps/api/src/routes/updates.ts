import { Hono } from "hono";
import { type AppEnv, requireRole } from "../auth";
import { artifactDto } from "../dto";
import type { CommentThreadRow, ReviewRequestRow } from "../env";
import { activeEditorsByArtifact } from "../lib/activity";
import { artifactListingSql, likePattern, type UpdatesFilter, type UpdatesView } from "../lib/listing";
import type { EnrichedArtifactRow } from "../repo";

const FILTERS: UpdatesFilter[] = ["all", "unread", "open", "agent"];
const VIEWS: UpdatesView[] = ["updates", "favorites", "recent"];

function pick<T extends string>(value: string | undefined, allowed: T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** Turns user text into a safe FTS5 prefix query; null when nothing searchable remains. */
export function toFtsQuery(input: string): string | null {
  const tokens = input
    .split(/\s+/)
    .map((token) => token.replaceAll('"', '""'))
    .filter((token) => /[\p{L}\p{N}]/u.test(token));
  return tokens.length === 0 ? null : tokens.map((token) => `"${token}"*`).join(" AND ");
}

interface ThreadNeedRow extends CommentThreadRow {
  artifact_title: string;
  artifact_slug: string;
  folder_id: string | null;
  last_author_type: string | null;
  last_message: string | null;
  last_choices_json: string | null;
  last_answered_choice: string | null;
}

interface ReviewNeedRow extends ReviewRequestRow {
  artifact_title: string;
  artifact_slug: string;
  requested_by_name: string | null;
}

/** Workspace-wide stateless D1 views: Updates, Needs you, Search (Boards 01–02). */
export const updateRoutes = new Hono<AppEnv>()
  .get("/updates", requireRole("viewer"), async (c) => {
    const actor = c.get("actor");
    const { sql, binds } = artifactListingSql({
      workspaceId: c.get("workspace").id,
      viewerId: actor?.type === "user" ? actor.id : "",
      filter: pick(c.req.query("filter"), FILTERS, "all"),
      folderId: c.req.query("folder") || undefined,
      view: pick(c.req.query("view"), VIEWS, "updates"),
    });
    const { results } = await c.env.DB.prepare(sql)
      .bind(...binds)
      .all<EnrichedArtifactRow>();
    const editors = await activeEditorsByArtifact(
      c.env.DB,
      results.filter((row) => row.edit_mode === "live_yjs").map((row) => row.id),
    );
    return c.json({
      artifacts: results.map((row) => artifactDto(row, { activeEditors: editors.get(row.id) ?? [] })),
    });
  })
  .get("/needs-you", requireRole("viewer"), async (c) => {
    const ws = c.get("workspace").id;
    const [threads, reviews] = await c.env.DB.batch<ThreadNeedRow | ReviewNeedRow>([
      c.env.DB.prepare(
        `SELECT t.*, a.title AS artifact_title, a.slug AS artifact_slug, a.folder_id,
                lm.author_type AS last_author_type, lm.body_markdown AS last_message,
                lm.choices_json AS last_choices_json, lm.answered_choice AS last_answered_choice
         FROM comment_threads t
         JOIN artifacts a ON a.id = t.artifact_id
         LEFT JOIN comment_messages lm ON lm.id =
           (SELECT m.id FROM comment_messages m WHERE m.thread_id = t.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1)
         WHERE t.workspace_id = ? AND a.deleted_at IS NULL AND t.status IN ('open', 'orphaned')
           AND (t.status = 'orphaned' OR (lm.author_type = 'agent' AND lm.answered_choice IS NULL))
         ORDER BY t.updated_at DESC LIMIT 50`,
      ).bind(ws),
      c.env.DB.prepare(
        `SELECT r.*, a.title AS artifact_title, a.slug AS artifact_slug, u.display_name AS requested_by_name
         FROM review_requests r
         JOIN artifacts a ON a.id = r.artifact_id
         LEFT JOIN users u ON u.id = r.requested_by
         WHERE r.workspace_id = ? AND r.status = 'pending' AND a.deleted_at IS NULL
         ORDER BY r.created_at DESC LIMIT 50`,
      ).bind(ws),
    ]);
    const threadRows = (threads?.results ?? []) as ThreadNeedRow[];
    const reviewRows = (reviews?.results ?? []) as ReviewNeedRow[];
    const items = [
      ...threadRows.map((row) => ({
        kind: row.status === "orphaned" ? ("orphaned_comment" as const) : ("agent_question" as const),
        artifactId: row.artifact_id,
        artifactTitle: row.artifact_title,
        artifactSlug: row.artifact_slug,
        folderId: row.folder_id,
        threadId: row.id,
        anchorKind: row.anchor_kind,
        quoteExact: row.quote_exact,
        sectionHeading: row.section_heading,
        lastMessage: row.last_message,
        choices: row.last_choices_json ? (JSON.parse(row.last_choices_json) as string[]) : null,
        updatedAt: row.updated_at,
      })),
      ...reviewRows.map((row) => ({
        kind: "review_request" as const,
        artifactId: row.artifact_id,
        artifactTitle: row.artifact_title,
        artifactSlug: row.artifact_slug,
        folderId: null,
        reviewRequestId: row.id,
        requestedByName: row.requested_by_name,
        createdAt: row.created_at,
      })),
    ];
    return c.json({
      items,
      counts: {
        agentQuestions: items.filter((item) => item.kind === "agent_question").length,
        orphanedComments: items.filter((item) => item.kind === "orphaned_comment").length,
        reviewRequests: items.filter((item) => item.kind === "review_request").length,
      },
    });
  })
  .get("/search", requireRole("viewer"), async (c) => {
    const ws = c.get("workspace").id;
    const query = (c.req.query("q") ?? "").trim();
    if (query.length < 2) return c.json({ query, documents: [], comments: [], agents: [] });

    const pattern = likePattern(query);
    const match = toFtsQuery(query);
    let documents: Record<string, unknown>[] = [];
    if (match) {
      try {
        const res = await c.env.DB.prepare(
          `SELECT a.id, a.title, a.slug, a.folder_id, f.name AS folder_name,
                  snippet(artifact_search, 3, '[', ']', ' … ', 12) AS snippet
           FROM artifact_search
           JOIN artifacts a ON a.id = artifact_search.artifact_id
           LEFT JOIN folders f ON f.id = a.folder_id
           WHERE artifact_search MATCH ? AND artifact_search.workspace_id = ? AND a.deleted_at IS NULL
           ORDER BY rank LIMIT 20`,
        )
          .bind(match, ws)
          .all<Record<string, unknown>>();
        documents = res.results;
      } catch {
        documents = [];
      }
    }
    if (documents.length === 0) {
      const res = await c.env.DB.prepare(
        `SELECT id, title, slug, folder_id, NULL AS folder_name, substr(content_markdown, 1, 240) AS snippet
         FROM artifacts
         WHERE workspace_id = ? AND deleted_at IS NULL
           AND (title LIKE ? ESCAPE '\\' OR content_markdown LIKE ? ESCAPE '\\')
         ORDER BY updated_at DESC LIMIT 20`,
      )
        .bind(ws, pattern, pattern)
        .all<Record<string, unknown>>();
      documents = res.results;
    }

    const [comments, agentRows, people] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT m.id, m.thread_id, m.body_markdown, m.author_name, m.author_type, m.created_at,
                a.id AS artifact_id, a.title AS artifact_title, a.slug AS artifact_slug
         FROM comment_messages m JOIN artifacts a ON a.id = m.artifact_id
         WHERE a.workspace_id = ? AND a.deleted_at IS NULL AND m.body_markdown LIKE ? ESCAPE '\\'
         ORDER BY m.created_at DESC LIMIT 20`,
      ).bind(ws, pattern),
      c.env.DB.prepare(
        `SELECT id, name, role, 'agent' AS kind FROM agent_tokens
         WHERE workspace_id = ? AND revoked_at IS NULL AND name LIKE ? ESCAPE '\\' LIMIT 10`,
      ).bind(ws, pattern),
      c.env.DB.prepare(
        `SELECT u.id, u.display_name AS name, m.role, 'person' AS kind
         FROM workspace_members m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ? AND (u.display_name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\') LIMIT 10`,
      ).bind(ws, pattern, pattern),
    ]);

    return c.json({
      query,
      documents,
      comments: comments?.results ?? [],
      agents: [...(agentRows?.results ?? []), ...(people?.results ?? [])],
    });
  });
