import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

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

export interface AgentPatchOperation {
  /** Replace a comment's anchored text, a section, or a search match. */
  type: "replace_comment" | "replace_section" | "replace_text" | "append";
  targetCommentId?: string;
  targetHeading?: string;
  find?: string;
  content: string;
}

export interface AgentCommentAction {
  threadId: string;
  action: "reply" | "resolve" | "reopen";
  bodyMarkdown?: string;
}

export interface AgentPatchPayload {
  workspaceId: string;
  artifactId: string;
  baseSeq: number;
  summaryLabel: string;
  authorId: string;
  authorName: string;
  operations: AgentPatchOperation[];
  commentActions?: AgentCommentAction[];
}

export interface LiveEvent {
  type: "artifact_patched" | "comment_created" | "comment_replied" | "comment_resolved" | "agent_status";
  payload: unknown;
}

export class ArtifactCoordinator extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(SCHEMA);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** Hibernatable WebSocket listener for live agent/comment push events. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ error: "expected_websocket_upgrade" }, { status: 426 });
    }

    const isPublic = new URL(request.url).searchParams.get("access") === "public";
    const tags = isPublic ? ["access:public"] : ["access:member"];

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], tags);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") ws.send("pong");
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    ws.close(code, reason);
  }

  async broadcastEvent(event: LiveEvent): Promise<{ deliveredCount: number }> {
    const message = JSON.stringify(event);
    let deliveredCount = 0;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
        deliveredCount += 1;
      } catch {
        // Closed socket; hibernation state will be reconciled by the runtime.
      }
    }
    return { deliveredCount };
  }

  /**
   * TODO(Milestone 2): serialize concurrent agent patches, apply UTF-16 diffs,
   * shift comment offsets, write D1 + revision_blobs, broadcast `artifact_patched`.
   * See docs/specs/artifact-service-agent-native-spec.md §4.3.
   */
  async applyAgentPatch(_payload: AgentPatchPayload): Promise<never> {
    throw new Error("applyAgentPatch is not implemented yet (Milestone 2)");
  }

  /** TODO(Milestone 4): hydrate a Y.Doc from D1 content_markdown for manual editing. */
  async enterInteractiveEditMode(_actorId: string): Promise<never> {
    throw new Error("enterInteractiveEditMode is not implemented yet (Milestone 4)");
  }

  /** TODO(Milestone 4): flush the active Y.Text back to D1 and increment head_seq. */
  async flushInteractiveEditMode(_actorId: string, _label?: string): Promise<never> {
    throw new Error("flushInteractiveEditMode is not implemented yet (Milestone 4)");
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

  /** Closes public viewer sockets immediately when an artifact is made private. */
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
}
