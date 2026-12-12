import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireRole } from "../auth";
import { folderDto } from "../dto";
import type { FolderRow } from "../env";
import { HttpError, parseJson } from "../http";
import { uuidv7 } from "../lib/ids";

const folderSchema = z.object({
  name: z.string().trim().min(1).max(80),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "hex colour, e.g. #4954D8")
    .optional(),
  position: z.number().int().min(0).max(1000).optional(),
});

const updateFolderSchema = folderSchema.partial();

/** Workspace folders (Board 01 sidebar). Stateless D1 only. */
export const folderRoutes = new Hono<AppEnv>()
  .get("/", requireRole("viewer"), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT f.*, (SELECT COUNT(*) FROM artifacts a WHERE a.folder_id = f.id AND a.deleted_at IS NULL) AS artifact_count
       FROM folders f WHERE f.workspace_id = ? ORDER BY f.position ASC, f.name ASC`,
    )
      .bind(c.get("workspace").id)
      .all<FolderRow & { artifact_count: number }>();
    return c.json({ folders: results.map((row) => ({ ...folderDto(row), artifactCount: row.artifact_count })) });
  })
  .post("/", requireRole("editor"), async (c) => {
    const body = await parseJson(c, folderSchema);
    const ws = c.get("workspace").id;
    const existing = await c.env.DB.prepare("SELECT 1 FROM folders WHERE workspace_id = ? AND name = ?")
      .bind(ws, body.name)
      .first();
    if (existing) throw new HttpError(409, "folder_exists");
    const now = Date.now();
    const row: FolderRow = {
      id: uuidv7(now),
      workspace_id: ws,
      name: body.name,
      color: body.color ?? null,
      position: body.position ?? 0,
      created_at: now,
      updated_at: now,
    };
    await c.env.DB.prepare(
      `INSERT INTO folders (id, workspace_id, name, color, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(row.id, row.workspace_id, row.name, row.color, row.position, now, now)
      .run();
    return c.json({ folder: folderDto(row) }, 201);
  })
  .patch("/:folderId", requireRole("editor"), async (c) => {
    const body = await parseJson(c, updateFolderSchema);
    const ws = c.get("workspace").id;
    const folder = await c.env.DB.prepare("SELECT * FROM folders WHERE id = ? AND workspace_id = ?")
      .bind(c.req.param("folderId"), ws)
      .first<FolderRow>();
    if (!folder) throw new HttpError(404, "folder_not_found");
    if (body.name && body.name !== folder.name) {
      const clash = await c.env.DB.prepare("SELECT 1 FROM folders WHERE workspace_id = ? AND name = ? AND id != ?")
        .bind(ws, body.name, folder.id)
        .first();
      if (clash) throw new HttpError(409, "folder_exists");
    }
    const next = {
      name: body.name ?? folder.name,
      color: body.color ?? folder.color,
      position: body.position ?? folder.position,
    };
    const now = Date.now();
    await c.env.DB.prepare("UPDATE folders SET name = ?, color = ?, position = ?, updated_at = ? WHERE id = ?")
      .bind(next.name, next.color, next.position, now, folder.id)
      .run();
    return c.json({ folder: folderDto({ ...folder, ...next, updated_at: now }) });
  })
  // Deleting a folder never deletes documents: they fall back to "no folder".
  .delete("/:folderId", requireRole("editor"), async (c) => {
    const ws = c.get("workspace").id;
    const id = c.req.param("folderId");
    const [cleared, removed] = await c.env.DB.batch([
      c.env.DB.prepare("UPDATE artifacts SET folder_id = NULL WHERE workspace_id = ? AND folder_id = ?").bind(ws, id),
      c.env.DB.prepare("DELETE FROM folders WHERE id = ? AND workspace_id = ?").bind(id, ws),
    ]);
    if (!removed?.meta.changes) throw new HttpError(404, "folder_not_found");
    return c.json({ ok: true, artifactsUnfiled: cleared?.meta.changes ?? 0 });
  });
