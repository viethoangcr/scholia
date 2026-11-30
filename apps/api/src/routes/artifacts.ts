import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, allowedOrigins, hasRole, requireRole } from "../auth";
import { readContent } from "../content";
import { artifactDto, groupMessages, revisionDto, threadDto } from "../dto";
import type { ArtifactRow, RevisionRow } from "../env";
import { HttpError, parseJson } from "../http";
import { annotateMarkdown } from "../lib/annotate";
import { randomString, slugify, uuidv7 } from "../lib/ids";
import { artifactUrls, findArtifact, readArtifactWithComments } from "../repo";
import { artifactAssetRoutes } from "./assets";
import { commentRoutes } from "./comments";

const MAX_MARKDOWN_CHARS = 8_000_000;

const createArtifactSchema = z.object({
  title: z.string().trim().min(1).max(200),
  contentMarkdown: z.string().max(MAX_MARKDOWN_CHARS).default(""),
  isPublic: z.boolean().optional(),
  slug: z.string().optional(),
});

const shareSchema = z.object({ isPublic: z.boolean() });

const editModeSchema = z.object({
  mode: z.enum(["live_yjs", "readonly_comment"]),
  label: z.string().trim().max(200).optional(),
});

const patchSchema = z.object({
  baseSeq: z.number().int().positive(),
  summaryLabel: z.string().trim().max(200).optional(),
  operations: z
    .array(
      z.object({
        op: z.enum(["replace_section", "insert_after_heading", "replace_text", "append"]),
        headingPath: z.array(z.string().min(1)).max(6).optional(),
        targetCommentId: z.string().optional(),
        search: z.string().optional(),
        content: z.string().max(MAX_MARKDOWN_CHARS),
      }),
    )
    .max(100),
  commentActions: z
    .array(
      z.object({
        threadId: z.string(),
        replyMarkdown: z.string().trim().min(1).max(20_000).optional(),
        resolve: z.boolean().optional(),
      }),
    )
    .max(100)
    .optional(),
});

async function uniqueSlug(db: D1Database, workspaceId: string, base: string): Promise<string> {
  const { results } = await db
    // substr instead of LIKE: D1 rejects LIKE patterns longer than 50 bytes.
    .prepare(
      "SELECT slug FROM artifacts WHERE workspace_id = ?1 AND (slug = ?2 OR substr(slug, 1, length(?2) + 1) = ?2 || '-')",
    )
    .bind(workspaceId, base)
    .all<{ slug: string }>();
  const taken = new Set(results.map((r) => r.slug));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export const artifactRoutes = new Hono<AppEnv>()
  .get("/", requireRole("viewer"), async (c) => {
    const onlyOpen = c.req.query("onlyWithOpenComments") === "true";
    const onlyPublic = c.req.query("public") === "true";
    const q = c.req.query("q")?.trim();
    const where = ["a.workspace_id = ?1", "a.deleted_at IS NULL"];
    if (onlyOpen) where.push("a.open_comment_count > 0");
    if (onlyPublic) where.push("a.is_public = 1");
    if (q) where.push("(a.title LIKE ?2 OR a.content_markdown LIKE ?2)");
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.title, a.slug, a.head_seq, a.edit_mode, a.open_comment_count, a.is_public, a.public_slug,
              a.byte_size, a.updated_by, a.updated_at, a.created_at,
              COALESCE(u.display_name, t.name, a.updated_by) AS updated_by_name,
              CASE WHEN t.id IS NOT NULL THEN 'agent' ELSE 'user' END AS updated_by_type
       FROM artifacts a
       LEFT JOIN users u ON u.id = a.updated_by
       LEFT JOIN agent_tokens t ON t.id = a.updated_by
       WHERE ${where.join(" AND ")}
       ORDER BY a.updated_at DESC LIMIT 200`,
    )
      .bind(...(q ? [c.get("workspace").id, `%${q}%`] : [c.get("workspace").id]))
      .all<ArtifactRow & { updated_by_name: string; updated_by_type: "agent" | "user" }>();
    return c.json({
      artifacts: results.map((row) => ({
        ...artifactDto(row),
        updatedByName: row.updated_by_name,
        updatedByType: row.updated_by_type,
      })),
    });
  })
  .post("/", requireRole("editor"), async (c) => {
    const body = await parseJson(c, createArtifactSchema);
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    const workspace = c.get("workspace");
    const id = uuidv7();
    const slug = await uniqueSlug(c.env.DB, workspace.id, slugify(body.slug ?? body.title));
    const row = await c.env.ARTIFACT_COORDINATOR.getByName(id).createArtifact({
      id,
      workspaceId: workspace.id,
      title: body.title,
      slug,
      contentMarkdown: body.contentMarkdown,
      isPublic: body.isPublic ?? false,
      publicSlug: body.isPublic ? randomString(7) : null,
      actor: { type: actor.type, id: actor.id, name: actor.name },
    });
    return c.json({ artifact: artifactDto(row), urls: artifactUrls(c, row) }, 201);
  })
  // Stateless read path: one D1 batch (+ R2 for >1 MB bodies), never wakes the Durable Object.
  .get("/:id", requireRole("viewer"), async (c) => {
    const status = c.req.query("comments") === "open" ? "open" : "all";
    const { artifact, threads, messages } = await readArtifactWithComments(c, c.req.param("id"), status);
    const contentMarkdown = await readContent(c.env, artifact);
    const byThread = groupMessages(messages);
    const comments = threads.map((t) => threadDto(t, byThread.get(t.id)));
    const annotatedMarkdown =
      c.req.query("include_inline_comments") === "true"
        ? annotateMarkdown(
            contentMarkdown,
            comments
              .filter((t) => t.status === "open")
              .map((t) => ({
                id: t.id,
                start: t.startOffsetUtf16,
                end: t.endOffsetUtf16,
                authorName: t.createdByName,
                createdAt: t.createdAt,
                messages: t.messages,
              })),
          )
        : undefined;
    const { updated_by_name, updated_by_type } = artifact as typeof artifact & {
      updated_by_name?: string;
      updated_by_type?: string;
    };
    return c.json({
      artifact: { ...artifactDto(artifact), updatedByName: updated_by_name, updatedByType: updated_by_type },
      urls: artifactUrls(c, artifact),
      contentMarkdown,
      annotatedMarkdown,
      comments,
    });
  })
  .post("/:id/share", requireRole("editor"), async (c) => {
    const { isPublic } = await parseJson(c, shareSchema);
    const artifact = await findArtifact(c);
    const publicSlug = artifact.public_slug ?? randomString(7);
    await c.env.DB.prepare("UPDATE artifacts SET is_public = ?, public_slug = ? WHERE id = ?")
      .bind(isPublic ? 1 : 0, publicSlug, artifact.id)
      .run();
    let closedCount = 0;
    if (!isPublic && artifact.live_viewers > 0) {
      ({ closedCount } = await c.env.ARTIFACT_COORDINATOR.getByName(artifact.id).revokeConnections("access:public"));
    }
    const updated = { ...artifact, is_public: isPublic ? 1 : 0, public_slug: publicSlug };
    return c.json({ artifact: artifactDto(updated), urls: artifactUrls(c, updated), closedCount });
  })
  // Hibernatable WebSocket for live push (and opt-in Yjs sync). Access is decided here, not by the client.
  .get("/:id/ws", async (c) => {
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "expected_websocket_upgrade");
    // Browsers attach cookies to cross-site WebSocket upgrades without CORS, so check Origin explicitly.
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin && !allowedOrigins(c.env).includes(origin)) {
      throw new HttpError(403, "forbidden_origin");
    }
    const artifact = await findArtifact(c);
    const actor = c.get("actor");
    const role = c.get("role");
    const target = new URL("https://coordinator/ws");
    target.searchParams.set("artifactId", artifact.id);
    if (c.req.query("mode") === "yjs") {
      // Yjs sync sockets are for human editors of a live session only.
      if (actor?.type !== "user" || !hasRole(role, "editor")) throw new HttpError(403, "forbidden");
      if (artifact.edit_mode !== "live_yjs") throw new HttpError(409, "not_in_edit_mode");
      target.searchParams.set("mode", "yjs");
    }
    if (actor && role) {
      target.searchParams.set("access", "member");
      if (actor.type === "user") {
        target.searchParams.set("userId", actor.id);
        target.searchParams.set("userName", actor.name);
      }
    } else if (artifact.is_public) {
      target.searchParams.set("access", "public");
    } else {
      throw new HttpError(actor ? 404 : 401, actor ? "not_found" : "unauthorized");
    }
    return c.env.ARTIFACT_COORDINATOR.getByName(artifact.id).fetch(new Request(target, c.req.raw));
  })
  // Agent PATCH: the only content write path besides opt-in edit sessions; serialized by the DO.
  .patch("/:id", requireRole("editor"), async (c) => {
    const body = await parseJson(c, patchSchema);
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    const artifact = await findArtifact(c);
    const result = await c.env.ARTIFACT_COORDINATOR.getByName(artifact.id).applyAgentPatch({
      ...body,
      artifactId: artifact.id,
      actorId: actor.id,
      actorName: actor.name,
      actorType: actor.type,
    });
    if (result.conflict) return c.json({ error: "conflict", ...result }, 409);
    if (result.error) {
      const status = result.error.code === "not_found" ? 404 : result.error.code === "invalid_base_seq" ? 409 : 422;
      return c.json({ error: result.error.code, ...result.error.details, headSeq: result.headSeq }, status);
    }
    return c.json(result);
  })
  // Opt-in manual editing: the only human path that wakes the DO (spec §4.4).
  .post("/:id/edit-mode", requireRole("editor", { humanOnly: true }), async (c) => {
    const { mode, label } = await parseJson(c, editModeSchema);
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    const artifact = await findArtifact(c);
    const stub = c.env.ARTIFACT_COORDINATOR.getByName(artifact.id);
    const input = { artifactId: artifact.id, actorId: actor.id, actorName: actor.name };
    const result =
      mode === "live_yjs"
        ? await stub.enterInteractiveEditMode(input)
        : await stub.flushInteractiveEditMode(input, label);
    return c.json(result);
  })
  // Restore = new head from an old snapshot via the DO (history is never rewritten).
  .post("/:id/revisions/:seq/restore", requireRole("editor"), async (c) => {
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    const artifact = await findArtifact(c);
    const result = await c.env.ARTIFACT_COORDINATOR.getByName(artifact.id).restoreRevision({
      artifactId: artifact.id,
      seq: Number(c.req.param("seq")),
      actor: { type: actor.type, id: actor.id, name: actor.name },
    });
    if (result.error) {
      const status = result.error.code === "revision_not_found" || result.error.code === "invalid_seq" ? 404 : 409;
      return c.json({ error: result.error.code, headSeq: result.headSeq }, status);
    }
    return c.json(result);
  })
  .get("/:id/revisions", requireRole("viewer"), async (c) => {
    const artifact = await findArtifact(c);
    const seqParam = c.req.query("seq");
    if (seqParam === undefined) {
      const { results } = await c.env.DB.prepare(
        "SELECT * FROM artifact_revisions WHERE artifact_id = ? ORDER BY seq DESC LIMIT 200",
      )
        .bind(artifact.id)
        .all<RevisionRow>();
      return c.json({ headSeq: artifact.head_seq, revisions: results.map(revisionDto) });
    }
    const seq = Number(seqParam);
    if (!Number.isInteger(seq) || seq < 1 || seq > artifact.head_seq) throw new HttpError(404, "revision_not_found");
    // Revision payloads are immutable per (artifact, seq): serve from edge cache, else the DO SQLite snapshot.
    const cacheKey = new Request(`https://scholia.cache/revisions/${artifact.id}/${seq}`);
    const hit = await caches.default.match(cacheKey);
    if (hit)
      return new Response(hit.body, { headers: { "Content-Type": "application/json", "X-Scholia-Cache": "HIT" } });
    const [meta, payload] = await Promise.all([
      c.env.DB.prepare("SELECT * FROM artifact_revisions WHERE artifact_id = ? AND seq = ?")
        .bind(artifact.id, seq)
        .first<RevisionRow>(),
      c.env.ARTIFACT_COORDINATOR.getByName(artifact.id).getRevisionPayload(seq),
    ]);
    if (!meta || !payload) throw new HttpError(404, "revision_not_found");
    const body = JSON.stringify({ revision: { ...revisionDto(meta), ...payload } });
    c.executionCtx.waitUntil(
      caches.default.put(
        cacheKey,
        new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=31536000" } }),
      ),
    );
    return new Response(body, {
      headers: {
        "Content-Type": "application/json",
        ETag: `"art-${artifact.id}-seq-${seq}"`,
        "X-Scholia-Cache": "MISS",
      },
    });
  })
  .route("/:id/comments", commentRoutes)
  .route("/:id/assets", artifactAssetRoutes);
