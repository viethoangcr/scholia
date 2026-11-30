import type { ArtifactCoordinator } from "./coordinator";

export interface Env {
  DB: D1Database;
  ASSETS_BUCKET: R2Bucket;
  ARTIFACT_COORDINATOR: DurableObjectNamespace<ArtifactCoordinator>;
  ALLOWED_ORIGIN?: string;
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "ArtifactCoordinator";
    }
  }
}

export interface ArtifactRow {
  id: string;
  workspace_id: string;
  title: string;
  slug: string;
  head_seq: number;
  edit_mode: "readonly_comment" | "live_yjs";
  content_storage: "d1_inline" | "r2_overflow";
  content_markdown: string;
  open_comment_count: number;
  is_public: number;
  public_slug: string | null;
  updated_at: number;
}

export interface CommentThreadRow {
  id: string;
  status: "open" | "resolved" | "orphaned";
  anchor_seq: number;
  start_offset_utf16: number;
  end_offset_utf16: number;
  section_heading: string | null;
  quote_exact: string;
}
