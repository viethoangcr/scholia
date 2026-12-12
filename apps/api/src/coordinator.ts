import { DurableObject } from "cloudflare:workers";
import { createTwoFilesPatch } from "diff";
import * as Y from "yjs";
import { readContent, storeContent } from "./content";
import type { ArtifactRow, AuthorType, CommentThreadRow, Env } from "./env";
import { activityStatement } from "./lib/activity";
import { uuidv7 } from "./lib/ids";
import { findQuote, quoteContext, type Range, type Splice, sectionHeadingAt } from "./lib/markdown";
import {
  type AgentCommentAction,
  type AgentPatchOperation,
  applyDiff,
  applyOperations,
  changedRanges,
  type EngineThread,
  mapRangeThroughSplices,
  PatchError,
} from "./lib/patch";
import { lineDiffStats } from "./lib/stats";
import {
  absoluteAnchor,
  handleMessage,
  relativeAnchor,
  spliceText,
  syncStep1Message,
  TEXT_NAME,
  updateMessage,
} from "./lib/yjs";

export type { AgentCommentAction, AgentPatchOperation };

/**
 * Embedded SQLite schema for the ArtifactCoordinator (spec §3.3).
 * `ephemeral_yjs_updates` is only populated while edit_mode = 'live_yjs'.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
    id INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS coord_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    artifact_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    head_seq INTEGER NOT NULL DEFAULT 1,
    edit_mode TEXT NOT NULL DEFAULT 'readonly_comment',
    active_yjs_editors INTEGER NOT NULL DEFAULT 0,
    last_patched_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS revision_blobs (
    seq INTEGER PRIMARY KEY,
    revision_id TEXT NOT NULL UNIQUE,
    markdown_snapshot TEXT NOT NULL,
    unified_diff TEXT NOT NULL DEFAULT '',
    byte_size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ephemeral_yjs_updates (
    id INTEGER PRIMARY KEY,
    update_blob BLOB NOT NULL,
    created_at INTEGER NOT NULL
);
`;

export interface ActorRef {
  type: AuthorType;
  id: string;
  name: string;
}

export interface CreateArtifactInput {
  id: string;
  workspaceId: string;
  title: string;
  slug: string;
  contentMarkdown: string;
  isPublic: boolean;
  publicSlug: string | null;
  folderId?: string | null;
  actor: ActorRef;
}

export interface LiveEvent {
  type:
    | "artifact_updated"
    | "comment_created"
    | "comment_replied"
    | "comment_resolved"
    | "comment_reopened"
    | "session_joined"
    | "session_left"
    | "session_agent_merged"
    | "presence"
    | "edit_mode_changed";
  payload: unknown;
}

/** Per-socket metadata that survives hibernation. */
export interface SocketAttachment {
  artifactId: string;
  access: "public" | "member";
  mode: "push" | "yjs";
  userId?: string;
  userName?: string;
}

export interface AgentPatchPayload {
  artifactId: string;
  baseSeq: number;
  actorId: string;
  actorName: string;
  actorType: AuthorType;
  summaryLabel?: string;
  operations: AgentPatchOperation[];
  commentActions?: AgentCommentAction[];
}

/** Flat, RPC-serializable error details (nested values are JSON-encoded strings). */
export type JsonObject = Record<string, string | number | boolean | null | string[]>;

function toJson(value: Record<string, unknown>): JsonObject {
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    const isFlatArray = Array.isArray(item) && item.every((v) => typeof v === "string");
    out[key] =
      item === null || ["string", "number", "boolean"].includes(typeof item) || isFlatArray
        ? (item as string | number | boolean | null | string[])
        : JSON.stringify(item);
  }
  return out;
}

export interface AgentPatchResult {
  success: boolean;
  headSeq: number;
  appliedOps: number;
  resolvedThreadIds: string[];
  orphanedThreadIds?: string[];
  mergedIntoEditSession?: boolean;
  conflict?: { expectedBaseSeq: number; actualHeadSeq: number; currentMarkdown: string; reason?: JsonObject };
  error?: { code: string; details: JsonObject };
}

interface CommitInput {
  artifact: ArtifactRow;
  before: string;
  after: string;
  actor: ActorRef | { type: "system"; id: string; name: string };
  label: string | null;
  /** Every thread the commit touches, with its final status/range/selector. */
  threads: EngineThread[];
  resolvedIds: string[];
  reopenedIds: string[];
  replies: { threadId: string; body: string }[];
  splices: Splice[];
}

interface EditSessionInfo {
  startedSeq: number;
  editors: { id: string; name: string }[];
  agentPatches: number;
}

const EDIT_IDLE_MS = 60_000;
const ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Revisions older than this tier to R2; `REVISION_ARCHIVE_AFTER_SECONDS` overrides the 7-day default (local demos). */
function archiveAfterMs(env: Env): number {
  const seconds = Number(env.REVISION_ARCHIVE_AFTER_SECONDS);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : ARCHIVE_AFTER_MS;
}

export function revisionKey(workspaceId: string, artifactId: string, seq: number): string {
  return `revisions/${workspaceId}/${artifactId}/${seq}.md.gz`;
}

async function gzip(text: string): Promise<ArrayBuffer> {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

async function gunzip(body: ReadableStream): Promise<string> {
  return new Response(body.pipeThrough(new DecompressionStream("gzip"))).text();
}

function toEngineThread(row: CommentThreadRow): EngineThread {
  const document = row.anchor_kind === "document" || row.start_offset_utf16 === null || row.end_offset_utf16 === null;
  return {
    id: row.id,
    status: row.status,
    document,
    start: row.start_offset_utf16 ?? 0,
    end: row.end_offset_utf16 ?? 0,
    quoteExact: row.quote_exact ?? "",
    quotePrefix: row.quote_prefix,
    quoteSuffix: row.quote_suffix,
    sectionHeading: row.section_heading,
  };
}

export function unifiedDiff(oldSeq: number, newSeq: number, before: string, after: string): string {
  return createTwoFilesPatch(`seq-${oldSeq}.md`, `seq-${newSeq}.md`, before, after, undefined, undefined, {
    context: 3,
  });
}

export class ArtifactCoordinator extends DurableObject<Env> {
  /** Promise-chain mutex: input gates do not hold across D1/R2 awaits, so writes are queued explicitly. */
  #tail: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(SCHEMA);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  #serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(task, task);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Atomic agent patch (spec §4.3): serialize, baseSeq fast-forward check, UTF-16 splices with
   * deterministic anchor shifting, DO revision snapshot, one D1 batch, live push.
   */
  async applyAgentPatch(payload: AgentPatchPayload): Promise<AgentPatchResult> {
    return this.#serialized(async () => {
      const failure = (headSeq: number, code: string, details: Record<string, unknown> = {}): AgentPatchResult => ({
        success: false,
        headSeq,
        appliedOps: 0,
        resolvedThreadIds: [],
        error: { code, details: toJson(details) },
      });

      const [artifactRes, threadRes] = await this.env.DB.batch([
        this.env.DB.prepare("SELECT * FROM artifacts WHERE id = ? AND deleted_at IS NULL").bind(payload.artifactId),
        this.env.DB.prepare("SELECT * FROM comment_threads WHERE artifact_id = ?").bind(payload.artifactId),
      ]);
      const artifact = artifactRes?.results[0] as ArtifactRow | undefined;
      if (!artifact) return failure(0, "not_found");
      const rows = (threadRes?.results ?? []) as CommentThreadRow[];
      const threads = rows.map(toEngineThread);

      const actions = payload.commentActions ?? [];
      const unknown = actions.find((a) => !threads.some((t) => t.id === a.threadId));
      if (unknown) return failure(artifact.head_seq, "unknown_thread", { threadId: unknown.threadId });
      if (artifact.edit_mode === "live_yjs" && this.#loadEditDoc()) {
        return this.#applyPatchToEditSession(artifact, rows, payload);
      }

      if (payload.baseSeq > artifact.head_seq) return failure(artifact.head_seq, "invalid_base_seq");
      const before = await readContent(this.env, artifact);
      let foreignChanges: Range[] = [];
      if (payload.baseSeq < artifact.head_seq) {
        const base = await this.getRevisionPayload(payload.baseSeq);
        foreignChanges = base ? changedRanges(base.markdownSnapshot, before) : [{ start: 0, end: before.length }];
      }

      const resolvingIds = new Set(actions.filter((a) => a.resolve === true).map((a) => a.threadId));
      let result: ReturnType<typeof applyOperations>;
      try {
        result = applyOperations(before, payload.operations, threads, { resolvingIds, foreignChanges });
      } catch (err) {
        if (!(err instanceof PatchError)) throw err;
        if (err.code === "conflict") {
          return {
            success: false,
            headSeq: artifact.head_seq,
            appliedOps: 0,
            resolvedThreadIds: [],
            conflict: {
              expectedBaseSeq: payload.baseSeq,
              actualHeadSeq: artifact.head_seq,
              currentMarkdown: before,
              reason: toJson(err.details),
            },
          };
        }
        return failure(artifact.head_seq, err.code, err.details);
      }

      // Reopen requests re-attach by quote against the final text.
      const reopenedIds: string[] = [];
      const finalThreads = result.threads.map((thread) => {
        const action = actions.find((a) => a.threadId === thread.id);
        if (action?.resolve !== false || thread.status === "open") return thread;
        if (thread.document) {
          reopenedIds.push(thread.id);
          return { ...thread, status: "open" as const };
        }
        const match = findQuote(result.markdown, thread.quoteExact, {
          prefix: thread.quotePrefix,
          suffix: thread.quoteSuffix,
          near: thread.start,
        });
        if (!match) return thread;
        reopenedIds.push(thread.id);
        const { prefix, suffix } = quoteContext(result.markdown, match.start, match.end);
        return { ...thread, status: "open" as const, ...match, quotePrefix: prefix, quoteSuffix: suffix };
      });
      const notReopened = actions.find(
        (a) =>
          a.resolve === false &&
          !reopenedIds.includes(a.threadId) &&
          threads.find((t) => t.id === a.threadId)?.status !== "open",
      );
      if (notReopened) return failure(artifact.head_seq, "quote_not_found", { threadId: notReopened.threadId });

      const resolvedIds = [...resolvingIds].filter((id) => threads.find((t) => t.id === id)?.status === "open");
      const commit = await this.#commitHead({
        artifact,
        before,
        after: result.markdown,
        actor: { type: payload.actorType, id: payload.actorId, name: payload.actorName },
        label: payload.summaryLabel ?? null,
        threads: finalThreads,
        resolvedIds,
        reopenedIds,
        replies: actions
          .filter((a) => a.replyMarkdown)
          .map((a) => ({ threadId: a.threadId, body: a.replyMarkdown ?? "" })),
        splices: result.splices,
      });

      await this.broadcastEvent({
        type: "artifact_updated",
        payload: {
          headSeq: commit.seq,
          fromSeq: commit.fromSeq,
          added: commit.added,
          deleted: commit.deleted,
          actorName: payload.actorName,
          actorType: payload.actorType,
          summaryLabel: payload.summaryLabel ?? null,
          resolvedThreadIds: resolvedIds,
          orphanedThreadIds: result.orphanedThreadIds,
        },
      });
      return {
        success: true,
        headSeq: commit.seq,
        appliedOps: payload.operations.length,
        resolvedThreadIds: resolvedIds,
        orphanedThreadIds: result.orphanedThreadIds,
      };
    });
  }

  /** Persists a new head: DO revision snapshot first, then one atomic D1 batch. */
  async #commitHead(input: CommitInput): Promise<{ seq: number; fromSeq: number; added: number; deleted: number }> {
    const { artifact } = input;
    const now = Date.now();
    const prevSeq = artifact.head_seq;
    const nextSeq = prevSeq + 1;
    const revisionId = uuidv7(now);
    const stored = await storeContent(this.env, artifact.workspace_id, artifact.id, nextSeq, input.after);
    const stats = lineDiffStats(input.before, input.after);

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO revision_blobs (seq, revision_id, markdown_snapshot, unified_diff, byte_size, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        nextSeq,
        revisionId,
        input.after,
        unifiedDiff(prevSeq, nextSeq, input.before, input.after),
        stored.byte_size,
        now,
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO coord_meta (id, artifact_id, workspace_id, head_seq, last_patched_at) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET head_seq = excluded.head_seq, last_patched_at = excluded.last_patched_at`,
        artifact.id,
        artifact.workspace_id,
        nextSeq,
        now,
      );
    });

    const db = this.env.DB;
    const resolved = new Set(input.resolvedIds);
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE artifacts SET content_markdown = ?, content_storage = ?, r2_overflow_key = ?, content_sha256 = ?,
             byte_size = ?, head_seq = ?, edit_mode = 'readonly_comment', updated_by = ?, updated_at = ?
           WHERE id = ? AND head_seq = ?`,
        )
        .bind(
          stored.content_markdown,
          stored.content_storage,
          stored.r2_overflow_key,
          stored.content_sha256,
          stored.byte_size,
          nextSeq,
          input.actor.id,
          now,
          artifact.id,
          prevSeq,
        ),
      // UNIQUE (artifact_id, seq) aborts the whole batch if another writer already produced nextSeq.
      db
        .prepare(
          `INSERT INTO artifact_revisions (id, artifact_id, workspace_id, seq, parent_seq, label, author_type, author_id,
             author_name, resolved_thread_ids_json, byte_size, content_sha256, lines_added, lines_deleted, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          revisionId,
          artifact.id,
          artifact.workspace_id,
          nextSeq,
          prevSeq,
          input.label,
          input.actor.type,
          input.actor.id,
          input.actor.name,
          JSON.stringify(input.resolvedIds),
          stored.byte_size,
          stored.content_sha256,
          stats.added,
          stats.deleted,
          now,
        ),
    ];
    for (const thread of input.threads) {
      if (resolved.has(thread.id)) {
        statements.push(
          db
            .prepare(
              `UPDATE comment_threads SET status = 'resolved', resolved_by = ?, resolved_in_seq = ?, resolved_at = ?,
                 updated_at = ? WHERE id = ?`,
            )
            .bind(input.actor.id, nextSeq, now, now, thread.id),
        );
      } else if (thread.status === "open") {
        if (thread.document) {
          // Whole-document threads have no offsets to shift; only their timestamp moves.
          statements.push(db.prepare("UPDATE comment_threads SET updated_at = ? WHERE id = ?").bind(now, thread.id));
          continue;
        }
        const reopened = input.reopenedIds.includes(thread.id);
        statements.push(
          db
            .prepare(
              `UPDATE comment_threads SET status = 'open', anchor_seq = ?, start_offset_utf16 = ?, end_offset_utf16 = ?,
                 quote_exact = ?, quote_prefix = ?, quote_suffix = ?, section_heading = ?,
                 ${reopened ? "resolved_by = NULL, resolved_in_seq = NULL, resolved_at = NULL," : ""} updated_at = ?
               WHERE id = ? AND status ${reopened ? "!=" : "="} 'open'`,
            )
            .bind(
              nextSeq,
              thread.start,
              thread.end,
              thread.quoteExact,
              thread.quotePrefix,
              thread.quoteSuffix,
              thread.sectionHeading,
              now,
              thread.id,
            ),
        );
      } else if (thread.status === "orphaned") {
        statements.push(
          db
            .prepare("UPDATE comment_threads SET status = 'orphaned', updated_at = ? WHERE id = ? AND status = 'open'")
            .bind(now, thread.id),
        );
      }
    }
    for (const reply of input.replies) {
      const authorType: AuthorType = input.actor.type === "user" ? "user" : "agent";
      statements.push(
        db
          .prepare(
            `INSERT INTO comment_messages (id, thread_id, artifact_id, author_type, author_id, author_name,
               body_markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            uuidv7(now),
            reply.threadId,
            artifact.id,
            authorType,
            input.actor.id,
            input.actor.name,
            reply.body,
            now,
            now,
          ),
      );
    }
    statements.push(
      db
        .prepare(
          `UPDATE artifacts SET open_comment_count =
             (SELECT COUNT(*) FROM comment_threads WHERE artifact_id = ?1 AND status = 'open') WHERE id = ?1`,
        )
        .bind(artifact.id),
      activityStatement(db, {
        workspaceId: artifact.workspace_id,
        artifactId: artifact.id,
        seq: nextSeq,
        actorType: input.actor.type,
        actorId: input.actor.id,
        actorName: input.actor.name,
        kind: "artifact_patched",
        summary:
          input.label ?? `${input.actor.name} updated “${artifact.title}” (+${stats.added} −${stats.deleted} lines)`,
        payload: {
          fromSeq: prevSeq,
          toSeq: nextSeq,
          added: stats.added,
          deleted: stats.deleted,
          resolvedThreadIds: input.resolvedIds,
        },
        createdAt: now,
      }),
    );
    const [head] = await db.batch(statements);
    if (!head?.meta.changes) throw new Error(`head_seq moved underneath coordinator for ${artifact.id}`);

    // The previous overflow body is no longer referenced by the committed head.
    if (artifact.r2_overflow_key && artifact.r2_overflow_key !== stored.r2_overflow_key) {
      await this.env.ASSETS_BUCKET.delete(artifact.r2_overflow_key);
    }
    await this.#rebaseLateComments(artifact.id, prevSeq, nextSeq, input.splices, input.after);
    const archiveDueAt = this.#nextArchiveDueAt();
    if (archiveDueAt) await this.#alarmNoLaterThan(archiveDueAt);
    return { seq: nextSeq, fromSeq: prevSeq, added: stats.added, deleted: stats.deleted };
  }

  /** Comments inserted against prevSeq while this commit was in flight get shifted through the same splices. */
  async #rebaseLateComments(artifactId: string, prevSeq: number, nextSeq: number, splices: Splice[], markdown: string) {
    const { results } = await this.env.DB.prepare(
      "SELECT * FROM comment_threads WHERE artifact_id = ? AND status = 'open' AND anchor_seq = ? AND anchor_kind = 'range'",
    )
      .bind(artifactId, prevSeq)
      .all<CommentThreadRow>();
    if (results.length === 0) return;
    const now = Date.now();
    await this.env.DB.batch(
      results.map((row) => {
        const mapped = mapRangeThroughSplices(
          { start: row.start_offset_utf16 ?? 0, end: row.end_offset_utf16 ?? 0 },
          splices,
        );
        // Trust the mapped range only if it still covers the quote (flushes have no splice list).
        const quote = row.quote_exact ?? "";
        const match =
          mapped && markdown.slice(mapped.start, mapped.end) === quote
            ? mapped
            : findQuote(markdown, quote, {
                prefix: row.quote_prefix,
                suffix: row.quote_suffix,
                near: mapped?.start ?? row.start_offset_utf16 ?? undefined,
              });
        if (!match) {
          return this.env.DB.prepare(
            "UPDATE comment_threads SET status = 'orphaned', updated_at = ? WHERE id = ?",
          ).bind(now, row.id);
        }
        const { prefix, suffix } = quoteContext(markdown, match.start, match.end);
        return this.env.DB.prepare(
          `UPDATE comment_threads SET anchor_seq = ?, start_offset_utf16 = ?, end_offset_utf16 = ?, quote_exact = ?,
             quote_prefix = ?, quote_suffix = ?, section_heading = ?, updated_at = ? WHERE id = ?`,
        ).bind(
          nextSeq,
          match.start,
          match.end,
          markdown.slice(match.start, match.end),
          prefix,
          suffix,
          sectionHeadingAt(markdown, match.start),
          now,
          row.id,
        );
      }),
    );
  }

  /** Creates the artifact at seq 1: D1 canonical row + index, and the DO revision snapshot. */
  async createArtifact(input: CreateArtifactInput): Promise<ArtifactRow> {
    const now = Date.now();
    const stored = await storeContent(this.env, input.workspaceId, input.id, 1, input.contentMarkdown);
    const revisionId = uuidv7(now);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO revision_blobs (seq, revision_id, markdown_snapshot, unified_diff, byte_size, created_at)
         VALUES (1, ?, ?, ?, ?, ?)`,
        revisionId,
        input.contentMarkdown,
        unifiedDiff(0, 1, "", input.contentMarkdown),
        stored.byte_size,
        now,
      );
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO coord_meta (id, artifact_id, workspace_id, head_seq, last_patched_at) VALUES (1, ?, ?, 1, ?)`,
        input.id,
        input.workspaceId,
        now,
      );
    });

    const row: ArtifactRow = {
      id: input.id,
      workspace_id: input.workspaceId,
      title: input.title,
      slug: input.slug,
      head_seq: 1,
      edit_mode: "readonly_comment",
      ...stored,
      open_comment_count: 0,
      is_public: input.isPublic ? 1 : 0,
      public_slug: input.publicSlug,
      live_viewers: 0,
      folder_id: input.folderId ?? null,
      created_by: input.actor.id,
      created_by_type: input.actor.type,
      created_by_name: input.actor.name,
      updated_by: input.actor.id,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    const initialStats = lineDiffStats("", input.contentMarkdown);
    await this.env.DB.batch([
      this.env.DB.prepare(
        `INSERT INTO artifacts (id, workspace_id, title, slug, head_seq, content_storage, content_markdown,
           r2_overflow_key, content_sha256, byte_size, is_public, public_slug, folder_id, created_by, created_by_type,
           created_by_name, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        row.id,
        row.workspace_id,
        row.title,
        row.slug,
        row.content_storage,
        row.content_markdown,
        row.r2_overflow_key,
        row.content_sha256,
        row.byte_size,
        row.is_public,
        row.public_slug,
        row.folder_id,
        row.created_by,
        row.created_by_type,
        row.created_by_name,
        row.updated_by,
        now,
        now,
      ),
      this.env.DB.prepare(
        `INSERT INTO artifact_revisions (id, artifact_id, workspace_id, seq, parent_seq, label, author_type, author_id,
           author_name, byte_size, content_sha256, lines_added, lines_deleted, created_at)
         VALUES (?, ?, ?, 1, 0, 'Created', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        revisionId,
        row.id,
        row.workspace_id,
        input.actor.type,
        input.actor.id,
        input.actor.name,
        row.byte_size,
        row.content_sha256,
        initialStats.added,
        initialStats.deleted,
        now,
      ),
      activityStatement(this.env.DB, {
        workspaceId: row.workspace_id,
        artifactId: row.id,
        seq: 1,
        actorType: input.actor.type,
        actorId: input.actor.id,
        actorName: input.actor.name,
        kind: "artifact_created",
        summary: `${input.actor.name} started “${row.title}”`,
        payload: { added: initialStats.added, folderId: row.folder_id },
        createdAt: now,
      }),
    ]);
    return row;
  }

  /** Hibernatable WebSocket listener. Access tags are decided by the Worker, never by the client. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ error: "expected_websocket_upgrade" }, { status: 426 });
    }
    const params = new URL(request.url).searchParams;
    const attachment: SocketAttachment = {
      artifactId: params.get("artifactId") ?? "",
      access: params.get("access") === "member" ? "member" : "public",
      mode: params.get("mode") === "yjs" ? "yjs" : "push",
      userId: params.get("userId") ?? undefined,
      userName: params.get("userName") ?? undefined,
    };
    const tags = [`access:${attachment.access}`, `mode:${attachment.mode}`];
    if (attachment.userId) tags.push(`user:${attachment.userId}`);

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], tags);
    pair[1].serializeAttachment(attachment);
    if (attachment.mode === "yjs") {
      const doc = this.#loadEditDoc();
      if (!doc) {
        pair[1].close(1011, "edit_session_closed");
      } else {
        pair[1].send(syncStep1Message(doc));
        // Full state as an update so the editor renders immediately.
        pair[1].send(updateMessage(Y.encodeStateAsUpdate(doc)));
      }
    }
    await this.#viewersChanged(attachment.artifactId);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string") {
      if (message === "ping") ws.send("pong");
      return;
    }
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (attachment?.mode !== "yjs") return;
    const doc = this.#loadEditDoc();
    if (!doc) return;
    const data = new Uint8Array(message);
    const { reply, relay } = handleMessage(doc, data, ws);
    if (reply) ws.send(reply);
    if (relay) for (const peer of this.ctx.getWebSockets("mode:yjs")) if (peer !== ws) this.#send(peer, data);
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    await this.#viewersChanged(attachment?.artifactId ?? "", ws);
    // Last editor gone: the alarm flushes the session after 60 s unless someone reconnects.
    if (attachment?.mode === "yjs" && this.#editorSockets(ws).length === 0) {
      await this.#alarmNoLaterThan(Date.now() + EDIT_IDLE_MS);
    }
    if (attachment?.mode === "yjs" && attachment.userId && attachment.userName) {
      const sameUserStillHere = this.#editorSockets(ws).some(
        (peer) => (peer.deserializeAttachment() as SocketAttachment | null)?.userId === attachment.userId,
      );
      const session = await this.ctx.storage.get<EditSessionInfo>("editSession");
      if (!sameUserStillHere && session?.editors.some((editor) => editor.id === attachment.userId)) {
        await this.ctx.storage.put("editSession", {
          ...session,
          editors: session.editors.filter((editor) => editor.id !== attachment.userId),
        });
        const [artifactRes] = await this.env.DB.batch([
          this.env.DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(attachment.artifactId),
        ]);
        const artifact = artifactRes?.results[0] as ArtifactRow | undefined;
        if (artifact) {
          await this.#recordEditActivity(
            artifact,
            { actorId: attachment.userId, actorName: attachment.userName },
            "edit_session_left",
          );
        }
        await this.broadcastEvent({
          type: "session_left",
          payload: { actorId: attachment.userId, actorName: attachment.userName },
        });
      }
    }
  }

  /** Opt-in Yjs edit mode (spec §4.4): hydrate Y.Doc from D1 and pin open anchors as relative positions. */
  async enterInteractiveEditMode(input: { artifactId: string; actorId: string; actorName: string }): Promise<{
    headSeq: number;
    editMode: "live_yjs";
  }> {
    return this.#serialized(async () => {
      const [artifactRes, threadRes] = await this.env.DB.batch([
        this.env.DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(input.artifactId),
        this.env.DB.prepare("SELECT * FROM comment_threads WHERE artifact_id = ? AND status = 'open'").bind(
          input.artifactId,
        ),
      ]);
      const artifact = artifactRes?.results[0] as ArtifactRow | undefined;
      if (!artifact) throw new Error("not_found");
      if (artifact.edit_mode === "live_yjs" && this.#loadEditDoc()) {
        const session = await this.ctx.storage.get<EditSessionInfo>("editSession");
        if (session && !session.editors.some((e) => e.id === input.actorId)) {
          session.editors.push({ id: input.actorId, name: input.actorName });
          await this.ctx.storage.put("editSession", session);
          await this.#recordEditActivity(artifact, input, "edit_session_joined");
          await this.broadcastEvent({
            type: "session_joined",
            payload: { headSeq: artifact.head_seq, actorId: input.actorId, actorName: input.actorName },
          });
        }
        return { headSeq: artifact.head_seq, editMode: "live_yjs" as const };
      }

      const markdown = await readContent(this.env, artifact);
      const doc = new Y.Doc();
      doc.getText(TEXT_NAME).insert(0, markdown);
      const now = Date.now();
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM ephemeral_yjs_updates");
        this.ctx.storage.sql.exec(
          "INSERT INTO ephemeral_yjs_updates (update_blob, created_at) VALUES (?, ?)",
          Y.encodeStateAsUpdate(doc),
          now,
        );
        this.ctx.storage.sql.exec(
          `INSERT INTO coord_meta (id, artifact_id, workspace_id, head_seq, edit_mode) VALUES (1, ?, ?, ?, 'live_yjs')
           ON CONFLICT (id) DO UPDATE SET edit_mode = 'live_yjs', head_seq = excluded.head_seq`,
          artifact.id,
          artifact.workspace_id,
          artifact.head_seq,
        );
      });
      this.#attachDoc(doc);

      const text = doc.getText(TEXT_NAME);
      const threads = (threadRes?.results ?? []) as CommentThreadRow[];
      await this.env.DB.batch([
        this.env.DB.prepare("UPDATE artifacts SET edit_mode = 'live_yjs' WHERE id = ?").bind(artifact.id),
        ...threads
          .filter((t) => t.anchor_kind === "range" && t.start_offset_utf16 !== null && t.end_offset_utf16 !== null)
          .map((t) => {
            const rel = relativeAnchor(text, t.start_offset_utf16 ?? 0, t.end_offset_utf16 ?? 0);
            return this.env.DB.prepare(
              "UPDATE comment_threads SET yjs_rel_start_b64 = ?, yjs_rel_end_b64 = ? WHERE id = ?",
            ).bind(rel.start, rel.end, t.id);
          }),
      ]);
      await this.ctx.storage.put<EditSessionInfo>("editSession", {
        startedSeq: artifact.head_seq,
        editors: [{ id: input.actorId, name: input.actorName }],
        agentPatches: 0,
      });
      await this.#alarmNoLaterThan(now + EDIT_IDLE_MS);
      await this.#recordEditActivity(artifact, input, "edit_session_started");
      await this.broadcastEvent({
        type: "edit_mode_changed",
        payload: { editMode: "live_yjs", headSeq: artifact.head_seq, actorName: input.actorName },
      });
      await this.broadcastEvent({
        type: "session_joined",
        payload: { headSeq: artifact.head_seq, actorId: input.actorId, actorName: input.actorName },
      });
      return { headSeq: artifact.head_seq, editMode: "live_yjs" as const };
    });
  }

  /** Writes one `edit_session_*` activity row for the per-document conversation (Boards 02/04). */
  async #recordEditActivity(
    artifact: ArtifactRow,
    input: { actorId: string; actorName: string },
    kind: "edit_session_started" | "edit_session_joined" | "edit_session_left",
  ): Promise<void> {
    const summary =
      kind === "edit_session_started"
        ? `${input.actorName} started editing “${artifact.title}”`
        : kind === "edit_session_joined"
          ? `${input.actorName} joined the edit session`
          : `${input.actorName} left the edit session`;
    await activityStatement(this.env.DB, {
      workspaceId: artifact.workspace_id,
      artifactId: artifact.id,
      seq: artifact.head_seq,
      actorType: "user",
      actorId: input.actorId,
      actorName: input.actorName,
      kind,
      summary,
    }).run();
  }

  /**
   * "Done editing": closes the caller's editor sockets; when no other editor remains, flushes Y.Text to D1
   * as one new head_seq and returns the artifact to stateless read/comment mode.
   */
  async flushInteractiveEditMode(
    input: { artifactId: string; actorId: string; actorName: string; force?: boolean },
    label?: string,
  ): Promise<{ headSeq: number; editMode: "readonly_comment" | "live_yjs" }> {
    return this.#serialized(async () => {
      for (const ws of this.ctx.getWebSockets(`user:${input.actorId}`)) {
        if ((ws.deserializeAttachment() as SocketAttachment | null)?.mode === "yjs") ws.close(1000, "done_editing");
      }
      const remaining = this.#editorSockets().filter(
        (ws) => (ws.deserializeAttachment() as SocketAttachment | null)?.userId !== input.actorId,
      );
      const meta = this.ctx.storage.sql
        .exec<{ head_seq: number }>("SELECT head_seq FROM coord_meta WHERE id = 1")
        .toArray()[0];
      if (remaining.length > 0 && !input.force) {
        return { headSeq: meta?.head_seq ?? 0, editMode: "live_yjs" as const };
      }
      return this.#flushEditSession(
        input.artifactId,
        { type: "user", id: input.actorId, name: input.actorName },
        label,
      );
    });
  }

  /**
   * One alarm serves two jobs: flushing an idle edit session (60 s after the last editor leaves or stops typing)
   * and tiering revision snapshots older than 7 days to R2 (spec §3.1, Phase 2).
   */
  override async alarm(): Promise<void> {
    await this.#serialized(async () => {
      let editDueAt: number | undefined;
      const meta = this.ctx.storage.sql
        .exec<{ artifact_id: string; edit_mode: string }>("SELECT artifact_id, edit_mode FROM coord_meta WHERE id = 1")
        .toArray()[0];
      if (meta?.edit_mode === "live_yjs") {
        const lastEdit = this.ctx.storage.sql
          .exec<{ at: number | null }>("SELECT MAX(created_at) AS at FROM ephemeral_yjs_updates")
          .toArray()[0]?.at;
        const idleFor = Date.now() - (lastEdit ?? 0);
        if (this.#editorSockets().length > 0 && idleFor < EDIT_IDLE_MS) {
          editDueAt = Date.now() + EDIT_IDLE_MS - idleFor;
        } else {
          const session = await this.ctx.storage.get<EditSessionInfo>("editSession");
          const editor = session?.editors.at(-1);
          await this.#flushEditSession(
            meta.artifact_id,
            editor
              ? { type: "user", id: editor.id, name: editor.name }
              : { type: "system", id: "system", name: "System" },
            "Edit session flushed after 60 s idle",
          );
        }
      }
      await this.#archive(Date.now() - archiveAfterMs(this.env));
      const archiveDueAt = this.#nextArchiveDueAt();
      const next = Math.min(editDueAt ?? Number.POSITIVE_INFINITY, archiveDueAt ?? Number.POSITIVE_INFINITY);
      if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
    });
  }

  /** Moves revision snapshots created at or before `cutoff` (never the head) to R2 (test/ops hook). */
  async archiveRevisions(cutoff: number = Date.now() - archiveAfterMs(this.env)): Promise<{ archived: number[] }> {
    return this.#serialized(() => this.#archive(cutoff));
  }

  async #archive(cutoff: number): Promise<{ archived: number[] }> {
    const meta = this.ctx.storage.sql
      .exec<{ artifact_id: string; workspace_id: string; head_seq: number }>(
        "SELECT artifact_id, workspace_id, head_seq FROM coord_meta WHERE id = 1",
      )
      .toArray()[0];
    if (!meta) return { archived: [] };
    const rows = this.ctx.storage.sql
      .exec<{ seq: number; markdown_snapshot: string; created_at: number }>(
        "SELECT seq, markdown_snapshot, created_at FROM revision_blobs WHERE seq < ? AND created_at <= ? ORDER BY seq LIMIT 50",
        meta.head_seq,
        cutoff,
      )
      .toArray();
    if (rows.length === 0) return { archived: [] };
    // R2 first, then the D1 index, then drop the DO copy: a crash in between only leaves a duplicate.
    for (const row of rows) {
      await this.env.ASSETS_BUCKET.put(
        revisionKey(meta.workspace_id, meta.artifact_id, row.seq),
        await gzip(row.markdown_snapshot),
        {
          httpMetadata: { contentType: "text/markdown; charset=utf-8", contentEncoding: "gzip" },
          customMetadata: { createdAt: String(row.created_at) },
        },
      );
    }
    await this.env.DB.batch(
      rows.map((row) =>
        this.env.DB.prepare(
          "UPDATE artifact_revisions SET storage_tier = 'r2', r2_object_key = ? WHERE artifact_id = ? AND seq = ?",
        ).bind(revisionKey(meta.workspace_id, meta.artifact_id, row.seq), meta.artifact_id, row.seq),
      ),
    );
    const seqs = rows.map((row) => row.seq);
    this.ctx.storage.sql.exec(`DELETE FROM revision_blobs WHERE seq IN (${seqs.map(() => "?").join(",")})`, ...seqs);
    return { archived: seqs };
  }

  #nextArchiveDueAt(): number | undefined {
    const oldest = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        "SELECT MIN(created_at) AS at FROM revision_blobs WHERE seq < (SELECT head_seq FROM coord_meta WHERE id = 1)",
      )
      .toArray()[0]?.at;
    return oldest ? oldest + archiveAfterMs(this.env) : undefined;
  }

  /** Schedules the alarm for `at` unless an earlier one is already pending. */
  async #alarmNoLaterThan(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }

  async #flushEditSession(
    artifactId: string,
    actor: CommitInput["actor"],
    label?: string,
  ): Promise<{ headSeq: number; editMode: "readonly_comment" }> {
    const doc = this.#loadEditDoc();
    const [artifactRes, threadRes] = await this.env.DB.batch([
      this.env.DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(artifactId),
      this.env.DB.prepare("SELECT * FROM comment_threads WHERE artifact_id = ?").bind(artifactId),
    ]);
    const artifact = artifactRes?.results[0] as ArtifactRow | undefined;
    if (!artifact) throw new Error("not_found");
    let headSeq = artifact.head_seq;
    let diffstats = { fromSeq: artifact.head_seq, added: 0, deleted: 0 };

    if (doc) {
      const before = await readContent(this.env, artifact);
      const after = doc.getText(TEXT_NAME).toString();
      if (after !== before) {
        const rows = (threadRes?.results ?? []) as CommentThreadRow[];
        const threads = rows.map((row) => {
          const thread = toEngineThread(row);
          if (row.status !== "open" || thread.document) return thread;
          const live =
            row.yjs_rel_start_b64 && row.yjs_rel_end_b64
              ? absoluteAnchor(doc, row.yjs_rel_start_b64, row.yjs_rel_end_b64)
              : null;
          const quote = row.quote_exact ?? "";
          const anchor =
            live && after.slice(live.start, live.end) === quote
              ? live
              : findQuote(after, quote, {
                  prefix: row.quote_prefix,
                  suffix: row.quote_suffix,
                  near: live?.start ?? row.start_offset_utf16 ?? undefined,
                });
          if (!anchor) return { ...thread, status: "orphaned" as const };
          const { prefix, suffix } = quoteContext(after, anchor.start, anchor.end);
          return {
            ...thread,
            start: anchor.start,
            end: anchor.end,
            quoteExact: after.slice(anchor.start, anchor.end),
            quotePrefix: prefix,
            quoteSuffix: suffix,
            sectionHeading: sectionHeadingAt(after, anchor.start),
          };
        });
        const commit = await this.#commitHead({
          artifact,
          before,
          after,
          actor,
          label: label ?? "Manual edit session",
          threads,
          resolvedIds: [],
          reopenedIds: [],
          replies: [],
          splices: [],
        });
        headSeq = commit.seq;
        diffstats = { fromSeq: commit.fromSeq, added: commit.added, deleted: commit.deleted };
      }
    }

    await this.env.DB.batch([
      this.env.DB.prepare("UPDATE artifacts SET edit_mode = 'readonly_comment' WHERE id = ?").bind(artifactId),
      this.env.DB.prepare(
        "UPDATE comment_threads SET yjs_rel_start_b64 = NULL, yjs_rel_end_b64 = NULL WHERE artifact_id = ?",
      ).bind(artifactId),
      activityStatement(this.env.DB, {
        workspaceId: artifact.workspace_id,
        artifactId: artifact.id,
        seq: headSeq,
        actorType: actor.type,
        actorId: actor.id,
        actorName: actor.name,
        kind: "edit_session_flushed",
        summary: `${actor.name} finished editing “${artifact.title}” at seq ${headSeq}`,
        payload: { ...diffstats, label: label ?? "Manual edit session" },
      }),
    ]);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM ephemeral_yjs_updates");
      this.ctx.storage.sql.exec(
        "UPDATE coord_meta SET edit_mode = 'readonly_comment', head_seq = ?, active_yjs_editors = 0 WHERE id = 1",
        headSeq,
      );
    });
    this.#editDoc?.destroy();
    this.#editDoc = null;
    await this.ctx.storage.delete("editSession");
    await this.ctx.storage.deleteAlarm();
    const archiveDueAt = this.#nextArchiveDueAt();
    if (archiveDueAt) await this.ctx.storage.setAlarm(archiveDueAt);
    for (const ws of this.#editorSockets()) ws.close(1000, "edit_session_closed");
    await this.broadcastEvent({
      type: "edit_mode_changed",
      payload: { editMode: "readonly_comment", headSeq, actorName: actor.name },
    });
    if (headSeq !== artifact.head_seq) {
      await this.broadcastEvent({
        type: "artifact_updated",
        payload: {
          headSeq,
          fromSeq: diffstats.fromSeq,
          added: diffstats.added,
          deleted: diffstats.deleted,
          actorName: actor.name,
          actorType: actor.type,
          summaryLabel: label ?? "Manual edit session",
          resolvedThreadIds: [],
        },
      });
    }
    return { headSeq, editMode: "readonly_comment" as const };
  }

  /** Agent PATCH during a live session merges straight into Y.Text; D1 catches up when the session flushes. */
  async #applyPatchToEditSession(
    artifact: ArtifactRow,
    rows: CommentThreadRow[],
    payload: AgentPatchPayload,
  ): Promise<AgentPatchResult> {
    const doc = this.#loadEditDoc();
    if (!doc) throw new Error("edit_session_missing");
    const text = doc.getText(TEXT_NAME);
    const before = text.toString();
    const threads = rows.map((row) => {
      const live =
        row.status === "open" && row.yjs_rel_start_b64 && row.yjs_rel_end_b64
          ? absoluteAnchor(doc, row.yjs_rel_start_b64, row.yjs_rel_end_b64)
          : null;
      return live ? { ...toEngineThread(row), ...live } : toEngineThread(row);
    });
    const actions = payload.commentActions ?? [];
    const resolvingIds = new Set(actions.filter((a) => a.resolve === true).map((a) => a.threadId));
    // Everything that changed since the agent's baseSeq — other agents and the humans typing — is foreign.
    const base = payload.baseSeq <= artifact.head_seq ? await this.getRevisionPayload(payload.baseSeq) : null;
    const foreignChanges = base ? changedRanges(base.markdownSnapshot, before) : [{ start: 0, end: before.length }];
    let result: ReturnType<typeof applyOperations>;
    try {
      result = applyOperations(before, payload.operations, threads, { resolvingIds, foreignChanges });
    } catch (err) {
      if (!(err instanceof PatchError)) throw err;
      if (err.code === "conflict") {
        return {
          success: false,
          headSeq: artifact.head_seq,
          appliedOps: 0,
          resolvedThreadIds: [],
          conflict: {
            expectedBaseSeq: payload.baseSeq,
            actualHeadSeq: artifact.head_seq,
            currentMarkdown: before,
            reason: toJson(err.details),
          },
        };
      }
      return {
        success: false,
        headSeq: artifact.head_seq,
        appliedOps: 0,
        resolvedThreadIds: [],
        error: { code: err.code, details: toJson(err.details) },
      };
    }
    doc.transact(() => {
      for (const splice of result.splices) spliceText(text, splice.start, splice.end, splice.text);
    }, "agent");

    const now = Date.now();
    const resolvedIds = [...resolvingIds].filter((id) => rows.find((r) => r.id === id)?.status === "open");
    const authorType: AuthorType = payload.actorType;
    await this.env.DB.batch([
      ...resolvedIds.map((id) =>
        this.env.DB.prepare(
          `UPDATE comment_threads SET status = 'resolved', resolved_by = ?, resolved_in_seq = ?, resolved_at = ?,
             updated_at = ? WHERE id = ?`,
        ).bind(payload.actorId, artifact.head_seq + 1, now, now, id),
      ),
      ...actions
        .filter((a) => a.replyMarkdown)
        .map((a) =>
          this.env.DB.prepare(
            `INSERT INTO comment_messages (id, thread_id, artifact_id, author_type, author_id, author_name,
               body_markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            uuidv7(now),
            a.threadId,
            artifact.id,
            authorType,
            payload.actorId,
            payload.actorName,
            a.replyMarkdown ?? "",
            now,
            now,
          ),
        ),
      this.env.DB.prepare(
        `UPDATE artifacts SET open_comment_count =
           (SELECT COUNT(*) FROM comment_threads WHERE artifact_id = ?1 AND status = 'open') WHERE id = ?1`,
      ).bind(artifact.id),
      activityStatement(this.env.DB, {
        workspaceId: artifact.workspace_id,
        artifactId: artifact.id,
        seq: artifact.head_seq,
        actorType: payload.actorType,
        actorId: payload.actorId,
        actorName: payload.actorName,
        kind: "artifact_patched",
        summary: `${payload.actorName} merged a patch into the live edit session of “${artifact.title}”`,
        payload: { mergedIntoEditSession: true, resolvedThreadIds: resolvedIds },
        createdAt: now,
      }),
    ]);
    const session = await this.ctx.storage.get<EditSessionInfo>("editSession");
    if (session) await this.ctx.storage.put("editSession", { ...session, agentPatches: session.agentPatches + 1 });
    const stats = lineDiffStats(before, result.markdown);
    const lastSplice = result.splices.at(-1);
    const heading = lastSplice ? sectionHeadingAt(result.markdown, lastSplice.start) : null;
    await this.broadcastEvent({
      type: "session_agent_merged",
      payload: {
        fromSeq: artifact.head_seq,
        added: stats.added,
        deleted: stats.deleted,
        actorName: payload.actorName,
        summaryLabel: payload.summaryLabel ?? null,
        heading,
        resolvedThreadIds: resolvedIds,
      },
    });
    return {
      success: true,
      headSeq: artifact.head_seq,
      appliedOps: payload.operations.length,
      resolvedThreadIds: resolvedIds,
      mergedIntoEditSession: true,
    };
  }

  #editDoc: Y.Doc | null = null;

  /** Returns the live Y.Doc, rebuilding it from `ephemeral_yjs_updates` after hibernation/eviction. */
  #loadEditDoc(): Y.Doc | null {
    if (this.#editDoc) return this.#editDoc;
    const meta = this.ctx.storage.sql
      .exec<{ edit_mode: string }>("SELECT edit_mode FROM coord_meta WHERE id = 1")
      .toArray()[0];
    if (meta?.edit_mode !== "live_yjs") return null;
    const updates = this.ctx.storage.sql
      .exec<{ update_blob: ArrayBuffer }>("SELECT update_blob FROM ephemeral_yjs_updates ORDER BY id")
      .toArray();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.mergeUpdates(updates.map((u) => new Uint8Array(u.update_blob))), "load");
    this.#attachDoc(doc);
    return doc;
  }

  #attachDoc(doc: Y.Doc): void {
    this.#editDoc = doc;
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "load") return;
      this.ctx.storage.sql.exec(
        "INSERT INTO ephemeral_yjs_updates (update_blob, created_at) VALUES (?, ?)",
        update,
        Date.now(),
      );
      const message = updateMessage(update);
      for (const ws of this.#editorSockets()) if (ws !== origin) this.#send(ws, message);
    });
  }

  #editorSockets(exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets("mode:yjs").filter((ws) => ws !== exclude && ws.readyState === WebSocket.OPEN);
  }

  #send(ws: WebSocket, data: string | Uint8Array): void {
    try {
      ws.send(data);
    } catch {
      // Closed socket.
    }
  }

  async broadcastEvent(event: LiveEvent): Promise<{ deliveredCount: number }> {
    const message = JSON.stringify(event);
    let deliveredCount = 0;
    // Comments and member names never reach anonymous public viewers.
    const publicSafe = ["artifact_updated", "session_agent_merged", "edit_mode_changed"].includes(event.type);
    for (const ws of this.ctx.getWebSockets(publicSafe ? undefined : "access:member")) {
      try {
        ws.send(message);
        deliveredCount += 1;
      } catch {
        // Closed socket; the runtime reconciles hibernated sockets.
      }
    }
    return { deliveredCount };
  }

  /** Reads a revision snapshot from DO SQLite, or from R2 once it has been archived (spec §3.1 Phase 2). */
  async getRevisionPayload(seq: number): Promise<{
    seq: number;
    markdownSnapshot: string;
    unifiedDiff: string;
    createdAt: number;
  } | null> {
    const row = this.ctx.storage.sql
      .exec<{ seq: number; markdown_snapshot: string; unified_diff: string; created_at: number }>(
        "SELECT seq, markdown_snapshot, unified_diff, created_at FROM revision_blobs WHERE seq = ?",
        seq,
      )
      .toArray()[0];
    if (row) {
      return {
        seq: row.seq,
        markdownSnapshot: row.markdown_snapshot,
        unifiedDiff: row.unified_diff,
        createdAt: row.created_at,
      };
    }
    const archived = await this.#archivedSnapshot(seq);
    if (!archived) return null;
    const previous = seq > 1 ? await this.#snapshot(seq - 1) : "";
    return {
      seq,
      markdownSnapshot: archived.markdown,
      unifiedDiff: unifiedDiff(seq - 1, seq, previous ?? "", archived.markdown),
      createdAt: archived.createdAt,
    };
  }

  async #snapshot(seq: number): Promise<string | null> {
    const row = this.ctx.storage.sql
      .exec<{ markdown_snapshot: string }>("SELECT markdown_snapshot FROM revision_blobs WHERE seq = ?", seq)
      .toArray()[0];
    return row ? row.markdown_snapshot : ((await this.#archivedSnapshot(seq))?.markdown ?? null);
  }

  async #archivedSnapshot(seq: number): Promise<{ markdown: string; createdAt: number } | null> {
    const meta = this.ctx.storage.sql
      .exec<{ artifact_id: string; workspace_id: string }>(
        "SELECT artifact_id, workspace_id FROM coord_meta WHERE id = 1",
      )
      .toArray()[0];
    if (!meta) return null;
    const object = await this.env.ASSETS_BUCKET.get(revisionKey(meta.workspace_id, meta.artifact_id, seq));
    if (!object) return null;
    return { markdown: await gunzip(object.body), createdAt: Number(object.customMetadata?.createdAt ?? 0) };
  }

  /**
   * "Restore as seq N" (UI 03). The spec defines no operation for it, so it reuses the agent-patch pipeline:
   * the snapshot becomes a new head (never rewriting history), applied as minimal line splices so anchors on
   * unchanged text survive, with one head_seq bump and a normal revision + live push.
   */
  async restoreRevision(input: { artifactId: string; seq: number; actor: ActorRef }): Promise<AgentPatchResult> {
    return this.#serialized(async () => {
      const [artifactRes, threadRes] = await this.env.DB.batch([
        this.env.DB.prepare("SELECT * FROM artifacts WHERE id = ? AND deleted_at IS NULL").bind(input.artifactId),
        this.env.DB.prepare("SELECT * FROM comment_threads WHERE artifact_id = ?").bind(input.artifactId),
      ]);
      const artifact = artifactRes?.results[0] as ArtifactRow | undefined;
      const failure = (code: string): AgentPatchResult => ({
        success: false,
        headSeq: artifact?.head_seq ?? 0,
        appliedOps: 0,
        resolvedThreadIds: [],
        error: { code, details: { seq: input.seq } },
      });
      if (!artifact) return failure("not_found");
      if (artifact.edit_mode === "live_yjs") return failure("edit_in_progress");
      if (input.seq < 1 || input.seq >= artifact.head_seq) return failure("invalid_seq");
      const target = await this.#snapshot(input.seq);
      if (target === null) return failure("revision_not_found");
      const before = await readContent(this.env, artifact);
      const result = applyDiff(before, target, ((threadRes?.results ?? []) as CommentThreadRow[]).map(toEngineThread));
      const label = `Restored seq ${input.seq}`;
      const commit = await this.#commitHead({
        artifact,
        before,
        after: result.markdown,
        actor: input.actor,
        label,
        threads: result.threads,
        resolvedIds: [],
        reopenedIds: [],
        replies: [],
        splices: result.splices,
      });
      await this.broadcastEvent({
        type: "artifact_updated",
        payload: {
          headSeq: commit.seq,
          fromSeq: commit.fromSeq,
          added: commit.added,
          deleted: commit.deleted,
          actorName: input.actor.name,
          actorType: input.actor.type,
          summaryLabel: label,
          resolvedThreadIds: [],
          orphanedThreadIds: result.orphanedThreadIds,
        },
      });
      return {
        success: true,
        headSeq: commit.seq,
        appliedOps: result.splices.length,
        resolvedThreadIds: [],
        orphanedThreadIds: result.orphanedThreadIds,
      };
    });
  }

  /** Closes sockets with a tag immediately, e.g. `access:public` when an artifact is made private. */
  async revokeConnections(filterTag: string): Promise<{ closedCount: number }> {
    let closedCount = 0;
    for (const ws of this.ctx.getWebSockets(filterTag)) {
      try {
        ws.close(1008, "access_revoked");
        closedCount += 1;
      } catch {
        // Already closed.
      }
    }
    return { closedCount };
  }

  #openSockets(exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws !== exclude && ws.readyState === WebSocket.OPEN);
  }

  /**
   * Broadcasts presence and mirrors "anyone watching?" into D1 `live_viewers` on 0 <-> 1 transitions only,
   * so the stateless comment path can skip waking this DO when nobody is connected.
   */
  async #viewersChanged(artifactId: string, closing?: WebSocket): Promise<void> {
    const open = this.#openSockets(closing);
    const people = [
      ...new Set(
        open
          .map((ws) => ws.deserializeAttachment() as SocketAttachment | null)
          .map((a) => a?.userName)
          .filter((name): name is string => !!name),
      ),
    ];
    const editors = [
      ...new Set(
        open
          .map((ws) => ws.deserializeAttachment() as SocketAttachment | null)
          .filter((a) => a?.mode === "yjs")
          .map((a) => a?.userName ?? "Someone"),
      ),
    ];
    const presence = JSON.stringify({
      type: "presence",
      payload: { viewers: open.length, people, editors },
    } satisfies LiveEvent);
    const anonymousPresence = JSON.stringify({
      type: "presence",
      payload: { viewers: open.length },
    } satisfies LiveEvent);
    for (const ws of open) {
      try {
        const member = (ws.deserializeAttachment() as SocketAttachment | null)?.access === "member";
        ws.send(member ? presence : anonymousPresence);
      } catch {
        // Ignore.
      }
    }
    if (!artifactId || open.length > 1) return;
    await this.env.DB.prepare("UPDATE artifacts SET live_viewers = ? WHERE id = ? AND live_viewers != ?")
      .bind(open.length, artifactId, open.length)
      .run();
  }
}
