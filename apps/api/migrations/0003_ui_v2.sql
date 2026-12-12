-- UI/UX v2 (spec §3.2): folders, favourites, read cursors, activity feed, review requests,
-- revision diffstats, whole-document comments, mentions and agent question choices.

-- 1. Folders (sidebar tree, one level deep)
CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT,                                -- Optional hex swatch, e.g. '#4954D8'
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (workspace_id, name)
);
CREATE INDEX IF NOT EXISTS idx_folders_ws ON folders(workspace_id, position ASC, name ASC);

-- 2. Artifact metadata shown by the workspace list (folder, who created it)
ALTER TABLE artifacts ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
ALTER TABLE artifacts ADD COLUMN created_by_type TEXT NOT NULL DEFAULT 'user'; -- 'user' | 'agent'
ALTER TABLE artifacts ADD COLUMN created_by_name TEXT;
CREATE INDEX IF NOT EXISTS idx_artifacts_ws_folder
    ON artifacts(workspace_id, folder_id, deleted_at, updated_at DESC);

-- 3. Favourites and per-user read cursors (stateless D1, never wakes the DO)
CREATE TABLE IF NOT EXISTS artifact_favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, artifact_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS artifact_reads (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    last_seen_seq INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, artifact_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_reads_artifact ON artifact_reads(artifact_id);

-- 4. Activity feed ("Updates", "Needs you", per-document conversation)
CREATE TABLE IF NOT EXISTS activity_events (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    artifact_id TEXT REFERENCES artifacts(id) ON DELETE CASCADE,
    seq INTEGER,                               -- head_seq the event refers to, when it has one
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    kind TEXT NOT NULL,                        -- artifact_created | artifact_patched | comment_* | review_* | edit_session_* | share_changed
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_ws ON activity_events(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_artifact ON activity_events(artifact_id, created_at DESC);

-- 5. Review requests ("Review requested by Linh")
CREATE TABLE IF NOT EXISTS review_requests (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    requested_by TEXT NOT NULL,
    requested_of TEXT NOT NULL,                -- users.id (resolved from email at request time)
    status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'dismissed')) DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_review_ws_status ON review_requests(workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_artifact ON review_requests(artifact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_of ON review_requests(requested_of, status);

-- 6. Revision diffstats (Board 02 patch card, Board 03 history)
ALTER TABLE artifact_revisions ADD COLUMN lines_added INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifact_revisions ADD COLUMN lines_deleted INTEGER NOT NULL DEFAULT 0;

-- 7. Whole-document messages: anchor_kind = 'range' | 'document'.
--    'document' rows carry no offsets and no quote, so they never shift with content.
CREATE TABLE comment_threads_v2 (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'orphaned')) DEFAULT 'open',
    anchor_seq INTEGER NOT NULL,
    anchor_kind TEXT NOT NULL CHECK (anchor_kind IN ('range', 'document')) DEFAULT 'range',
    start_offset_utf16 INTEGER,                -- NULL for anchor_kind = 'document'
    end_offset_utf16 INTEGER,                  -- NULL for anchor_kind = 'document'
    section_heading TEXT,
    quote_exact TEXT,                          -- NULL for anchor_kind = 'document'
    quote_prefix TEXT NOT NULL DEFAULT '',
    quote_suffix TEXT NOT NULL DEFAULT '',
    mentions_json TEXT,                        -- JSON array of mentioned agents/people
    yjs_rel_start_b64 TEXT,
    yjs_rel_end_b64 TEXT,
    resolved_by TEXT,
    resolved_in_seq INTEGER,
    resolved_at INTEGER,
    created_by TEXT NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
INSERT INTO comment_threads_v2 (id, artifact_id, workspace_id, status, anchor_seq, anchor_kind, start_offset_utf16,
    end_offset_utf16, section_heading, quote_exact, quote_prefix, quote_suffix, yjs_rel_start_b64, yjs_rel_end_b64,
    resolved_by, resolved_in_seq, resolved_at, created_by, created_by_name, created_at, updated_at)
SELECT id, artifact_id, workspace_id, status, anchor_seq, 'range', start_offset_utf16, end_offset_utf16,
    section_heading, quote_exact, quote_prefix, quote_suffix, yjs_rel_start_b64, yjs_rel_end_b64,
    resolved_by, resolved_in_seq, resolved_at, created_by, created_by_name, created_at, updated_at
FROM comment_threads;
-- comment_messages cascades from the table being rebuilt, so hold its rows aside.
CREATE TABLE comment_messages_v2_backup AS SELECT * FROM comment_messages;
DROP TABLE comment_threads;
ALTER TABLE comment_threads_v2 RENAME TO comment_threads;
DELETE FROM comment_messages;
INSERT INTO comment_messages SELECT * FROM comment_messages_v2_backup;
DROP TABLE comment_messages_v2_backup;
CREATE INDEX IF NOT EXISTS idx_comments_artifact_status ON comment_threads(artifact_id, status, start_offset_utf16 ASC);
CREATE INDEX IF NOT EXISTS idx_comments_artifact_kind ON comment_threads(artifact_id, anchor_kind);

-- 8. Agent questions with choice chips (Board 02)
ALTER TABLE comment_messages ADD COLUMN choices_json TEXT;   -- JSON string[] offered by the agent
ALTER TABLE comment_messages ADD COLUMN answered_choice TEXT; -- Option the human picked

-- 9. Full-text search over documents (FTS5, kept in sync by triggers so no write path can drift).
--    Comments and agent names are searched with indexed LIKE queries in the stateless Worker.
CREATE VIRTUAL TABLE IF NOT EXISTS artifact_search USING fts5(
    artifact_id UNINDEXED,
    workspace_id UNINDEXED,
    title,
    body,
    tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO artifact_search (artifact_id, workspace_id, title, body)
SELECT a.id, a.workspace_id, a.title, a.content_markdown FROM artifacts a WHERE a.deleted_at IS NULL;

CREATE TRIGGER IF NOT EXISTS artifacts_search_ai AFTER INSERT ON artifacts BEGIN
    INSERT INTO artifact_search (artifact_id, workspace_id, title, body)
    VALUES (new.id, new.workspace_id, new.title, new.content_markdown);
END;

CREATE TRIGGER IF NOT EXISTS artifacts_search_au AFTER UPDATE OF title, content_markdown, deleted_at ON artifacts BEGIN
    DELETE FROM artifact_search WHERE artifact_id = old.id;
    INSERT INTO artifact_search (artifact_id, workspace_id, title, body)
    SELECT new.id, new.workspace_id, new.title, new.content_markdown WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS artifacts_search_ad AFTER DELETE ON artifacts BEGIN
    DELETE FROM artifact_search WHERE artifact_id = old.id;
END;
