-- 1. Users (v1 Local Auth; v2 adds Cloudflare Access / OIDC subject mapping)
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,               -- WebCrypto PBKDF2-SHA256 or Argon2id hash
    auth_provider TEXT NOT NULL DEFAULT 'local', -- 'local' (v1) | 'cf_access_oidc' (v2)
    external_sub TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- 2. Workspaces
CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- 3. Workspace Members (WITHOUT ROWID halves composite PK storage & index writes)
CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'commenter', 'viewer')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_members_user ON workspace_members(user_id);

-- 4. Workspace Agent Bearer Tokens (Shown once; only SHA-256 hash stored)
CREATE TABLE IF NOT EXISTS agent_tokens (
    id TEXT PRIMARY KEY,                       -- e.g., agt_01J...
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,                        -- e.g., "Claude Code MCP"
    token_sha256 TEXT NOT NULL UNIQUE,         -- Implicit UNIQUE index for fast edge AuthN
    role TEXT NOT NULL CHECK (role IN ('editor', 'commenter', 'viewer')) DEFAULT 'editor',
    created_by TEXT NOT NULL REFERENCES users(id),
    last_used_at INTEGER,
    expires_at INTEGER,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_tokens_ws ON agent_tokens(workspace_id);

-- 5. Artifacts (Canonical Read Store + Metadata — Serves 100% of Reads Without Waking DO)
CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,                       -- UUIDv7 (Also used as DO getByName key)
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    head_seq INTEGER NOT NULL DEFAULT 1,       -- Incremented atomically on every Agent PATCH or Edit session
    edit_mode TEXT NOT NULL CHECK (edit_mode IN ('readonly_comment', 'live_yjs')) DEFAULT 'readonly_comment',
    content_storage TEXT NOT NULL CHECK (content_storage IN ('d1_inline', 'r2_overflow')) DEFAULT 'd1_inline',
    content_markdown TEXT NOT NULL DEFAULT '', -- Canonical Markdown string (up to 1 MB inline; >1 MB in R2)
    r2_overflow_key TEXT,                      -- Populated only if content_markdown > 1 MB
    content_sha256 TEXT NOT NULL DEFAULT '',
    byte_size INTEGER NOT NULL DEFAULT 0,
    open_comment_count INTEGER NOT NULL DEFAULT 0,
    is_public INTEGER NOT NULL DEFAULT 0,      -- 1 = Public Read-Only enabled (zero auth required)
    public_slug TEXT UNIQUE,                   -- Short slug for /p/:public_slug
    created_by TEXT NOT NULL,
    updated_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    UNIQUE (workspace_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_artifacts_ws_list ON artifacts(workspace_id, deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_public_slug ON artifacts(public_slug) WHERE is_public = 1;

-- 6. Comment Threads (Deterministic UTF-16 Offsets + W3C TextQuoteSelector + Optional Yjs Anchor)
CREATE TABLE IF NOT EXISTS comment_threads (
    id TEXT PRIMARY KEY,                       -- UUIDv7 (e.g., thr_01J...)
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'orphaned')) DEFAULT 'open',
    anchor_seq INTEGER NOT NULL,               -- head_seq against which start/end offsets are currently computed
    start_offset_utf16 INTEGER NOT NULL,       -- Exact UTF-16 start index in content_markdown
    end_offset_utf16 INTEGER NOT NULL,         -- Exact UTF-16 end index in content_markdown
    section_heading TEXT,                      -- Nearest enclosing Markdown heading (e.g., "## 3. Data Schema")
    quote_exact TEXT NOT NULL,                 -- Verbatim highlighted substring
    quote_prefix TEXT NOT NULL DEFAULT '',     -- Up to 48 chars immediately preceding quote_exact
    quote_suffix TEXT NOT NULL DEFAULT '',     -- Up to 48 chars immediately following quote_exact
    yjs_rel_start_b64 TEXT,                    -- Populated ONLY during active Opt-In Yjs Edit Mode
    yjs_rel_end_b64 TEXT,
    resolved_by TEXT,
    resolved_in_seq INTEGER,                   -- Links resolution to the specific agent PATCH seq
    resolved_at INTEGER,
    created_by TEXT NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_artifact_status ON comment_threads(artifact_id, status, start_offset_utf16 ASC);

CREATE TABLE IF NOT EXISTS comment_messages (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'agent')),
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    body_markdown TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comment_msgs_thread ON comment_messages(thread_id, created_at ASC);

-- 7. Revisions Metadata Index (Payloads stored in DO SQLite in Phase 1, R2 in Phase 2)
CREATE TABLE IF NOT EXISTS artifact_revisions (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,                      -- Monotonic head_seq
    parent_seq INTEGER NOT NULL,
    label TEXT,                                -- Commit summary or milestone label
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'agent', 'system')),
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    resolved_thread_ids_json TEXT NOT NULL DEFAULT '[]', -- JSON array of comment thread IDs addressed in this seq
    storage_tier TEXT NOT NULL CHECK (storage_tier IN ('do_sqlite', 'r2')) DEFAULT 'do_sqlite',
    r2_object_key TEXT,
    byte_size INTEGER NOT NULL,
    content_sha256 TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (artifact_id, seq)
);

-- 8. Artifact Image & Media Assets (Stored in Cloudflare R2)
CREATE TABLE IF NOT EXISTS artifact_assets (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    r2_key TEXT NOT NULL UNIQUE,               -- images/{ws_id}/{artifact_id}/{asset_id}.{ext}
    content_type TEXT NOT NULL,                -- Allowlisted: image/png, image/jpeg, image/webp, image/gif, image/avif
    byte_size INTEGER NOT NULL,
    sha256_hex TEXT NOT NULL,
    uploaded_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_artifact ON artifact_assets(artifact_id);
