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
export type AuthorType = "user" | "agent";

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
  created_by: string;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface CommentThreadRow {
  id: string;
  artifact_id: string;
  workspace_id: string;
  status: ThreadStatus;
  anchor_seq: number;
  start_offset_utf16: number;
  end_offset_utf16: number;
  section_heading: string | null;
  quote_exact: string;
  quote_prefix: string;
  quote_suffix: string;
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
  created_at: number;
  updated_at: number;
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
  created_at: number;
}
