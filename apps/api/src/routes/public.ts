import { Hono } from "hono";
import type { AppEnv } from "../auth";
import { readContent } from "../content";
import type { ArtifactRow } from "../env";
import { HttpError } from "../http";

/** Cache keys are immutable per (artifact_id, head_seq), so entries never need purging. */
export function publicCacheKey(artifactId: string, headSeq: number): Request {
  return new Request(`https://scholia.cache/public/${artifactId}/seq/${headSeq}`);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const publicRoutes = new Hono<AppEnv>().get("/artifacts/:slugOrId", async (c) => {
  const key = c.req.param("slugOrId");
  const sql = UUID_RE.test(key)
    ? "SELECT id, head_seq FROM artifacts WHERE id = ? AND is_public = 1 AND deleted_at IS NULL"
    : "SELECT id, head_seq FROM artifacts WHERE public_slug = ? AND is_public = 1 AND deleted_at IS NULL";
  const head = await c.env.DB.prepare(sql).bind(key).first<{ id: string; head_seq: number }>();
  if (!head) throw new HttpError(404, "not_found");

  const etag = `"art-${head.id}-seq-${head.head_seq}"`;
  if (c.req.header("if-none-match") === etag) return c.body(null, 304, { ETag: etag });

  const cache = caches.default;
  const cacheKey = publicCacheKey(head.id, head.head_seq);
  const hit = await cache.match(cacheKey);
  if (hit) {
    const response = new Response(hit.body, hit);
    response.headers.set("X-Scholia-Cache", "HIT");
    response.headers.set("Cache-Control", "public, max-age=0, must-revalidate");
    return response;
  }

  const row = await c.env.DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(head.id).first<ArtifactRow>();
  if (!row) throw new HttpError(404, "not_found");
  // Open comments are never shown publicly.
  const body = JSON.stringify({
    artifact: {
      id: row.id,
      title: row.title,
      headSeq: row.head_seq,
      publicSlug: row.public_slug,
      byteSize: row.byte_size,
      updatedAt: row.updated_at,
    },
    contentMarkdown: await readContent(c.env, row),
  });
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    ETag: etag,
    "Cache-Control": "public, max-age=0, must-revalidate",
  };
  c.executionCtx.waitUntil(
    cache.put(
      cacheKey,
      new Response(body, { headers: { ...headers, "Cache-Control": "public, max-age=31536000, immutable" } }),
    ),
  );
  return new Response(body, { headers: { ...headers, "X-Scholia-Cache": "MISS" } });
});
