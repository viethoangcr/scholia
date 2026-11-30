import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ArtifactRow, CommentThreadRow, Env } from "./env";

export { ArtifactCoordinator } from "./coordinator";

const app = new Hono<{ Bindings: Env }>();

app.use(
  "*",
  cors({
    origin: (origin, c) => {
      const configured = (c.env as Env).ALLOWED_ORIGIN ?? "http://localhost:5173";
      const allowed = configured
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      return allowed.includes(origin) ? origin : "";
    },
    credentials: true,
  }),
);

app.get("/health", (c) => c.json({ ok: true, service: "scholia-api" }));

// TODO(Milestone 1): local JWT cookie + agent Bearer token auth gate.
app.get("/v1/workspaces/:ws/artifacts", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, title, slug, head_seq, edit_mode, open_comment_count, is_public, updated_at
     FROM artifacts
     WHERE workspace_id = ? AND deleted_at IS NULL
     ORDER BY updated_at DESC`,
  )
    .bind(c.req.param("ws"))
    .all();

  return c.json({ artifacts: results });
});

// Stateless read path: Edge Cache / D1 only, never wakes the Durable Object.
app.get("/v1/workspaces/:ws/artifacts/:id", async (c) => {
  const artifact = await c.env.DB.prepare(
    `SELECT id, workspace_id, title, slug, head_seq, edit_mode, content_storage,
            content_markdown, open_comment_count, is_public, public_slug, updated_at
     FROM artifacts
     WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
  )
    .bind(c.req.param("id"), c.req.param("ws"))
    .first<ArtifactRow>();

  if (!artifact) return c.json({ error: "not_found" }, 404);

  const { results: comments } = await c.env.DB.prepare(
    `SELECT id, status, anchor_seq, start_offset_utf16, end_offset_utf16, section_heading, quote_exact
     FROM comment_threads
     WHERE artifact_id = ? AND status = 'open'
     ORDER BY start_offset_utf16 ASC`,
  )
    .bind(artifact.id)
    .all<CommentThreadRow>();

  return c.json({ artifact, contentMarkdown: artifact.content_markdown, comments });
});

app.get("/v1/public/artifacts/:slug", async (c) => {
  const artifact = await c.env.DB.prepare(
    `SELECT id, title, slug, head_seq, content_markdown, open_comment_count, updated_at
     FROM artifacts
     WHERE public_slug = ? AND is_public = 1 AND deleted_at IS NULL`,
  )
    .bind(c.req.param("slug"))
    .first<ArtifactRow>();

  if (!artifact) return c.json({ error: "not_found" }, 404);

  return c.json({ artifact, contentMarkdown: artifact.content_markdown });
});

// Hibernatable WebSocket for live push events and opt-in Yjs sync.
app.get("/v1/workspaces/:ws/artifacts/:id/ws", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ error: "expected_websocket_upgrade" }, 426);
  }
  const coordinator = c.env.ARTIFACT_COORDINATOR.getByName(c.req.param("id"));
  return await coordinator.fetch(c.req.raw);
});

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal_error" }, 500);
});

export default app;
