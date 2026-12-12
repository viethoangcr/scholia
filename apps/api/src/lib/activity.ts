import type { ActivityKind, AuthorType } from "../env";
import { uuidv7 } from "./ids";

export interface ActivityInput {
  workspaceId: string;
  artifactId?: string | null;
  seq?: number | null;
  actorType: AuthorType | "system";
  actorId: string;
  actorName: string;
  kind: ActivityKind;
  summary: string;
  payload?: Record<string, unknown>;
  createdAt?: number;
}

/** One `activity_events` insert, ready to join a D1 batch (spec §3.2). */
export function activityStatement(db: D1Database, input: ActivityInput): D1PreparedStatement {
  const now = input.createdAt ?? Date.now();
  return db
    .prepare(
      `INSERT INTO activity_events (id, workspace_id, artifact_id, seq, actor_type, actor_id, actor_name, kind,
         summary, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuidv7(now),
      input.workspaceId,
      input.artifactId ?? null,
      input.seq ?? null,
      input.actorType,
      input.actorId,
      input.actorName,
      input.kind,
      input.summary,
      JSON.stringify(input.payload ?? {}),
      now,
    );
}

export function recordActivity(db: D1Database, input: ActivityInput): Promise<D1Result> {
  return activityStatement(db, input).run();
}

const EDIT_SESSION_KINDS = new Set<ActivityKind>([
  "edit_session_started",
  "edit_session_joined",
  "edit_session_left",
  "edit_session_flushed",
]);

/**
 * Names currently in a live edit session, folded from the session activity log.
 * `artifactIds` should only contain rows whose `edit_mode = 'live_yjs'`.
 */
export async function activeEditorsByArtifact(db: D1Database, artifactIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (artifactIds.length === 0) return out;
  const placeholders = artifactIds.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT artifact_id, kind, actor_name FROM activity_events
       WHERE artifact_id IN (${placeholders}) AND kind IN (${[...EDIT_SESSION_KINDS].map(() => "?").join(",")})
       ORDER BY created_at ASC, id ASC`,
    )
    .bind(...artifactIds, ...EDIT_SESSION_KINDS)
    .all<{ artifact_id: string; kind: ActivityKind; actor_name: string }>();
  for (const row of results) {
    const editors = out.get(row.artifact_id) ?? [];
    if (row.kind === "edit_session_started") out.set(row.artifact_id, [row.actor_name]);
    else if (row.kind === "edit_session_flushed") out.set(row.artifact_id, []);
    else if (row.kind === "edit_session_joined" && !editors.includes(row.actor_name)) {
      editors.push(row.actor_name);
      out.set(row.artifact_id, editors);
    } else if (row.kind === "edit_session_left")
      out.set(
        row.artifact_id,
        editors.filter((n) => n !== row.actor_name),
      );
  }
  return out;
}
