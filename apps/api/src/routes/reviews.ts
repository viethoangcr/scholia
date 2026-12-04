import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireRole } from "../auth";
import { reviewRequestDto } from "../dto";
import type { ReviewRequestRow } from "../env";
import { HttpError, parseJson } from "../http";
import { activityStatement, recordActivity } from "../lib/activity";
import { uuidv7 } from "../lib/ids";
import { findArtifact } from "../repo";

const createReviewSchema = z.object({
  /** Member email or user id to review. */
  requestedOf: z.string().trim().min(1).max(320),
  note: z.string().trim().max(1000).optional(),
});

const updateReviewSchema = z.object({ status: z.enum(["resolved", "dismissed"]) });

/** Review requests on one artifact ("Review requested by Linh", Board 01). */
export const artifactReviewRoutes = new Hono<AppEnv>()
  .get("/", requireRole("viewer"), async (c) => {
    const artifact = await findArtifact(c);
    const { results } = await c.env.DB.prepare(
      `SELECT r.*, u.display_name AS requested_by_name
       FROM review_requests r LEFT JOIN users u ON u.id = r.requested_by
       WHERE r.artifact_id = ? ORDER BY r.created_at DESC LIMIT 50`,
    )
      .bind(artifact.id)
      .all<ReviewRequestRow & { requested_by_name: string | null }>();
    return c.json({ reviewRequests: results.map(reviewRequestDto) });
  })
  .post("/", requireRole("commenter"), async (c) => {
    const body = await parseJson(c, createReviewSchema);
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    const artifact = await findArtifact(c);
    const ws = c.get("workspace").id;
    const reviewer = await c.env.DB.prepare(
      `SELECT u.id, u.display_name FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ?
       WHERE u.email = ? OR u.id = ?`,
    )
      .bind(ws, body.requestedOf, body.requestedOf)
      .first<{ id: string; display_name: string }>();
    if (!reviewer) throw new HttpError(404, "user_not_found");
    const now = Date.now();
    const row: ReviewRequestRow = {
      id: uuidv7(now),
      artifact_id: artifact.id,
      workspace_id: ws,
      requested_by: actor.id,
      requested_of: reviewer.id,
      status: "pending",
      created_at: now,
      resolved_at: null,
    };
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO review_requests (id, artifact_id, workspace_id, requested_by, requested_of, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      ).bind(row.id, row.artifact_id, row.workspace_id, row.requested_by, row.requested_of, now),
      activityStatement(c.env.DB, {
        workspaceId: ws,
        artifactId: artifact.id,
        actorType: actor.type,
        actorId: actor.id,
        actorName: actor.name,
        kind: "review_requested",
        summary: `${actor.name} asked ${reviewer.display_name} to review “${artifact.title}”`,
        payload: { reviewRequestId: row.id, note: body.note ?? null },
        createdAt: now,
      }),
    ]);
    return c.json({ reviewRequest: reviewRequestDto({ ...row, requested_by_name: actor.name }) }, 201);
  });

/** Resolve or dismiss a review request. */
export const reviewRoutes = new Hono<AppEnv>().patch("/:reqId", requireRole("commenter"), async (c) => {
  const body = await parseJson(c, updateReviewSchema);
  const actor = c.get("actor");
  if (!actor) throw new HttpError(401, "unauthorized");
  const ws = c.get("workspace").id;
  const row = await c.env.DB.prepare("SELECT * FROM review_requests WHERE id = ? AND workspace_id = ?")
    .bind(c.req.param("reqId"), ws)
    .first<ReviewRequestRow>();
  if (!row) throw new HttpError(404, "review_request_not_found");
  const now = Date.now();
  await c.env.DB.prepare("UPDATE review_requests SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
    .bind(body.status, now, row.id)
    .run();
  const artifact = await c.env.DB.prepare("SELECT title FROM artifacts WHERE id = ?")
    .bind(row.artifact_id)
    .first<{ title: string }>();
  await recordActivity(c.env.DB, {
    workspaceId: ws,
    artifactId: row.artifact_id,
    actorType: actor.type,
    actorId: actor.id,
    actorName: actor.name,
    kind: "review_resolved",
    summary: `${actor.name} marked the review on “${artifact?.title ?? "a document"}” as ${body.status}`,
    payload: { reviewRequestId: row.id, status: body.status },
    createdAt: now,
  });
  return c.json({ reviewRequest: reviewRequestDto({ ...row, status: body.status, resolved_at: now }) });
});
