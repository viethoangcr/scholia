import { Hono } from "hono";
import { z } from "zod";
import { type AppContext, type AppEnv, requireRole } from "../auth";
import { readContent } from "../content";
import type { LiveEvent } from "../coordinator";
import { threadDto } from "../dto";
import type { ArtifactRow, CommentMessageRow, CommentThreadRow } from "../env";
import { HttpError, parseJson } from "../http";
import { prefixedId, uuidv7 } from "../lib/ids";
import { findQuote, findSection, quoteContext, sectionHeadingAt } from "../lib/markdown";
import { findArtifact } from "../repo";

const MAX_BODY = 20_000;

const createCommentSchema = z
  .object({
    bodyMarkdown: z.string().trim().min(1).max(MAX_BODY),
    quoteExact: z.string().min(1).max(10_000),
    anchorSeq: z.number().int().positive().optional(),
    startOffsetUtf16: z.number().int().nonnegative().optional(),
    endOffsetUtf16: z.number().int().nonnegative().optional(),
    sectionHeading: z.string().max(500).optional(),
    quotePrefix: z.string().max(500).optional(),
    quoteSuffix: z.string().max(500).optional(),
  })
  .refine((v) => (v.startOffsetUtf16 === undefined) === (v.endOffsetUtf16 === undefined), {
    message: "startOffsetUtf16 and endOffsetUtf16 go together",
  });

const updateCommentSchema = z.object({
  action: z.enum(["reply", "resolve", "reopen"]),
  bodyMarkdown: z.string().trim().min(1).max(MAX_BODY).optional(),
});

/** Async, non-blocking push to live viewers; skipped entirely (no DO wakeup) when nobody is connected. */
function pushLive(c: AppContext, artifact: Pick<ArtifactRow, "id" | "live_viewers">, event: LiveEvent) {
  if (artifact.live_viewers <= 0) return;
  c.executionCtx.waitUntil(c.env.ARTIFACT_COORDINATOR.getByName(artifact.id).broadcastEvent(event));
}

async function loadThread(c: AppContext, artifactId: string, threadId: string) {
  const [thread, messages] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM comment_threads WHERE id = ? AND artifact_id = ?").bind(threadId, artifactId),
    c.env.DB.prepare("SELECT * FROM comment_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC").bind(
      threadId,
    ),
  ]);
  const row = thread?.results[0] as CommentThreadRow | undefined;
  if (!row) throw new HttpError(404, "thread_not_found");
  return threadDto(row, (messages?.results ?? []) as CommentMessageRow[]);
}

function openCountSql(db: D1Database, artifactId: string) {
  return db
    .prepare(
      `UPDATE artifacts SET open_comment_count =
         (SELECT COUNT(*) FROM comment_threads WHERE artifact_id = ?1 AND status = 'open') WHERE id = ?1`,
    )
    .bind(artifactId);
}

export const commentRoutes = new Hono<AppEnv>()
  .get("/", requireRole("viewer"), async (c) => {
    const artifact = await findArtifact(c);
    const [threads, messages] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT * FROM comment_threads WHERE artifact_id = ? ORDER BY start_offset_utf16").bind(
        artifact.id,
      ),
      c.env.DB.prepare("SELECT * FROM comment_messages WHERE artifact_id = ? ORDER BY created_at, id").bind(
        artifact.id,
      ),
    ]);
    const all = (messages?.results ?? []) as CommentMessageRow[];
    return c.json({
      headSeq: artifact.head_seq,
      comments: ((threads?.results ?? []) as CommentThreadRow[]).map((t) =>
        threadDto(
          t,
          all.filter((m) => m.thread_id === t.id),
        ),
      ),
    });
  })
  // Stateless D1 insert (spec §4.1): anchored by exact UTF-16 offsets, or by quote for agents.
  .post("/", requireRole("commenter"), async (c) => {
    const body = await parseJson(c, createCommentSchema);
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    const artifact = await findArtifact(c);
    if (body.anchorSeq !== undefined && body.anchorSeq !== artifact.head_seq) {
      throw new HttpError(409, "stale_anchor", { headSeq: artifact.head_seq });
    }
    const markdown = await readContent(c.env, artifact);

    let start: number;
    let end: number;
    if (body.startOffsetUtf16 !== undefined && body.endOffsetUtf16 !== undefined) {
      start = body.startOffsetUtf16;
      end = body.endOffsetUtf16;
      if (end <= start || end > markdown.length || markdown.slice(start, end) !== body.quoteExact) {
        throw new HttpError(422, "quote_mismatch", { headSeq: artifact.head_seq });
      }
    } else {
      const section = body.sectionHeading ? findSection(markdown, [body.sectionHeading]) : null;
      if (body.sectionHeading && !section) throw new HttpError(422, "section_not_found");
      const match = findQuote(markdown, body.quoteExact, {
        prefix: body.quotePrefix,
        suffix: body.quoteSuffix,
        within: section?.range,
      });
      if (!match) throw new HttpError(422, "quote_not_found");
      if (match.ambiguous) throw new HttpError(409, "ambiguous_quote");
      ({ start, end } = match);
    }

    const now = Date.now();
    const { prefix, suffix } = quoteContext(markdown, start, end);
    const thread: CommentThreadRow = {
      id: prefixedId("thr"),
      artifact_id: artifact.id,
      workspace_id: artifact.workspace_id,
      status: "open",
      anchor_seq: artifact.head_seq,
      start_offset_utf16: start,
      end_offset_utf16: end,
      section_heading: sectionHeadingAt(markdown, start),
      quote_exact: markdown.slice(start, end),
      quote_prefix: prefix,
      quote_suffix: suffix,
      yjs_rel_start_b64: null,
      yjs_rel_end_b64: null,
      resolved_by: null,
      resolved_in_seq: null,
      resolved_at: null,
      created_by: actor.id,
      created_by_name: actor.name,
      created_at: now,
      updated_at: now,
    };
    const message: CommentMessageRow = {
      id: uuidv7(now),
      thread_id: thread.id,
      artifact_id: artifact.id,
      author_type: actor.type,
      author_id: actor.id,
      author_name: actor.name,
      body_markdown: body.bodyMarkdown,
      created_at: now,
      updated_at: now,
    };
    const db = c.env.DB;
    // The thread insert only lands if head_seq is still the seq we anchored against.
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT INTO comment_threads (id, artifact_id, workspace_id, status, anchor_seq, start_offset_utf16,
             end_offset_utf16, section_heading, quote_exact, quote_prefix, quote_suffix, created_by, created_by_name,
             created_at, updated_at)
           SELECT ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT head_seq FROM artifacts WHERE id = ?) = ?`,
        )
        .bind(
          thread.id,
          thread.artifact_id,
          thread.workspace_id,
          thread.anchor_seq,
          start,
          end,
          thread.section_heading,
          thread.quote_exact,
          prefix,
          suffix,
          thread.created_by,
          thread.created_by_name,
          now,
          now,
          artifact.id,
          artifact.head_seq,
        ),
      db
        .prepare(
          `INSERT INTO comment_messages (id, thread_id, artifact_id, author_type, author_id, author_name, body_markdown,
             created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM comment_threads WHERE id = ?)`,
        )
        .bind(
          message.id,
          thread.id,
          artifact.id,
          message.author_type,
          message.author_id,
          message.author_name,
          message.body_markdown,
          now,
          now,
          thread.id,
        ),
      openCountSql(db, artifact.id),
    ]);
    if (!inserted?.meta.changes) throw new HttpError(409, "stale_anchor");

    const dto = threadDto(thread, [message]);
    pushLive(c, artifact, { type: "comment_created", payload: dto });
    return c.json({ thread: dto }, 201);
  })
  .patch("/:threadId", requireRole("commenter"), async (c) => {
    const body = await parseJson(c, updateCommentSchema);
    const actor = c.get("actor");
    if (!actor) throw new HttpError(401, "unauthorized");
    if (body.action === "reply" && !body.bodyMarkdown) throw new HttpError(422, "body_required");
    const artifact = await findArtifact(c);
    const threadId = c.req.param("threadId");
    const current = await loadThread(c, artifact.id, threadId);
    const db = c.env.DB;
    const now = Date.now();
    const statements: D1PreparedStatement[] = [];

    if (body.action === "resolve") {
      statements.push(
        db
          .prepare(
            `UPDATE comment_threads SET status = 'resolved', resolved_by = ?, resolved_in_seq = ?, resolved_at = ?,
               updated_at = ? WHERE id = ? AND (SELECT head_seq FROM artifacts WHERE id = ?) = ?`,
          )
          .bind(actor.id, artifact.head_seq, now, now, threadId, artifact.id, artifact.head_seq),
      );
    } else if (body.action === "reopen" && current.status !== "open") {
      // Re-attach against the current head using the W3C quote selector.
      const markdown = await readContent(c.env, artifact);
      const match = findQuote(markdown, current.quoteExact, {
        prefix: current.quotePrefix,
        suffix: current.quoteSuffix,
        near: current.startOffsetUtf16,
      });
      if (!match) throw new HttpError(409, "quote_not_found");
      statements.push(
        db
          .prepare(
            `UPDATE comment_threads SET status = 'open', anchor_seq = ?, start_offset_utf16 = ?, end_offset_utf16 = ?,
               resolved_by = NULL, resolved_in_seq = NULL, resolved_at = NULL, updated_at = ?
             WHERE id = ? AND (SELECT head_seq FROM artifacts WHERE id = ?) = ?`,
          )
          .bind(artifact.head_seq, match.start, match.end, now, threadId, artifact.id, artifact.head_seq),
      );
    } else {
      statements.push(db.prepare("UPDATE comment_threads SET updated_at = ? WHERE id = ?").bind(now, threadId));
    }
    if (body.bodyMarkdown) {
      statements.push(
        db
          .prepare(
            `INSERT INTO comment_messages (id, thread_id, artifact_id, author_type, author_id, author_name,
               body_markdown, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT head_seq FROM artifacts WHERE id = ?) = ?`,
          )
          .bind(
            uuidv7(now),
            threadId,
            artifact.id,
            actor.type,
            actor.id,
            actor.name,
            body.bodyMarkdown,
            now,
            now,
            artifact.id,
            artifact.head_seq,
          ),
      );
    }
    statements.push(openCountSql(db, artifact.id));
    // Guarded on head_seq: a patch landing between our read and this write would leave offsets for the wrong seq.
    const [state] = await db.batch(statements);
    const guarded = body.action === "resolve" || (body.action === "reopen" && current.status !== "open");
    if (guarded && !state?.meta.changes) throw new HttpError(409, "stale_anchor", { headSeq: artifact.head_seq });

    const thread = await loadThread(c, artifact.id, threadId);
    const type =
      body.action === "resolve"
        ? "comment_resolved"
        : body.action === "reopen"
          ? "comment_reopened"
          : "comment_replied";
    pushLive(c, artifact, { type, payload: thread });
    return c.json({ thread });
  });
