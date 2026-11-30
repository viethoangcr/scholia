import { Hono } from "hono";
import { type AppEnv, requireRole } from "../auth";
import { HttpError } from "../http";
import { sha256Hex } from "../lib/crypto";
import { uuidv7 } from "../lib/ids";
import { IMAGE_EXTENSIONS, sniffImageType } from "../lib/images";
import { findArtifact } from "../repo";

export const MAX_ASSET_BYTES = 10 * 1024 * 1024;

const ASSET_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
};

async function readUpload(request: Request): Promise<{ bytes: Uint8Array; altText: string | null }> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_ASSET_BYTES + 64 * 1024) throw new HttpError(413, "asset_too_large");
  if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") throw new HttpError(422, "file_required");
    const alt = form.get("altText");
    return { bytes: new Uint8Array(await file.arrayBuffer()), altText: typeof alt === "string" ? alt : null };
  }
  return { bytes: new Uint8Array(await request.arrayBuffer()), altText: null };
}

/** POST /v1/workspaces/:ws/artifacts/:id/assets — validated upload to R2 + D1 row. */
export const artifactAssetRoutes = new Hono<AppEnv>().post("/", requireRole("editor"), async (c) => {
  const actor = c.get("actor");
  if (!actor) throw new HttpError(401, "unauthorized");
  const artifact = await findArtifact(c);
  const { bytes, altText } = await readUpload(c.req.raw);
  if (bytes.byteLength === 0) throw new HttpError(422, "empty_file");
  if (bytes.byteLength > MAX_ASSET_BYTES) throw new HttpError(413, "asset_too_large");
  const contentType = sniffImageType(bytes);
  if (!contentType) throw new HttpError(415, "unsupported_image_type");

  const id = uuidv7();
  const sha256 = await sha256Hex(bytes);
  const key = `images/${artifact.workspace_id}/${artifact.id}/${id}.${IMAGE_EXTENSIONS[contentType]}`;
  await c.env.ASSETS_BUCKET.put(key, bytes, { httpMetadata: { contentType }, sha256 });
  await c.env.DB.prepare(
    `INSERT INTO artifact_assets (id, workspace_id, artifact_id, r2_key, content_type, byte_size, sha256_hex,
       uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, artifact.workspace_id, artifact.id, key, contentType, bytes.byteLength, sha256, actor.id, Date.now())
    .run();
  const url = `/v1/assets/${id}`;
  return c.json(
    {
      asset: { id, url, contentType, byteSize: bytes.byteLength, sha256 },
      markdown: `![${(altText ?? "").replace(/[[\]]/g, "")}](${url})`,
    },
    201,
  );
});

/** GET /v1/assets/:assetId — authorize, then stream from edge cache or R2 without buffering. */
export const assetRoutes = new Hono<AppEnv>().get("/:assetId", async (c) => {
  const actor = c.get("actor");
  const asset = await c.env.DB.prepare(
    `SELECT s.id, s.r2_key, s.content_type, s.sha256_hex, s.workspace_id, a.is_public,
       (SELECT role FROM workspace_members WHERE workspace_id = s.workspace_id AND user_id = ?) AS member_role
     FROM artifact_assets s JOIN artifacts a ON a.id = s.artifact_id
     WHERE s.id = ? AND a.deleted_at IS NULL`,
  )
    .bind(actor?.type === "user" ? actor.id : "", c.req.param("assetId"))
    .first<{
      id: string;
      r2_key: string;
      content_type: string;
      sha256_hex: string;
      workspace_id: string;
      is_public: number;
      member_role: string | null;
    }>();
  const allowed =
    asset &&
    (asset.is_public === 1 ||
      asset.member_role !== null ||
      (actor?.type === "agent" && actor.workspaceId === asset.workspace_id));
  if (!asset || !allowed) throw new HttpError(404, "not_found");

  const etag = `"${asset.sha256_hex}"`;
  if (c.req.header("if-none-match") === etag) return c.body(null, 304, { ETag: etag });
  const cacheControl = `${asset.is_public ? "public" : "private"}, max-age=31536000, immutable`;

  const cacheKey = new Request(`https://scholia.cache/assets/${asset.id}`);
  const hit = await caches.default.match(cacheKey);
  if (hit) {
    return new Response(hit.body, {
      headers: {
        ...ASSET_HEADERS,
        "Content-Type": asset.content_type,
        ETag: etag,
        "Cache-Control": cacheControl,
        "X-Scholia-Cache": "HIT",
      },
    });
  }

  const object = await c.env.ASSETS_BUCKET.get(asset.r2_key);
  if (!object) throw new HttpError(404, "not_found");
  const headers = { ...ASSET_HEADERS, "Content-Type": asset.content_type, ETag: etag, "Cache-Control": cacheControl };
  const response = new Response(object.body, { headers: { ...headers, "X-Scholia-Cache": "MISS" } });
  // Cache entries are keyed by immutable asset id; authorization always runs before cache lookup.
  c.executionCtx.waitUntil(
    caches.default.put(
      cacheKey,
      new Response(response.clone().body, {
        headers: { ...headers, "Cache-Control": "public, max-age=31536000, immutable" },
      }),
    ),
  );
  return response;
});
