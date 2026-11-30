import { DurableObject } from "cloudflare:workers";
import { createTwoFilesPatch } from "diff";
import * as Y from "yjs";
import { readContent, storeContent } from "./content";
import type { ArtifactRow, AuthorType, CommentThreadRow, Env } from "./env";
import { uuidv7 } from "./lib/ids";
import { findQuote, quoteContext, type Range, type Splice, sectionHeadingAt } from "./lib/markdown";
import {
  type AgentCommentAction,
  type AgentPatchOperation,
  applyOperations,
  changedRanges,
  type EngineThread,
  mapRangeThroughSplices,
  PatchError,
} from "./lib/patch";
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
  actor: ActorRef;
}

export interface LiveEvent {
  type:
    | "artifact_patched"
    | "comment_created"
    | "comment_replied"
    | "comment_resolved"
    | "comment_reopened"
    | "agent_status"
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

function toEngineThread(row: CommentThreadRow): EngineThread {
  return {
    id: row.id,
    status: row.status,
    start: row.start_offset_utf16,
    end: row.end_offset_utf16,
    quoteExact: row.quote_exact,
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

      await this.broadcastEvent({
        type: "agent_status",
        payload: {
          state: "patching",
          actorName: payload.actorName,
          headingPaths: payload.operations.map((op) => op.headingPath ?? null),
        },
      });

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
      const headSeq = await this.#commitHead({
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
        type: "artifact_patched",
        payload: {
          headSeq,
          actorName: payload.actorName,
          summaryLabel: payload.summaryLabel ?? null,
          resolvedThreadIds: resolvedIds,
          orphanedThreadIds: result.orphanedThreadIds,
        },
      });
      return {
        success: true,
        headSeq,
        appliedOps: payload.operations.length,
        resolvedThreadIds: resolvedIds,
        orphanedThreadIds: result.orphanedThreadIds,
      };
    });
  }

  /** Persists a new head: DO revision snapshot first, then one atomic D1 batch. Returns the new seq. */
  async #commitHead(input: CommitInput): Promise<number> {
    const { artifact } = input;
    const now = Date.now();
    const prevSeq = artifact.head_seq;
    const nextSeq = prevSeq + 1;
    const revisionId = uuidv7(now);
    const stored = await storeContent(this.env, artifact.workspace_id, artifact.id, nextSeq, input.after);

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
             author_name, resolved_thread_ids_json, byte_size, content_sha256, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    );
    const [head] = await db.batch(statements);
    if (!head?.meta.changes) throw new Error(`head_seq moved underneath coordinator for ${artifact.id}`);

    // The previous overflow body is no longer referenced by the committed head.
    if (artifact.r2_overflow_key && artifact.r2_overflow_key !== stored.r2_overflow_key) {
      await this.env.ASSETS_BUCKET.delete(artifact.r2_overflow_key);
    }
    await this.#rebaseLateComments(artifact.id, prevSeq, nextSeq, input.splices, input.after);
    return nextSeq;
  }

  /** Comments inserted against prevSeq while this commit was in flight get shifted through the same splices. */
  async #rebaseLateComments(artifactId: string, prevSeq: number, nextSeq: number, splices: Splice[], markdown: string) {
    const { results } = await this.env.DB.prepare(
      "SELECT * FROM comment_threads WHERE artifact_id = ? AND status = 'open' AND anchor_seq = ?",
    )
      .bind(artifactId, prevSeq)
      .all<CommentThreadRow>();
    if (results.length === 0) return;
    const now = Date.now();
    await this.env.DB.batch(
      results.map((row) => {
        const mapped = mapRangeThroughSplices({ start: row.start_offset_utf16, end: row.end_offset_utf16 }, splices);
        // Trust the mapped range only if it still covers the quote (flushes have no splice list).
        const match =
          mapped && markdown.slice(mapped.start, mapped.end) === row.quote_exact
            ? mapped
            : findQuote(markdown, row.quote_exact, {
                prefix: row.quote_prefix,
                suffix: row.quote_suffix,
                near: mapped?.start ?? row.start_offset_utf16,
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
      created_by: input.actor.id,
      updated_by: input.actor.id,
      created_at: now,
      updated_at: now,
    };
    await this.env.DB.batch([
      this.env.DB.prepare(
        `INSERT INTO artifacts (id, workspace_id, title, slug, head_seq, content_storage, content_markdown,
           r2_overflow_key, content_sha256, byte_size, is_public, public_slug, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        row.created_by,
        row.updated_by,
        now,
        now,
      ),
      this.env.DB.prepare(
        `INSERT INTO artifact_revisions (id, artifact_id, workspace_id, seq, parent_seq, label, author_type, author_id,
           author_name, byte_size, content_sha256, created_at)
         VALUES (?, ?, ?, 1, 0, 'Created', ?, ?, ?, ?, ?, ?)`,
      ).bind(
        revisionId,
        row.id,
        row.workspace_id,
        input.actor.type,
        input.actor.id,
        input.actor.name,
        row.byte_size,
        row.content_sha256,
        now,
      ),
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
      await this.ctx.storage.setAlarm(Date.now() + EDIT_IDLE_MS);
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
        ...threads.map((t) => {
          const rel = relativeAnchor(text, t.start_offset_utf16, t.end_offset_utf16);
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
      await this.ctx.storage.setAlarm(now + EDIT_IDLE_MS);
      await this.broadcastEvent({
        type: "edit_mode_changed",
        payload: { editMode: "live_yjs", headSeq: artifact.head_seq, actorName: input.actorName },
      });
      return { headSeq: artifact.head_seq, editMode: "live_yjs" as const };
    });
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

  /** 60 s after the last editor leaves (or after 60 s without edits) the session flushes on its own. */
  override async alarm(): Promise<void> {
    await this.#serialized(async () => {
      const meta = this.ctx.storage.sql
        .exec<{ artifact_id: string; edit_mode: string }>("SELECT artifact_id, edit_mode FROM coord_meta WHERE id = 1")
        .toArray()[0];
      if (meta?.edit_mode !== "live_yjs") return;
      const lastEdit = this.ctx.storage.sql
        .exec<{ at: number | null }>("SELECT MAX(created_at) AS at FROM ephemeral_yjs_updates")
        .toArray()[0]?.at;
      const idleFor = Date.now() - (lastEdit ?? 0);
      if (this.#editorSockets().length > 0 && idleFor < EDIT_IDLE_MS) {
        await this.ctx.storage.setAlarm(Date.now() + EDIT_IDLE_MS - idleFor);
        return;
      }
      const session = await this.ctx.storage.get<EditSessionInfo>("editSession");
      const editor = session?.editors.at(-1);
      await this.#flushEditSession(
        meta.artifact_id,
        editor ? { type: "user", id: editor.id, name: editor.name } : { type: "system", id: "system", name: "System" },
        "Edit session flushed after 60 s idle",
      );
    });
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

    if (doc) {
      const before = await readContent(this.env, artifact);
      const after = doc.getText(TEXT_NAME).toString();
      if (after !== before) {
        const rows = (threadRes?.results ?? []) as CommentThreadRow[];
        const threads = rows.map((row) => {
          const thread = toEngineThread(row);
          if (row.status !== "open") return thread;
          const live =
            row.yjs_rel_start_b64 && row.yjs_rel_end_b64
              ? absoluteAnchor(doc, row.yjs_rel_start_b64, row.yjs_rel_end_b64)
              : null;
          const anchor =
            live && after.slice(live.start, live.end) === row.quote_exact
              ? live
              : findQuote(after, row.quote_exact, {
                  prefix: row.quote_prefix,
                  suffix: row.quote_suffix,
                  near: live?.start ?? row.start_offset_utf16,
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
        headSeq = await this.#commitHead({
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
      }
    }

    await this.env.DB.batch([
      this.env.DB.prepare("UPDATE artifacts SET edit_mode = 'readonly_comment' WHERE id = ?").bind(artifactId),
      this.env.DB.prepare(
        "UPDATE comment_threads SET yjs_rel_start_b64 = NULL, yjs_rel_end_b64 = NULL WHERE artifact_id = ?",
      ).bind(artifactId),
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
    for (const ws of this.#editorSockets()) ws.close(1000, "edit_session_closed");
    await this.broadcastEvent({
      type: "edit_mode_changed",
      payload: { editMode: "readonly_comment", headSeq, actorName: actor.name },
    });
    if (headSeq !== artifact.head_seq) {
      await this.broadcastEvent({
        type: "artifact_patched",
        payload: {
          headSeq,
          actorName: actor.name,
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
    ]);
    const session = await this.ctx.storage.get<EditSessionInfo>("editSession");
    if (session) await this.ctx.storage.put("editSession", { ...session, agentPatches: session.agentPatches + 1 });
    await this.broadcastEvent({
      type: "agent_status",
      payload: {
        state: "merged_into_edit_session",
        actorName: payload.actorName,
        summaryLabel: payload.summaryLabel ?? null,
        headingPaths: payload.operations.map((op) => op.headingPath ?? null),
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
    const publicSafe = ["artifact_patched", "agent_status", "edit_mode_changed"].includes(event.type);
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

  /** Reads a historical revision snapshot from DO SQLite. */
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

    return row
      ? {
          seq: row.seq,
          markdownSnapshot: row.markdown_snapshot,
          unifiedDiff: row.unified_diff,
          createdAt: row.created_at,
        }
      : null;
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
