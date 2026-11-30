import { DurableObject } from "cloudflare:workers";
import { createTwoFilesPatch } from "diff";
import { storeContent } from "./content";
import type { ArtifactRow, AuthorType, Env } from "./env";
import { uuidv7 } from "./lib/ids";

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

export function unifiedDiff(oldSeq: number, newSeq: number, before: string, after: string): string {
  return createTwoFilesPatch(`seq-${oldSeq}.md`, `seq-${newSeq}.md`, before, after, undefined, undefined, {
    context: 3,
  });
}

export class ArtifactCoordinator extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(SCHEMA);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** Creates the artifact at seq 1: D1 canonical row + index, and the DO revision snapshot. */
  async createArtifact(input: CreateArtifactInput): Promise<ArtifactRow> {
    const now = Date.now();
    const stored = await storeContent(this.env, input.workspaceId, input.id, input.contentMarkdown);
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
    await this.#viewersChanged(attachment.artifactId);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") ws.send("pong");
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    await this.#viewersChanged(attachment?.artifactId ?? "", ws);
  }

  async broadcastEvent(event: LiveEvent): Promise<{ deliveredCount: number }> {
    const message = JSON.stringify(event);
    let deliveredCount = 0;
    for (const ws of this.ctx.getWebSockets()) {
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
    const presence = JSON.stringify({ type: "presence", payload: { viewers: open.length } } satisfies LiveEvent);
    for (const ws of open) {
      try {
        ws.send(presence);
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
