import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireRole, requireUser, workspaceAccess } from "../auth";
import type { CommentThreadRow } from "../env";
import { HttpError, parseJson } from "../http";
import { sha256Hex } from "../lib/crypto";
import { prefixedId, randomString, uuidv7 } from "../lib/ids";
import { artifactRoutes } from "./artifacts";
import { folderRoutes } from "./folders";
import { reviewRoutes } from "./reviews";
import { updateRoutes } from "./updates";

const createWorkspaceSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "lowercase letters, digits and dashes"),
  name: z.string().trim().min(1).max(120),
});

const addMemberSchema = z.object({
  email: z.email(),
  role: z.enum(["owner", "editor", "commenter", "viewer"]),
});

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  role: z.enum(["editor", "commenter", "viewer"]).default("editor"),
  expiresInDays: z.number().int().positive().max(3650).optional(),
});

export const createWorkspaceRoute = new Hono<AppEnv>().post("/", async (c) => {
  const user = requireUser(c);
  if (!user) throw new HttpError(401, "unauthorized");
  const body = await parseJson(c, createWorkspaceSchema);
  const now = Date.now();
  const id = uuidv7(now);
  const [insert] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO workspaces (id, slug, name, owner_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (slug) DO NOTHING`,
    ).bind(id, body.slug, body.name, user.id, now, now),
    c.env.DB.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at)
       SELECT ?, ?, 'owner', ? WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?)`,
    ).bind(id, user.id, now, id),
  ]);
  if (!insert?.meta.changes) throw new HttpError(409, "slug_taken");
  return c.json({ workspace: { id, slug: body.slug, name: body.name, role: "owner" } }, 201);
});

export const workspaceRoutes = new Hono<AppEnv>()
  .use(workspaceAccess)
  .get("/", requireRole("viewer"), async (c) => {
    const ws = c.get("workspace");
    const counts = await c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = ?1) AS members,
              (SELECT COUNT(*) FROM agent_tokens WHERE workspace_id = ?1 AND revoked_at IS NULL) AS agents`,
    )
      .bind(ws.id)
      .first<{ members: number; agents: number }>();
    return c.json({ workspace: { ...ws, role: c.get("role"), ...counts } });
  })
  .get("/members", requireRole("viewer"), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT u.id, u.email, u.display_name AS displayName, m.role, m.created_at AS createdAt
       FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? ORDER BY m.created_at`,
    )
      .bind(c.get("workspace").id)
      .all();
    return c.json({ members: results });
  })
  .post("/members", requireRole("owner", { humanOnly: true }), async (c) => {
    const body = await parseJson(c, addMemberSchema);
    const ws = c.get("workspace");
    const user = await c.env.DB.prepare("SELECT id, display_name FROM users WHERE email = ?")
      .bind(body.email)
      .first<{ id: string; display_name: string }>();
    if (!user) throw new HttpError(404, "user_not_found");
    await c.env.DB.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`,
    )
      .bind(ws.id, user.id, body.role, Date.now())
      .run();
    return c.json({ member: { id: user.id, email: body.email, displayName: user.display_name, role: body.role } }, 201);
  })
  .delete("/members/:userId", requireRole("owner", { humanOnly: true }), async (c) => {
    const ws = c.get("workspace");
    const userId = c.req.param("userId");
    // Never leave a workspace without an owner.
    const result = await c.env.DB.prepare(
      `DELETE FROM workspace_members WHERE workspace_id = ?1 AND user_id = ?2
         AND (role != 'owner' OR (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = ?1 AND role = 'owner') > 1)`,
    )
      .bind(ws.id, userId)
      .run();
    if (!result.meta.changes) {
      const exists = await c.env.DB.prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .bind(ws.id, userId)
        .first();
      throw new HttpError(exists ? 409 : 404, exists ? "last_owner" : "not_found");
    }
    // Close the removed member's open live sockets; membership is re-checked on every later request.
    const { results } = await c.env.DB.prepare(
      "SELECT id FROM artifacts WHERE workspace_id = ? AND live_viewers > 0 AND deleted_at IS NULL",
    )
      .bind(ws.id)
      .all<{ id: string }>();
    c.executionCtx.waitUntil(
      Promise.all(results.map((a) => c.env.ARTIFACT_COORDINATOR.getByName(a.id).revokeConnections(`user:${userId}`))),
    );
    return c.json({ ok: true });
  })
  .get("/tokens", requireRole("editor", { humanOnly: true }), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT id, name, role, last_used_at AS lastUsedAt, expires_at AS expiresAt, revoked_at AS revokedAt,
              created_at AS createdAt
       FROM agent_tokens WHERE workspace_id = ? ORDER BY created_at DESC`,
    )
      .bind(c.get("workspace").id)
      .all();
    return c.json({ tokens: results });
  })
  .post("/tokens", requireRole("owner", { humanOnly: true }), async (c) => {
    const body = await parseJson(c, createTokenSchema);
    const user = requireUser(c);
    if (!user) throw new HttpError(401, "unauthorized");
    const now = Date.now();
    const id = prefixedId("agt");
    // Shown once; only the SHA-256 hash is stored.
    const secret = `agt_live_${randomString(40)}`;
    const expiresAt = body.expiresInDays ? now + body.expiresInDays * 86_400_000 : null;
    await c.env.DB.prepare(
      `INSERT INTO agent_tokens (id, workspace_id, name, token_sha256, role, created_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, c.get("workspace").id, body.name, await sha256Hex(secret), body.role, user.id, expiresAt, now)
      .run();
    return c.json({ token: { id, name: body.name, role: body.role, expiresAt, createdAt: now }, secret }, 201);
  })
  .delete("/tokens/:tokenId", requireRole("owner", { humanOnly: true }), async (c) => {
    const result = await c.env.DB.prepare(
      "UPDATE agent_tokens SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
    )
      .bind(Date.now(), c.req.param("tokenId"), c.get("workspace").id)
      .run();
    if (!result.meta.changes) throw new HttpError(404, "not_found");
    return c.json({ ok: true });
  })
  // "Waiting on you": orphaned threads and open threads whose latest message is from an agent.
  .get("/attention", requireRole("viewer"), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM (
         SELECT t.*, a.title AS artifact_title, a.slug AS artifact_slug,
           (SELECT m.author_type FROM comment_messages m WHERE m.thread_id = t.id
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_author_type,
           (SELECT m.author_name || ': ' || m.body_markdown FROM comment_messages m WHERE m.thread_id = t.id
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message
         FROM comment_threads t JOIN artifacts a ON a.id = t.artifact_id
         WHERE t.workspace_id = ? AND a.deleted_at IS NULL AND t.status IN ('open', 'orphaned')
       ) WHERE status = 'orphaned' OR last_author_type = 'agent'
       ORDER BY updated_at DESC LIMIT 20`,
    )
      .bind(c.get("workspace").id)
      .all<
        CommentThreadRow & {
          artifact_title: string;
          artifact_slug: string;
          last_author_type: string;
          last_message: string;
        }
      >();
    return c.json({
      items: results.map((row) => ({
        threadId: row.id,
        artifactId: row.artifact_id,
        artifactTitle: row.artifact_title,
        artifactSlug: row.artifact_slug,
        kind: row.status === "orphaned" ? "orphaned" : "agent_question",
        quoteExact: row.quote_exact,
        lastMessage: row.last_message,
        updatedAt: row.updated_at,
      })),
    });
  })
  .route("/folders", folderRoutes)
  .route("/review-requests", reviewRoutes)
  .route("/", updateRoutes)
  .route("/artifacts", artifactRoutes);
