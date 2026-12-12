import type { ArtifactCoordinator } from "./coordinator";

export interface Env {
  DB: D1Database;
  ASSETS_BUCKET: R2Bucket;
  ARTIFACT_COORDINATOR: DurableObjectNamespace<ArtifactCoordinator>;
  /** HS256 secret for local JWT session cookies (`.dev.vars` locally, `wrangler secret` in production). */
  JWT_SECRET?: string;
  ALLOWED_ORIGIN?: string;
  /** Optional override of the 7-day revision archival age (seconds). */
  REVISION_ARCHIVE_AFTER_SECONDS?: string;
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "ArtifactCoordinator";
    }
  }
}

export type Role = "owner" | "editor" | "commenter" | "viewer";
export type EditMode = "readonly_comment" | "live_yjs";
export type ThreadStatus = "open" | "resolved" | "orphaned";
export type AnchorKind = "range" | "document";
export type AuthorType = "user" | "agent";
export type ActivityKind =
  | "artifact_created"
  | "artifact_patched"
  | "comment_created"
  | "comment_replied"
  | "comment_resolved"
  | "comment_reopened"
  | "comment_answered"
  | "review_requested"
  | "review_resolved"
  | "share_changed"
  | "edit_session_started"
  | "edit_session_joined"
  | "edit_session_left"
  | "edit_session_flushed";

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
}

export interface WorkspaceRow {
  id: string;
  slug: string;
  name: string;
  owner_id: string;
  created_at: number;
}

export interface ArtifactRow {
  id: string;
  workspace_id: string;
  title: string;
  slug: string;
  head_seq: number;
  edit_mode: EditMode;
  content_storage: "d1_inline" | "r2_overflow";
  content_markdown: string;
  r2_overflow_key: string | null;
  content_sha256: string;
  byte_size: number;
  open_comment_count: number;
  is_public: number;
  public_slug: string | null;
  live_viewers: number;
  folder_id: string | null;
  created_by: string;
  created_by_type: AuthorType;
  created_by_name: string | null;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface CommentThreadRow {
  id: string;
  artifact_id: string;
  workspace_id: string;
  status: ThreadStatus;
  anchor_seq: number;
  anchor_kind: AnchorKind;
  start_offset_utf16: number | null;
  end_offset_utf16: number | null;
  section_heading: string | null;
  quote_exact: string | null;
  quote_prefix: string;
  quote_suffix: string;
  mentions_json: string | null;
  yjs_rel_start_b64: string | null;
  yjs_rel_end_b64: string | null;
  resolved_by: string | null;
  resolved_in_seq: number | null;
  resolved_at: number | null;
  created_by: string;
  created_by_name: string;
  created_at: number;
  updated_at: number;
}

export interface CommentMessageRow {
  id: string;
  thread_id: string;
  artifact_id: string;
  author_type: AuthorType;
  author_id: string;
  author_name: string;
  body_markdown: string;
  choices_json: string | null;
  answered_choice: string | null;
  created_at: number;
  updated_at: number;
}

export interface FolderRow {
  id: string;
  workspace_id: string;
  name: string;
  color: string | null;
  position: number;
  created_at: number;
  updated_at: number;
}

export interface ReviewRequestRow {
  id: string;
  artifact_id: string;
  workspace_id: string;
  requested_by: string;
  requested_of: string;
  status: "pending" | "resolved" | "dismissed";
  created_at: number;
  resolved_at: number | null;
}

export interface ActivityEventRow {
  id: string;
  workspace_id: string;
  artifact_id: string | null;
  seq: number | null;
  actor_type: "user" | "agent" | "system";
  actor_id: string;
  actor_name: string;
  kind: ActivityKind;
  summary: string;
  payload_json: string;
  created_at: number;
}

export interface RevisionRow {
  id: string;
  seq: number;
  parent_seq: number;
  label: string | null;
  author_type: "user" | "agent" | "system";
  author_id: string;
  author_name: string;
  resolved_thread_ids_json: string;
  storage_tier: "do_sqlite" | "r2";
  byte_size: number;
  content_sha256: string;
  lines_added: number;
  lines_deleted: number;
  created_at: number;
}
