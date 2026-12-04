# Artifact Service on Cloudflare — Agent-Native Architecture & System Design Document ("Agent Writes, Human Comments" Edition)

**Status:** Production Specification v2.1 (Agent-Native Read/Comment Primary Workflow + Opt-In Yjs Edit Mode + UI/UX v2 Workspace)

**Last Updated:** December 2, 2026

**Source Specification:** [Artifact Service on Cloudflare — Implementation Spec](https://docs.google.com/document/d/1vi5q4T6R_4F7pWxXJ9ZRUMLc5HVIFx5_PqZxrN5qDx4/edit?usp=drivesdk)

**UI Reference:** [`docs/specs/artifact-service-ui-ux.html`](./artifact-service-ui-ux.html) — the seven boards this revision implements

**Target Platform:** Cloudflare Developer Platform ([Cloudflare Workers](https://developers.cloudflare.com/workers/), [Cloudflare D1](https://developers.cloudflare.com/d1/), [SQLite-backed Durable Objects](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), [Cloudflare R2](https://developers.cloudflare.com/r2/), [Cloudflare Pages](https://developers.cloudflare.com/pages/))

## 1. Executive Summary & Core Product Paradigm

The **Artifact Service (Agent-Native Edition)** is built around a foundational product insight: **in an AI-native engineering and writing workflow, AI agents do 95%+ of the writing and structural updating, while humans primarily read, review, highlight text, leave inline comments, and instruct agents to resolve those comments.**

Rather than forcing every reader to download a heavy real-time CRDT editor bundle or waking a stateful server on every page view, this architecture optimizes relentlessly for the **Agent Writes → Human Reads & Comments → Agent Addresses Comments** loop while preserving an **On-Demand Manual Edit Mode (powered by Yjs + CodeMirror 6)** whenever a human explicitly clicks **"Edit"**.

### 1.1 UI/UX v2 product surface (the seven boards)

The reader is now one board of a workspace product. `docs/specs/artifact-service-ui-ux.html` is the visual source of truth:

| Board | Surface | Backend it depends on |
| :--- | :--- | :--- |
| **01 Home** | Folders sidebar, **Updates / Favourites / Recent**, filter chips (All, Unread, Open comments, Changed by agents), **Needs you** cards, ⌘K search | `GET /updates`, `GET /needs-you`, `GET /search`, `folders`, `artifact_favorites`, `artifact_reads`, `activity_events` |
| **02 Reader** | Document header (folder breadcrumb, favourite, presence), outline with comment ticks, conversation pane (Conversation / Open comments), patch cards with `seq 41 → 42` and `+6 −2`, agent question **choice chips**, **"Message everyone on this doc…"**, post-patch toast | `GET /artifacts/:id`, `comments` (`anchor_kind = 'document'`, `choices_json`), `artifact_revisions.lines_added/lines_deleted`, `artifact_updated` push |
| **03 History** | Revision list with author kind (Agent / Person / System), diffstats, resolved-in-this-patch threads, unified vs rendered diff | `GET /artifacts/:id/revisions` (+ `lines_added`, `lines_deleted`), `artifact_reads`/DO revision payloads |
| **04 Editing** | In-place **Edit** session: CodeMirror 6 Live Preview over `y-codemirror.next`, live cursors, agent-merge banner ("The agent rewrote 2.2 Traffic routing while you were typing"), session log | `edit-mode` RPC, `session_joined` / `session_left` / `session_agent_merged` push |
| **05 Settings** | Agents & members tabs, token creation/revocation, roles | `agent_tokens`, `workspace_members` |
| **06 Share** | Workspace link, public read-only toggle, copy artifact id for agents | `POST /artifacts/:id/share` |
| **07 Mobile reader** | Sticky document header, comment count, bottom comment sheet | Same stateless reads; no editor bundle |

Three architectural decisions are fixed for this revision:

1. **The in-place editor stays CodeMirror 6 Live Preview + `y-codemirror.next` (Board 04).** Plain Markdown lives in `Y.Text`; UTF-16 comment shifting and live agent-patch merging keep working exactly as in §4.4. No per-block CRDT model is introduced.
2. **Whole-document messages are comment threads with `anchor_kind = 'document'`.** They carry nullable `start_offset_utf16`, `end_offset_utf16` and `quote_exact`, never shift with content, and render as one `<!-- @document_comments -->` header block in `artifact_read`.
3. **"Agent is rewriting section" is a post-patch toast, not a pre-edit indicator.** There is no pre-edit `agent_status` endpoint and no "agent is typing" MCP tool; the UI learns about a rewrite from the `artifact_updated` push that carries `fromSeq`, `added`, `deleted`, and from `session_agent_merged` during a live edit session.

### The 4 Core Architectural Pillars

1. **100% Stateless Edge Reads & Comments (D1 + Edge Cache, Zero DO Wakeups):**
   * The canonical Markdown (`content_markdown` up to 1 MB in [Cloudflare D1](https://developers.cloudflare.com/d1/platform/limits/), with automatic overflow/archival to [Cloudflare R2](https://developers.cloudflare.com/r2/)) and monotonic `head_seq` live directly in D1 `artifacts` and are cached at the edge via `caches.default` (keyed by immutable `(artifact_id, head_seq)`).
   * **95%+ of traffic (opening an artifact, reading rendered blocks, viewing or adding comments) is served directly by the stateless Hono Worker from Edge Cache or [D1 Global Read Replication](https://developers.cloudflare.com/d1/best-practices/read-replication/) in `< 5ms` without ever waking a Durable Object.**
2. **Simplified Durable Object (`ArtifactCoordinator` — Agent Patch Serializer & Live Push Hub):**
   * By default, the `ArtifactCoordinator` [Durable Object](https://developers.cloudflare.com/durable-objects/) does **not** run a persistent Yjs CRDT update log on every document. Instead, its primary job is lightweight and event-driven:
     * **Serializing Concurrent Agent Patches:** When one or more AI agents call `PATCH /v1/workspaces/:ws/artifacts/:id`, the DO serializes the edits in a single JavaScript turn, computes minimal UTF-16 diffs, deterministically shifts open comment character offsets, writes the new `content_markdown` and `head_seq + 1` to D1 (and revision history to DO SQLite / R2), and returns immediately.
     * **Zero-Cost Hibernatable Live Push:** Open browser tabs connect a lightweight [Hibernatable WebSocket](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) to receive instant JSON push events (`artifact_updated`, `comment_created`, `comment_resolved`, `session_agent_merged`) so the human sees agent updates and comment replies stream live without refreshing.
3. **First-Class MCP Inline Comment-Annotation & Atomic Resolution Loop:**
   * When an agent calls `artifact_read(includeOpenComments: true)`, the service injects inline XML/HTML comment markers (`<!-- @comment[id="thr_01" author="Hoang"]: "..." -->...<!-- /@comment[id="thr_01"] -->`) directly around the exact anchored substrings in the returned Markdown.
   * The agent sees the human's feedback in its exact semantic context (eliminating LLM line-number or character-offset math errors) and calls `artifact_patch` with both the text edits (`operations[]`) and comment replies/resolutions (`commentActions[]`) in a **single atomic transaction**.
4. **On-Demand Yjs Collaborative Edit Mode (Opt-In Only):**
   * By default, the browser loads a fast, lightweight **Read & Comment Engine** (Unified/Remark/Rehype + Obsidian Callouts + Shiki code blocks + Mermaid + KaTeX + native DOM text-selection commenting).
   * Yjs (`Y.Doc`, `y-protocols/sync`, and the CodeMirror 6 + `y-codemirror.next` Live Preview bundle) is **dynamically imported and activated only when a human explicitly clicks "Edit Mode"**. When the last human exits Edit Mode (or after 60 seconds of edit inactivity via a [Durable Object Alarm](https://developers.cloudflare.com/durable-objects/api/alarms/)), the DO flushes the final `Y.Text` string back to `artifacts.content_markdown` in D1, increments `head_seq`, clears the ephemeral Yjs state, and returns the artifact to stateless Read/Comment mode.

## 2. System Topology & Dual-Path Data Flow

### 2.1 High-Level Component Architecture

```
+---------------------------------------------------------------------------------------+
|                                      CLIENT TIER                                      |
|                                                                                       |
|  +-----------------------------------------+     +---------------------------------+  |
|  |   Human Browser Client (Cloudflare Pages)|    |   AI Agent / IDE (Claude Code,  |  |
|  |                                         |     |        Cursor, CLI via MCP)     |  |
|  |  [DEFAULT: Read & Comment Mode (95%)]   |     |                                 |  |
|  |  - Remark/Rehype Rich Block Renderer    |     |  - Calls `artifact_read` with   |  |
|  |    (Callouts, Shiki, Tables, Mermaid)   |     |    inline @comment[...] markers |  |
|  |  - Native Text-Selection Commenting     |     |  - Calls `artifact_patch` with  |  |
|  |  - Lightweight Hibernatable WS Listener |     |    section edits + thread       |  |
|  |                                         |     |    replies & resolutions        |  |
|  |  [OPT-IN: Manual Edit Mode (5%)]        |     +----------------+----------------+  |
|  |  - Lazy-loaded CodeMirror 6 + Yjs       |                      |                   |
|  +----+-------------------------------+----+                      |                   |
|       | 1. Stateless GET / POST       | 2. Live Push WS           | 3. HTTPS REST     |
|       |    Reads & Comments (95%)     |    (& Opt-In Yjs Sync)    |    (Bearer Token) |
+-------|-------------------------------|---------------------------|-------------------+
        v                               v                           v
+---------------------------------------------------------------------------------------+
|                          CLOUDFLARE EDGE NETWORK (API GATEWAY)                        |
|                                                                                       |
|  +---------------------------------------------------------------------------------+  |
|  |                        API Gateway Worker (Hono Framework)                      |  |
|  |  - AuthN/AuthZ Gatekeeper: Local JWT Cookie (v1), Agent Bearer Hash, is_public  |  |
|  |  - Fast Read Path: Serves Markdown + Comments from Edge Cache / D1 (< 5ms)      |  |
|  |  - Asset Proxy: Zero-copy R2 ReadableStream + caches.default + CSP Sandbox      |  |
|  +----+---------------------------------------+-----------------------------+------+  |
|       |                                       |                             |         |
|       | Direct D1 SQL & Batch Queries         | Native Workers RPC          | R2 API  |
|       | (Zero DO Wakeup on Read / Comment!)   | (Only on Agent PATCH or     | Binding |
|       |                                       |  Opt-In Human Edit Mode)    |         |
|       v                                       v                             v         |
|  +--------------------+        +----------------------------------+   +------------+  |
|  | Cloudflare D1      |        | Durable Object:                  |   | Cloudflare |  |
|  | (Global SQLite)    |<------>| ArtifactCoordinator              |   | R2 Bucket  |  |
|  |                    |        | (1 Instance per Artifact ID)     |   |            |  |
|  | - users / members  |        |                                  |   | - Uploaded |  |
|  | - workspaces       |        | - Serializes Agent PATCH calls   |   |   Images & |  |
|  | - agent_tokens     |        | - Deterministic Comment Offset   |   |   Media    |  |
|  | - artifacts        |        |   Shifting on Diffs              |   | - Phase 2: |  |
|  |   (Includes canonical       | - Hibernatable WS Event Broad-   |   |   Cold Rev |  |
|  |    content_markdown|        |   caster (JSON push notifications)|  |   Snapshots|  |
|  |    & head_seq!)    |        | - Embedded SQLite (10 GB):       |   |   & >1MB   |  |
|  | - comment_threads  |        |   * revision_blobs (Hot history) |   |   Docs     |  |
|  | - comment_messages |        |   * ephemeral_yjs (Only active   |   |            |  |
|  | - artifact_revisions        |     during Human Edit Mode!)     |   |            |  |
|  +--------------------+        +----------------------------------+   +------------+  |
+---------------------------------------------------------------------------------------+
```

### 2.2 Traffic Routing & Cloudflare Service Mapping

| Workflow Action | Frequency | Execution Path | Durable Object Woken? | Latency & Billing Impact |
| :--- | :---: | :--- | :---: | :--- |
| **Human opens artifact (Workspace or Public Share `is_public = 1`)** | **~70%** | `Browser -> Worker -> Edge Cache / D1` | **No (`0` DO cost)** | `< 5ms` edge response; 1 D1 row read (or 0 on Edge Cache hit). |
| **Human highlights text & posts/replies to a comment** | **~20%** | `Browser -> Worker -> D1 INSERT` (+ async non-blocking RPC broadcast if peers connected) | **No** (unless live viewers are actively subscribed) | `< 15ms`; 1–2 D1 rows written (`comment_threads` + `comment_messages`). |
| **AI Agent reads artifact + inline open comments (`artifact_read`)** | **~5%** | `MCP -> Worker -> D1 Batch Read` (injects inline `<!-- @comment -->` tags in Worker CPU) | **No (`0` DO cost)** | `< 10ms`; reads `artifacts` + open `comment_threads` in 1 `db.batch()` call. |
| **AI Agent patches content & resolves comments (`artifact_patch`)** | **~4%** | `MCP -> Worker -> DO RPC (applyAgentPatch) -> D1 + DO SQLite + WS Push` | **Yes (for `< 10ms`)** | Single-threaded diff, offset shifting, revision snapshot, and instant browser push. |
| **Human clicks "Edit" (Opt-In Yjs Mode)** | **~1%** | `Browser <-> DO WebSocket (y-protocols/sync)` | **Yes (Hibernates between keystrokes)** | Lazy-loads CM6 + Yjs on demand; flushes back to D1 when editing ends. |

## 3. Data Architecture & Storage Schemas

### 3.1 Storage Boundary Design (Optimized for Stateless Reads)

1. **Canonical Markdown in D1 (`artifacts.content_markdown`) with R2 Overflow:**
   * [Cloudflare D1 supports up to 2 MB per row/BLOB and 10 GB per database](https://developers.cloudflare.com/d1/platform/limits/). Because 99.9% of technical specs, PRDs, design docs, and code artifacts are between `5 KB` and `250 KB` of Markdown text (roughly 1,000 to 50,000 words), storing `content_markdown` directly in the `artifacts` table in D1 allows the Worker to fetch the entire document and its metadata in **1 single-row primary-key lookup (`< 1ms` SQL duration)** without touching a Durable Object or R2.
   * **Automatic R2 Overflow Guard (`> 1 MB`):** If an artifact's `content_markdown` ever exceeds `1,000,000 bytes` (1 MB), the `ArtifactCoordinator` DO stores the body in [Cloudflare R2](https://developers.cloudflare.com/r2/) (`blobs/{ws_id}/{artifact_id}/{seq}.md`), sets `content_storage = 'r2_overflow'` on the D1 `artifacts` row, and caches the payload in Cloudflare's Edge Cache (`caches.default`). `'r2_overflow'` is the only overflow value used by schema, code, API DTOs and docs; `'r2'` is never written.
2. **Deterministic UTF-16 Comment Anchors in D1 (`comment_threads`):**
   * Because documents in default mode mutate only through discrete sequence numbers (`head_seq: 1 -> 2 -> 3`), comment anchors are stored in D1 as **UTF-16 character offsets (`start_offset_utf16`, `end_offset_utf16`)** alongside a **W3C Web Annotation TextQuoteSelector (`quote_exact`, `quote_prefix`, `quote_suffix`)** and `section_heading`.
   * This allows the stateless Worker and browser client to highlight comments immediately on page load without running Yjs on the client or server!
3. **Revision Snapshots in DO Embedded SQLite (Phase 1) & R2 (Phase 2):**
   * Every `artifact_patch` creates a full revision snapshot (`seq`, `markdown_snapshot`, `unified_diff`, `author_id`, `resolved_threads_json`) inside the Durable Object's [10 GB embedded SQLite database](https://developers.cloudflare.com/durable-objects/platform/limits/) (`revision_blobs`), while recording a lightweight index row in D1 `artifact_revisions`. In Phase 2, an alarm offloads revisions older than 7 days to R2 (`revisions/{ws_id}/{artifact_id}/{seq}.md.gz`).

### 3.2 Cloudflare D1 Schema (Global Control Plane + Canonical Read Store)

```sql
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
    folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL, -- Nullable: unfiled documents have no folder
    live_viewers INTEGER NOT NULL DEFAULT 0,   -- Mirrors connected sockets so reads skip DO wakeups
    created_by TEXT NOT NULL,
    created_by_type TEXT NOT NULL DEFAULT 'user', -- 'user' | 'agent'
    created_by_name TEXT,
    updated_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    UNIQUE (workspace_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_artifacts_ws_list ON artifacts(workspace_id, deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_ws_folder
    ON artifacts(workspace_id, folder_id, deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_public_slug ON artifacts(public_slug) WHERE is_public = 1;

-- 6. Comment Threads (Deterministic UTF-16 Offsets + W3C TextQuoteSelector + Optional Yjs Anchor)
--    anchor_kind = 'document' marks a whole-document message ("Message everyone on this doc…"):
--    start_offset_utf16, end_offset_utf16 and quote_exact are NULL and never shift with content.
CREATE TABLE IF NOT EXISTS comment_threads (
    id TEXT PRIMARY KEY,                       -- UUIDv7 (e.g., thr_01J...)
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'orphaned')) DEFAULT 'open',
    anchor_seq INTEGER NOT NULL,               -- head_seq against which offsets are currently computed
    anchor_kind TEXT NOT NULL CHECK (anchor_kind IN ('range', 'document')) DEFAULT 'range',
    start_offset_utf16 INTEGER,                -- NULL when anchor_kind = 'document'
    end_offset_utf16 INTEGER,                  -- NULL when anchor_kind = 'document'
    section_heading TEXT,                      -- Nearest enclosing Markdown heading (e.g., "## 3. Data Schema")
    quote_exact TEXT,                          -- Verbatim highlight; NULL when anchor_kind = 'document'
    quote_prefix TEXT NOT NULL DEFAULT '',     -- Up to 48 chars immediately preceding quote_exact
    quote_suffix TEXT NOT NULL DEFAULT '',     -- Up to 48 chars immediately following quote_exact
    mentions_json TEXT,                        -- JSON string[] of mentioned agents/people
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
CREATE INDEX IF NOT EXISTS idx_comments_artifact_kind ON comment_threads(artifact_id, anchor_kind);

CREATE TABLE IF NOT EXISTS comment_messages (
    id TEXT PRIMARY KEY,                       -- UUIDv7
    thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'agent')),
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    body_markdown TEXT NOT NULL,
    choices_json TEXT,                         -- Agent question chips, JSON string[]
    answered_choice TEXT,                      -- Option the human picked (Board 02)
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
    lines_added INTEGER NOT NULL DEFAULT 0,    -- Diffstats on the patch card (Board 02) and history (Board 03)
    lines_deleted INTEGER NOT NULL DEFAULT 0,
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
```

### 3.2.1 Workspace UI tables (migration `0003_ui_v2.sql`)

These tables make Boards 01–03 stateless: every one is read and written by the Worker without touching a Durable Object.

```sql
-- Folders (Board 01 sidebar). One level deep; deleting one unfiles its documents.
CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT,                                -- '#4954D8'
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (workspace_id, name)
);
CREATE INDEX IF NOT EXISTS idx_folders_ws ON folders(workspace_id, position ASC, name ASC);

-- Favourites and per-user read cursors: "Unread" is head_seq > last_seen_seq.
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

-- Activity feed: one row per create, patch, comment, share, edit-session and review event.
CREATE TABLE IF NOT EXISTS activity_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    artifact_id TEXT REFERENCES artifacts(id) ON DELETE CASCADE,
    seq INTEGER,                               -- head_seq the event refers to, when it has one
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    kind TEXT NOT NULL,                        -- artifact_created | artifact_patched | comment_* | review_* | edit_session_* | share_changed
    summary TEXT NOT NULL,                     -- Pre-rendered "Claude Architect Agent resolved 2 of Hoang's comments"
    payload_json TEXT NOT NULL DEFAULT '{}',    -- { fromSeq, toSeq, added, deleted, threadId, … }
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_ws ON activity_events(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_artifact ON activity_events(artifact_id, created_at DESC);

-- Review requests ("Review requested by Linh" card in Needs you).
CREATE TABLE IF NOT EXISTS review_requests (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    requested_by TEXT NOT NULL,                -- users.id
    requested_of TEXT NOT NULL,                -- users.id, resolved from email at request time
    status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'dismissed')) DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_review_ws_status ON review_requests(workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_artifact ON review_requests(artifact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_of ON review_requests(requested_of, status);

-- Full-text search over documents (cmd+K "Search documents, comments and agents").
-- Triggers keep the index exact for every write path, including DO-issued artifact INSERT/UPDATE.
CREATE VIRTUAL TABLE IF NOT EXISTS artifact_search USING fts5(
    artifact_id UNINDEXED,
    workspace_id UNINDEXED,
    title,
    body,
    tokenize = 'unicode61 remove_diacritics 2'
);
```

* **Who writes activity:** `ArtifactCoordinator` records `artifact_created`, `artifact_patched` and the four `edit_session_*` kinds inside its existing D1 batches (no extra round trip); the stateless comment/share/review routes append one row per action.
* **Why an activity table instead of deriving from `updated_at`:** Board 01 shows *what* happened ("Cursor (docs) added a diagram"), and Board 02 needs a chronological conversation. The latest row per artifact is joined once with `ROW_NUMBER() OVER (PARTITION BY artifact_id …)`, never with a correlated scan.
* **Search scope:** FTS5 covers `title` + `content_markdown` for documents. Comments (`comment_messages.body_markdown`) and agent/person names (`agent_tokens.name`, `users.display_name`) use escaped `LIKE` queries with an `ESCAPE '\'`, which stays indexed enough at this scale and avoids tokenizer surprises for short names. Both paths are workspace-scoped and capped at 20 hits.
* **Body over 1 MB** lives in R2, so its `content_markdown` is empty and FTS5 indexes only the title. This is an accepted Phase-1 limit.

### 3.3 Simplified Durable Object Embedded SQLite Schema (`ArtifactCoordinator`)

Because Yjs is now **opt-in only**, the Durable Object's local SQLite schema is dramatically simpler. In default operation, it stores only `coord_meta` and `revision_blobs`. The `ephemeral_yjs_updates` table is populated **only** while a human has explicitly toggled `edit_mode = 'live_yjs'`, and is truncated as soon as the human edit session flushes back to D1.

```sql
CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
    id INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
);

-- Singleton Coordinator State
CREATE TABLE IF NOT EXISTS coord_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    artifact_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    head_seq INTEGER NOT NULL DEFAULT 1,
    edit_mode TEXT NOT NULL DEFAULT 'readonly_comment', -- 'readonly_comment' | 'live_yjs'
    active_yjs_editors INTEGER NOT NULL DEFAULT 0,
    last_patched_at INTEGER NOT NULL DEFAULT 0
);

-- Full Revision Snapshots & Unified Diffs (Up to 8 MB row limit / 10 GB per DO; tiered to R2 in Phase 2)
CREATE TABLE IF NOT EXISTS revision_blobs (
    seq INTEGER PRIMARY KEY,                   -- Clustered on monotonic seq (rowid B-tree, zero extra index writes)
    revision_id TEXT NOT NULL UNIQUE,
    markdown_snapshot TEXT NOT NULL,           -- Full Markdown text at seq
    unified_diff TEXT NOT NULL DEFAULT '',     -- Compact unified diff from seq - 1 -> seq for instant UI diff views
    byte_size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

-- Ephemeral Yjs Log (Populated ONLY when a human activates Manual Edit Mode; truncated on flush to D1)
CREATE TABLE IF NOT EXISTS ephemeral_yjs_updates (
    id INTEGER PRIMARY KEY,                    -- Standard rowid (no AUTOINCREMENT overhead)
    update_blob BLOB NOT NULL,
    created_at INTEGER NOT NULL
);
```

## 4. The Core Loop: "Agent Writes → Human Comments → Agent Resolves"

### 4.1 Optimization 1: 100% Stateless Reads & Edge Caching (`0` DO Cost)

```
Human Browser / MCP Reader          API Gateway Worker (Hono)             Edge Cache / D1 Database
           |                                    |                                     |
           | 1. GET /v1/workspaces/:ws/         |                                     |
           |        artifacts/:id               |                                     |
           |----------------------------------->|                                     |
           |                                    | 2. Verify JWT Cookie / Bearer /     |
           |                                    |    Public Share Flag                |
           |                                    | 3. Query D1 in single db.batch():   |
           |                                    |    - SELECT * FROM artifacts        |
           |                                    |    - SELECT * FROM comment_threads  |
           |                                    |    - SELECT * FROM comment_messages |
           |                                    |------------------------------------>|
           |                                    |<------------------------------------|
           | 4. Return Markdown + Anchored      |    (1 ms indexed D1 read;           |
           |    Comments + ETag: "seq-42"       |     ArtifactCoordinator DO stays    |
           |<-----------------------------------|     100% sleeping / uninstantiated!)|
```

* **Immutable Sequence Caching:** Every agent patch increments `artifacts.head_seq` in D1. For public artifacts (`is_public = 1`) or revision reads (`?seq=42`), the Worker caches the response in Cloudflare's Edge Cache (`caches.default`) with `ETag: "art-{id}-seq-{head_seq}"`.
* **Direct D1 Comment Creation:** When a human highlights text in the read-only block viewer and submits a comment:
  1. The browser sends `{ anchorSeq: 42, startOffsetUtf16: 1204, endOffsetUtf16: 1289, sectionHeading: "## 3. Data Schema", quoteExact: "...", quotePrefix: "...", quoteSuffix: "...", bodyMarkdown: "Please add an index on workspace_id here." }` to `POST /v1/workspaces/:ws/artifacts/:id/comments`.
  2. The Worker inserts the row directly into D1 `comment_threads` and `comment_messages` (`db.batch()`), plus one `activity_events` row, all in the same batch.
  3. Only if there are active live viewers connected to the artifact does the Worker fire a non-blocking `c.executionCtx.waitUntil(stub.broadcastEvent({ type: "comment_created", thread }))`.
* **Whole-document threads:** the same route accepts `{ anchorKind: "document", bodyMarkdown, mentions?: string[], choices?: string[] }`. The row stores `anchor_kind = 'document'` with `NULL` offsets and `NULL` `quote_exact`, so no content change can shift or orphan it. The UI entry point is the reader's **"Message everyone on this doc…"** field (Board 02).
* **Agent questions:** an agent token may attach `choices: string[]` (2–6 options) to a comment. A human answers with `PATCH …/comments/:threadId { answerChoice }`, which writes `comment_messages.answered_choice` on the question, appends a visible `Answer: …` reply, and records `comment_answered` activity. The agent picks the answer up on its next `artifact_read`.

### 4.2 Optimization 2: Agent-Native Inline Comment Annotation (`artifact_read`)

LLMs struggle with counting raw character offsets (`start_offset_utf16: 1204`), especially in long documents. However, LLMs excel at reading inline semantic markup.

When an AI agent calls the MCP tool `artifact_read({ artifactId, includeOpenComments: true })`, the Hono Worker fetches `content_markdown` and all `open` rows from `comment_threads` in D1, and splices **Inline Comment Boundary Markers** directly into the Markdown string returned to the agent (sorted in reverse offset order during splicing so indices remain exact):

```markdown
## 3. Data Architecture & Storage Schemas

<!-- @comment_start[id="thr_01J9X2A" author="Hoang" created="2026-11-29T15:10:00Z"]
  Hoang: "Can we make sure all images are stored in R2 and cold revisions tier to R2 in Phase 2?"
-->
All uploaded images and media assets are stored in object storage, while revision snapshots are kept in local SQLite.
<!-- @comment_end[id="thr_01J9X2A"] -->
```

* **Zero Offset Hallucination:** The agent immediately sees the exact sentence the human highlighted, who asked the question, the thread ID (`thr_01J9X2A`), and any follow-up replies in the thread.
* **Whole-document header block:** threads with `anchor_kind = 'document'` cannot be wrapped inline, so they are rendered once at the top of the annotated Markdown:

```markdown
<!-- @document_comments
  [thr_01J9Y7C] Hoang · 2026-12-02T09:14:00Z: "Message everyone: freeze edits before the demo."
-->
```

* **Choice chips and answers:** any message that offers options carries `choices: A | B` (and `answered: A` once picked) inside its annotation, both inline and in the header block, so the agent never has to infer a human's decision.
* **Clean Raw Markdown Option:** Calling `artifact_read({ artifactId, includeOpenComments: false })` returns the pure, unannotated `content_markdown`.

### 4.3 Optimization 3: Atomic Agent Patch + Comment Resolution + Deterministic Offset Shifting (`artifact_patch`)

When the human tells the agent *"Address all open comments on the architecture spec"*, the agent calls `artifact_patch` once. The Hono Worker forwards this mutation via **Native Workers RPC** (`stub.applyAgentPatch(payload)`) to the `ArtifactCoordinator` Durable Object:

```typescript
export interface AgentPatchOperation {
  op: "replace_section" | "insert_after_heading" | "replace_text" | "append";
  headingPath?: string[];       // e.g., ["## 3. Data Architecture & Storage Schemas"]
  targetCommentId?: string;     // Directly replace the exact text anchored by comment thread `thr_01J9X2A`!
  search?: string;              // Exact UTF-16 substring within scope
  content: string;              // Replacement Markdown text
}

export interface AgentCommentAction {
  threadId: string;             // e.g., "thr_01J9X2A"
  replyMarkdown: string;        // e.g., "Updated Section 3 to store all images in R2 and tier cold revisions in Phase 2."
  resolve?: boolean;            // true = mark thread status as 'resolved' with resolved_in_seq = newSeq
}

export interface AgentPatchPayload {
  baseSeq: number;
  actorId: string;
  actorName: string;
  summaryLabel?: string;        // e.g., "Address Hoang's review comments on R2 storage"
  operations: AgentPatchOperation[];
  commentActions?: AgentCommentAction[];
}
```

#### How `ArtifactCoordinator.applyAgentPatch()` Executes Atomically:

1. **Single-Threaded Turn Serialization & `baseSeq` Check:**
   * Because all `applyAgentPatch` RPC calls for an artifact route to the single `ArtifactCoordinator` Durable Object instance (`env.ARTIFACT_COORDINATOR.getByName(artifactId)`), concurrent patches from multiple subagents are automatically queued and executed sequentially.
   * If `payload.baseSeq < currentHeadSeq`, the DO verifies whether the target `headingPath` / `search` / `targetCommentId` ranges overlap with edits made since `baseSeq`. If non-overlapping (e.g., Subagent A patched Section 2 while Subagent B patched Section 5), the patch fast-forwards and applies cleanly!
2. **Deterministic Comment Offset Shifting (Zero Yjs Required):**
   * For every edit splice `[editStartUtf16, editEndUtf16]` replaced with `newText` (delta `Δ = newText.length - (editEndUtf16 - editStartUtf16)`), the DO updates all remaining `open` comment anchors in memory:
     * **Comment occurs strictly before edit (`thread.end <= editStart`):** Offsets unchanged.
     * **Comment occurs strictly after edit (`thread.start >= editEnd`):** `thread.start += Δ` and `thread.end += Δ`.
     * **Edit overlaps comment range (`thread.start < editEnd && thread.end > editStart`):**
       * If the agent explicitly resolved `thread.id` in `commentActions`, the thread is marked `status = 'resolved'` and `resolved_in_seq = nextSeq`.
       * Otherwise, the DO re-anchors the thread inside the modified section using the W3C TextQuoteSelector (`quote_exact` scored by proximity to `quote_prefix` and `quote_suffix`), or marks it `orphaned` if the quoted text was completely removed without resolution.
     * **Whole-document threads (`anchor_kind = 'document'`):** skipped entirely — no offsets, no quote, no orphaning. They can still be replied to or resolved through `commentActions`.
3. **Dual-Store Persistence (DO SQLite Revision + D1 Canonical Read Store):**
   * **Step 1 (Local DO SQLite):** Writes the full new Markdown and unified diff (`seq = nextSeq`) into `revision_blobs` inside `this.ctx.storage.transactionSync()`.
   * **Step 2 (D1 Batch Update):** Executes a single `env.DB.batch([...])` call that:
     * Updates `artifacts SET content_markdown = ?, content_storage = ?, head_seq = ?, updated_at = ?, open_comment_count = ? WHERE id = ?`
     * Inserts the metadata row into `artifact_revisions`, including `lines_added` / `lines_deleted`
     * Inserts the `activity_events` row for this patch
     * Updates shifted `start_offset_utf16`, `end_offset_utf16`, and `anchor_seq` on remaining open `comment_threads`
     * Inserts agent reply messages into `comment_messages` and marks resolved threads `status = 'resolved', resolved_in_seq = ?`
4. **Live WebSocket Broadcast to Open Browser Tabs:**
   * Broadcasts a compact JSON notification over any open hibernatable WebSockets (`this.ctx.getWebSockets()`):
     ```json
     {
       "type": "artifact_updated",
       "headSeq": 43,
       "fromSeq": 42,
       "added": 6,
       "deleted": 2,
       "actorName": "Claude Architect Agent",
       "actorType": "agent",
       "summaryLabel": "Address Hoang's review comments on R2 storage",
       "resolvedThreadIds": ["thr_01J9X2A"]
     }
     ```
   * `fromSeq`, `added` and `deleted` come from the same line diff that writes `artifact_revisions.lines_added/lines_deleted`, so the patch card (`seq 42 → 43`, `+6 −2`) needs no extra read.
   * Any human viewing the document sees the updated blocks morph smoothly in place, sees a **post-patch toast** ("Updated to seq 43 — 2 comments resolved"), and sees the thread transition to **Resolved** with the agent's reply. There is deliberately **no pre-edit "agent is writing" signal**: nothing is broadcast before the patch commits.
   * The same D1 batch appends one `activity_events` row (`kind = 'artifact_patched'`, payload `{ fromSeq, toSeq, added, deleted, resolvedThreadIds }`) so Board 01 and the per-document conversation can show the patch after the fact.

### 4.4 Optimization 4: Opt-In On-Demand Yjs Mode (When a Human Clicks "Edit")

Most of the time, humans never enter Edit Mode. When a human *does* want to manually edit the document directly in the browser (or two humans want to co-edit simultaneously):

```
Default State: edit_mode = 'readonly_comment' (100% Stateless D1 Reads, Zero Yjs in RAM/DB)
      |
      | 1. Human clicks "Edit" button in UI
      v
Worker calls DO RPC: stub.enterInteractiveEditMode(userId)
      |
      | - DO reads current `content_markdown` from D1 (at head_seq = 43)
      | - DO initializes `this.ydoc = new Y.Doc()`, populates `ydoc.getText("markdown").insert(0, content_markdown)`
      | - DO converts open D1 comment offsets into live `Y.RelativePosition` anchors
      | - DO sets `edit_mode = 'live_yjs'` in `coord_meta` and D1 `artifacts`
      | - DO appends `edit_session_started` (or `edit_session_joined`) activity and broadcasts
      |   `session_joined { actorId, actorName }`, then `edit_mode_changed`
      | - Browser dynamically imports (`import()`) CodeMirror 6 + `y-codemirror.next`
      |   and upgrades WebSocket to `y-protocols/sync`
      v
Active State: edit_mode = 'live_yjs' (Real-Time Collaborative Editing + Agent Co-Editing)
      |
      | - Humans type with 75ms batched Yjs updates stored in `ephemeral_yjs_updates`
      | - If an Agent calls `artifact_patch` while a human is in Edit Mode, the DO applies
      |   the agent's UTF-16 diff directly to `this.ydoc.getText("markdown")` and broadcasts
      |   `session_agent_merged { heading, added, deleted, actorName, summaryLabel }`
      | - A socket closing with no other socket for that user broadcasts `session_left`
      |
      | 2. Human clicks "Done Editing" (or last editor disconnects + 60s Alarm fires)
      v
DO executes `flushYjsSessionToD1()`:
      | - Extracts final string: `finalMd = this.ydoc.getText("markdown").toString()`
      | - Converts live `Y.RelativePosition` comment anchors back to exact UTF-16 offsets
      | - Increments `head_seq = 44`, saves revision snapshot (with `lines_added`/`lines_deleted`)
      |   in `revision_blobs`, and writes `content_markdown = finalMd, edit_mode = 'readonly_comment'` to D1
      | - Appends `edit_session_flushed` activity and broadcasts `artifact_updated`
      | - Runs `DELETE FROM ephemeral_yjs_updates` and sets `this.ydoc = null`
      v
Returns to Default State: edit_mode = 'readonly_comment' (Zero Yjs footprint!)
```

## 5. Client Architecture: Dual-Mode Block Renderer & On-Demand Editor

Splitting the frontend into a **Default Read/Comment Bundle** and a **Lazy-Loaded Edit Bundle** cuts initial JavaScript payload size by **~68%** and makes page loads instantaneous on mobile and desktop.

### 5.1 Default Bundle: Rich Block Reader & Text-Selection Comment Engine (Loaded on Page Open)

* **Unified / Remark / Rehype Block Pipeline:**
  * Parses `content_markdown` into an MDAST/HAST tree supporting the full Notion/Obsidian block vocabulary:
    * **Obsidian Callouts (`> [!NOTE]`, `> [!WARNING]`, `> [!TIP]`, `> [!DANGER]`):** Collapsible themed cards with Lucide icons.
    * **Shiki Code Blocks:** Syntax-highlighted code blocks with copy buttons, line numbers, and diff highlighting (`+` / `-` lines).
    * **Interactive GFM Tables:** Sortable, scrollable tables with copy-as-CSV/Markdown actions.
    * **Mermaid Diagrams & KaTeX Math:** Client-rendered interactive SVG diagrams (with zoom/pan) and typeset math equations.
    * **R2 Images (`/v1/assets/:id`):** Lazy-loaded images with lightbox zoom.
* **Source-Offset Preserving DOM Mapping (`data-utf16-start` / `data-utf16-end`):**
  * Because Remark/Rehype AST nodes carry exact source position offsets (`node.position.start.offset` and `node.position.end.offset`, which match UTF-16 code units in JavaScript strings), a small custom Rehype plugin attaches `data-utf16-start` and `data-utf16-end` attributes to every rendered block and inline text span.
  * **Rendering Existing Comment Highlights:** The client wraps any text range matching an open comment thread's `[start_offset_utf16, end_offset_utf16]` in a highlighted `<mark class="comment-anchor" data-thread-id="thr_01J9X2A">`. Clicking the highlight focuses the corresponding comment card in the right-hand margin (exactly like Google Docs).
  * **Creating a New Comment on Selection:** When a user selects text across any block(s) with their mouse, a floating **"Add Comment" / "Ask Agent"** pill appears above the selection. Clicking it reads the selection's exact UTF-16 start and end offsets from the DOM nodes' `data-utf16-start` attributes, extracts `quote_exact` + 48-character `quote_prefix` and `quote_suffix` from `content_markdown`, and submits the comment to `POST /v1/workspaces/:ws/artifacts/:id/comments`.

### 5.2 Lazy-Loaded Bundle: Full Markdown Editor — CodeMirror 6 + `y-codemirror.next` (Loaded Only on "Edit")

* Board 04 keeps the in-place editor: CodeMirror 6 over `y-codemirror.next`, with plain Markdown in `Y.Text`. Nothing about the editor model changes in UI/UX v2 — the same UTF-16 anchor shifting and agent-patch merging from §4.4 applies.
* Loaded via dynamic `const { mountCollaborativeEditor } = await import("./editor/cm6-markdown")` only when a user with `owner` or `editor` permissions clicks **"Edit"**.
* The editor is a **full Markdown editor**: no syntax is hidden or half-rendered. Headings, emphasis, code, GFM tables, lists, links, callouts and `@mentions` keep every token visible, syntax-highlighted in Geist Mono; only open comment anchors are painted as highlights (with margin bubbles).
* A **Write | Split | Preview** segmented control in the editor header switches between the source editor (default), source + rendered `MarkdownView` side by side, and the fully rendered document. CodeMirror stays mounted across modes so the Yjs session is never torn down.
* Editing affordances stay on the source: slash commands `/`, cursor-aware GFM table editing, drag-and-drop R2 image upload, `75ms` `Y.mergeUpdates()` batching, and `Y.UndoManager` origin isolation.
* Board 04 additions are presentation only: a live session panel, remote cursors, and an agent-merge banner driven by `session_agent_merged` (no pre-edit signal).

### 5.3 Workspace shell and stateless boards

The default bundle also owns the workspace chrome around the reader, all fed by stateless D1 routes:

* **Home (Board 01):** folders, Updates / Favourites / Recent views, filter chips (`all`, `unread`, `open`, `agent`), **Needs you** cards (agent questions, review requests, orphaned comments), and ⌘K search.
* **Reader (Board 02):** folder breadcrumb, favourite star, presence, outline ticks, conversation pane with patch cards (`seq 41 → 42`, `+6 −2`), choice chips, and the **"Message everyone on this doc…"** composer (`anchor_kind = 'document'`).
* **History (Board 03)** and **Settings (Board 05)**, **Share (Board 06)** and **Mobile reader (Board 07)** reuse the same reads and push events; none of them wake the Durable Object.
* **No pre-edit agent indicator:** the reader shows a toast after the patch commits (`artifact_updated`). The old `agent_status` "patching" event and the "agent is rewriting" banner are not part of the API.

## 6. Durable Object RPC Interface & Edge Cases (`ArtifactCoordinator`)

### 6.1 Native Workers RPC Interface

```typescript
import { DurableObject } from "cloudflare:workers";

export class ArtifactCoordinator extends DurableObject<Env> {
  // 1. Apply an AI Agent PATCH (Serializes concurrent agents, shifts comment offsets, writes D1 + DO SQLite,
  //    records activity + diffstats, broadcasts `artifact_updated`)
  async applyAgentPatch(payload: AgentPatchPayload): Promise<{
    success: boolean;
    headSeq: number;
    appliedOps: number;
    resolvedThreadIds: string[];
    mergedIntoEditSession?: boolean;
    conflict?: {
      expectedBaseSeq: number;
      actualHeadSeq: number;
      currentMarkdown: string;
    };
  }>;

  // 2. Broadcast a real-time JSON event to connected WebSocket viewers. Public-safe types only:
  //    artifact_updated | session_agent_merged | edit_mode_changed
  //    Member-only: comment_created | comment_replied | comment_resolved | comment_reopened |
  //    session_joined | session_left | presence
  async broadcastEvent(event: {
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
  }): Promise<{ deliveredCount: number }>;

  // 3. Opt-in switch to Yjs Interactive Edit Mode (Hydrates Y.Doc from D1 content_markdown)
  async enterInteractiveEditMode(actorId: string): Promise<{
    headSeq: number;
    editMode: "live_yjs";
  }>;

  // 4. Flush active Yjs Edit Mode back to D1 content_markdown and return to stateless Read/Comment mode
  async flushInteractiveEditMode(actorId: string, label?: string): Promise<{
    headSeq: number;
    editMode: "readonly_comment";
  }>;

  // 5. Retrieve a specific historical revision payload from DO SQLite (or R2 in Phase 2)
  async getRevisionPayload(seq: number): Promise<{
    seq: number;
    markdownSnapshot: string;
    unifiedDiff: string;
    createdAt: number;
  } | null>;

  // 6. Immediately disconnect anonymous public viewers when is_public is set to 0
  async revokeConnections(filterTag: string): Promise<{ closedCount: number }>;

  // 7. WebSocket upgrade handler (Lightweight JSON push listener by default; upgrades to y-protocols/sync when edit_mode == 'live_yjs')
  async fetch(request: Request): Promise<Response>;
}
```

### 6.2 Cloudflare Best-Practice Safeguards Preserved from v1.2 Audit

1. **Zero Redundant SQLite Index Writes:** `revision_blobs` uses `seq INTEGER PRIMARY KEY` (clustered `rowid` B-tree) and `ephemeral_yjs_updates` uses `id INTEGER PRIMARY KEY` without `AUTOINCREMENT` or duplicate secondary indexes, eliminating extra `rows_written` charges ([Durable Objects Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [D1 Indexing Docs](https://developers.cloudflare.com/d1/best-practices/use-indexes/)).
2. **Synchronous SQLite Cursor Consumption:** Every `this.ctx.storage.sql.exec()` cursor inside `ArtifactCoordinator` is consumed synchronously with `.toArray()` or `.one()` before any `await` boundary ([SQLite Storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).
3. **WebSocket Hibernation with Auto-Response Keepalives & Tags:** `this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))` is configured in the constructor so idle viewers waiting for agent updates cost **0 GB-s** of compute duration ([WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)). Sockets are tagged with `["access:public"]` or `["access:member", "user:" + userId]` for instant revocation.
4. **Zero-Copy R2 Image Streaming & SVG XSS Sandboxing:** `GET /v1/assets/:assetId` streams `object.body` (`ReadableStream`) directly through `caches.default` without buffering in Worker memory ([Use R2 from Workers](https://developers.cloudflare.com/r2/api/workers/workers-api-usage/)), validates raster magic bytes on upload, and sets `Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff`.

## 7. API & MCP Specification for the Agent-Comment Loop

### 7.1 HTTP REST & WebSocket Endpoints (Hono Worker)

| Method & Route | Handler Target | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET /v1/workspaces/:ws/artifacts` | **D1 Direct** | Member / Agent | Lists workspace artifacts with `folder`, `isFavorite`, `unread`, `lastSeenSeq`, `lastActivity`, `activeEditors`; filters `onlyWithOpenComments`, `public`, `q`, `folder`, `unreadOnly`, `needsAgent`. |
| `POST /v1/workspaces/:ws/artifacts` | **D1 Direct + DO RPC** | Editor / Agent | Creates a new artifact with initial Markdown (`seq = 1`) in D1 and records `seq = 1` in DO `revision_blobs`; optional `folder` (id or name). |
| `GET /v1/workspaces/:ws/artifacts/:id` | **Edge Cache / D1 Direct** | Viewer / Agent | Returns `{ artifact, contentMarkdown, comments }` with folder, favourite, read cursor, resolved count, activity, active editors and revision diffstats. Supports `?include_inline_comments=true` for agents. **Never wakes DO.** |
| `GET /v1/public/artifacts/:slug_or_id` | **Edge Cache / D1 Direct** | **None (`is_public=1`)** | Public read-only view served from Cloudflare Edge Cache / D1. **Never wakes DO.** |
| `POST /v1/workspaces/:ws/artifacts/:id/comments` | **D1 Direct** (+ async WS push) | Commenter+ | Creates an anchored thread (`startOffsetUtf16`, `endOffsetUtf16`, `quoteExact`) or a whole-document thread (`anchorKind: "document"`); accepts `mentions` and agent `choices`. |
| `PATCH /v1/workspaces/:ws/artifacts/:id/comments/:threadId` | **D1 Direct** (+ async WS push) | Commenter+ / Agent | Replies to, resolves or reopens a thread, or records `answerChoice` for an agent question. |
| `PATCH /v1/workspaces/:ws/artifacts/:id` | **D1 Direct** when the body has only `folderId`/`title`; otherwise **DO RPC (`applyAgentPatch`)** | Editor / Agent | `{ folderId }` is a metadata update: D1 only, no DO wakeup, `head_seq` unchanged. A body with `operations`/`commentActions` is the atomic agent patch path above. |
| `PUT/DELETE /v1/workspaces/:ws/artifacts/:id/favorite` | **D1 Direct** | Member (human) | Adds or removes the caller's favourite (`artifact_favorites`). |
| `POST /v1/workspaces/:ws/artifacts/:id/seen` | **D1 Direct** | Member (human) | `{ seq }` read cursor (`artifact_reads`); capped at `head_seq`, never moves backwards. |
| `GET/POST /v1/workspaces/:ws/folders` | **D1 Direct** | Viewer / Editor | Lists folders with artifact counts, or creates one (name, colour, position). |
| `PATCH/DELETE /v1/workspaces/:ws/folders/:folderId` | **D1 Direct** | Editor | Renames/recolours/reorders a folder; delete unfiles its artifacts instead of deleting them. |
| `GET /v1/workspaces/:ws/updates?filter=all\|unread\|open\|agent&folder=&view=updates\|favorites\|recent` | **D1 Direct** | Viewer / Agent | Board 01 feed with `folder`, `isFavorite`, `unread`, `lastSeenSeq`, `lastActivity`, `activeEditors`, `revisions` diffstats. |
| `GET /v1/workspaces/:ws/needs-you` | **D1 Direct** | Viewer / Agent | Agent-waiting questions, pending review requests and orphaned comments, with counts. |
| `GET /v1/workspaces/:ws/search?q=` | **D1 Direct (FTS5 + LIKE)** | Viewer / Agent | Searches documents (`artifact_search`), comments and agent/person names. |
| `GET/POST /v1/workspaces/:ws/artifacts/:id/review-requests` | **D1 Direct** | Viewer / Commenter | Lists review requests for a document, or asks a member to review it (`requestedOf`: email or id). |
| `PATCH /v1/workspaces/:ws/review-requests/:reqId` | **D1 Direct** | Commenter | `{ status: "resolved" \| "dismissed" }`. |
| `POST /v1/workspaces/:ws/artifacts/:id/edit-mode` | **DO RPC (`enter/flush`)** | Editor (Human) | Toggles `edit_mode` between `'readonly_comment'` and `'live_yjs'` for on-demand manual editing. |
| `GET /v1/workspaces/:ws/artifacts/:id/revisions` | **D1 Direct** (`?seq=N` via DO/R2) | Viewer / Agent | Lists revision history metadata from D1; fetches specific `unifiedDiff` or snapshot from DO SQLite / R2. |
| `POST /v1/workspaces/:ws/artifacts/:id/assets` | **R2 Stream + D1 Direct** | Editor / Agent | Streams image upload to R2 (`env.ASSETS_BUCKET.put`) and records row in D1 `artifact_assets`. |
| `GET /v1/assets/:assetId` | **Edge Cache + R2 Stream** | Viewer or `is_public=1` | Zero-copy streams R2 image with immutable caching and CSP sandbox headers. |
| `GET /v1/workspaces/:ws/artifacts/:id/ws` | **DO `.fetch()` Upgrade** | Viewer or `is_public=1` | Hibernatable WebSocket for live push notifications (`artifact_updated`, `comment_created`, `session_*`) and opt-in Yjs sync. |

### 7.2 Agent-Native MCP Server Tool Definitions (`@artifact-service/mcp`)

| MCP Tool Name | Input Schema | Purpose in the "Agent Writes, Human Comments" Loop |
| :--- | :--- | :--- |
| `artifact_list` | `{ workspace: string, onlyWithOpenComments?: boolean, folder?: string, unreadOnly?: boolean, needsAgent?: boolean }` | Lists artifacts (newest activity first); `folder` is an id or name, `unreadOnly` uses the caller's read cursor, and `needsAgent` finds documents where an agent is waiting on a human answer. |
| `artifact_read` | `{ workspace: string, artifactId: string, includeOpenComments?: boolean }` | Default `includeOpenComments: true` returns the Markdown with inline `<!-- @comment_start[id="thr_..."] -->` markers, one `<!-- @document_comments -->` header for whole-document threads, plus choice chips and `answered:` lines, and `headSeq`. |
| `artifact_patch` | `{ workspace: string, artifactId: string, baseSeq: number, summaryLabel: string, operations: AgentPatchOperation[], commentActions?: AgentCommentAction[] }` | Updates sections or replaces commented text (`targetCommentId: "thr_..."`), shifts all remaining comment anchors, posts agent replies, and marks addressed threads `resolved` in one atomic call. Whole-document threads are reply/resolve by id only. |
| `artifact_create` | `{ workspace: string, title: string, contentMarkdown: string, isPublic?: boolean, folder?: string }` | Publishes a new artifact (optionally into a folder, id or name) and returns its shareable workspace and public URLs. |
| `artifact_comments` | `{ workspace: string, artifactId: string, action: "list" \| "reply" \| "resolve" \| "create" \| "ask", threadId?: string, bodyMarkdown?: string, quoteExact?: string, anchor?: "range" \| "document", choices?: string[], mentions?: string[] }` | Asks the human a clarifying question, optionally with **choice chips** (`action: "ask"`, 2–6 `choices`), or posts a whole-document message (`anchor: "document"`), without touching the body. |
| `artifact_upload_image` | `{ workspace: string, artifactId: string, filePath: string, altText?: string }` | Streams a local diagram or image to Cloudflare R2 and returns `![alt](/v1/assets/:id)`. |

## 8. Cost & Performance Impact of the Agent-Native Redesign

Comparing the **v2.0 Agent-Native Architecture** against the always-on CRDT architecture for the same workload (`1,000` artifacts, `100,000` monthly human views, `20,000` human comments, `15,000` agent patches, and `5%` opt-in manual human editing sessions):

| Metric | Always-On Yjs CRDT Architecture (v1.2) | Agent-Native Read/Comment Architecture (v2.0) | Improvement |
| :--- | :--- | :--- | :--- |
| **DO Wakeups on Human Read / Comment** | 100,000+ wakeups/month (every page open connects a Yjs sync WebSocket & reads DO SQLite) | **0 wakeups on read/comment** (served from Edge Cache + D1; optional idle push WS hibernates) | **-95% DO Requests & Duration** |
| **Read Latency (P50 / P99 Globally)** | Single-region DO routing latency (`30–180ms` depending on distance to DO host) | **Edge Cache (`< 5ms`) / D1 Read Replica (`< 15ms`)** at the user's nearest Cloudflare PoP | **3x–10x Faster Reads** |
| **Initial Browser JS Bundle Size** | `~280 KB` gzipped (React + CodeMirror 6 + Lezer + Yjs + Shiki) | **`~88 KB` gzipped** (React + Remark/Rehype Reader + Selection Commenter; CM6 + Yjs lazy-loaded) | **-68% Initial Bundle** |
| **LLM Comment Resolution Accuracy** | Agent must match character offsets or search strings separately from comment metadata | **Inline `<!-- @comment_start -->` markers** in `artifact_read` + `targetCommentId` in `artifact_patch` | **Zero Offset Drift** |
| **Estimated Monthly Cloudflare Bill** | `~$5.45 / month` | **`$5.00 / month` flat** (100% within Workers Paid plan included allowances) | **Maximum Headroom** |

## 9. Implementation Roadmap

1. **Milestone 1 — D1 Schema & Stateless Edge Reader/Commenter API:** Deploy the Hono Worker with v1 local JWT auth, agent Bearer token validation, public read-only sharing (`is_public = 1`), direct D1 `artifacts` + `comment_threads` CRUD, and the inline `<!-- @comment_start -->` Markdown annotator for `GET /v1/workspaces/:ws/artifacts/:id?include_inline_comments=true`.
2. **Milestone 2 — `ArtifactCoordinator` DO & Atomic Agent `PATCH` Engine:** Implement `applyAgentPatch()` via native Workers RPC with UTF-16 section/comment-targeted diffing, deterministic comment offset shifting, local DO SQLite `revision_blobs` persistence, D1 batch updating, and hibernatable WebSocket live JSON push events.
3. **Milestone 3 — Local `@artifact-service/mcp` Proxy & R2 Image Pipeline:** Build the Node/Bun MCP server (`artifact_list`, `artifact_read`, `artifact_patch`, `artifact_create`, `artifact_comments`, `artifact_upload_image`) and R2 zero-copy streaming (`/v1/assets/:assetId`) with `caches.default` and CSP sandboxing.
4. **Milestone 4 — Dual-Mode React Client (Default Block Reader + Lazy-Loaded Yjs Edit Mode):** Ship the Cloudflare Pages frontend with the Remark/Rehype Obsidian-block reader, Google Docs-style text-selection commenting (`data-utf16-start`), live WebSocket update morphing, and the on-demand **"Edit"** button that dynamically loads CodeMirror 6 + `y-codemirror.next` (`enterInteractiveEditMode` / `flushInteractiveEditMode`).
5. **Milestone 5 — UI/UX v2 Workspace (Boards 01–07, backend complete in this revision):**
   * **Data:** migration `0003_ui_v2.sql` adds `folders`, `artifact_favorites`, `artifact_reads`, `activity_events`, `review_requests`, `artifact_revisions.lines_added/lines_deleted`, `artifact_search` (FTS5), `comment_threads.anchor_kind/mentions_json` with nullable offsets and quote, and `comment_messages.choices_json/answered_choice`.
   * **API:** folders CRUD, metadata-only `PATCH /artifacts/:id`, favourite/seen routes, `updates`, `needs-you`, `search`, review requests, whole-document comments, mentions, choice answers, enriched list/detail DTOs, and activity recording on every write.
   * **DO:** diffstats on patch and edit-session flush, `artifact_updated` payloads with `fromSeq`/`added`/`deleted`, `session_joined`/`session_left`/`session_agent_merged` broadcasts, and `edit_session_*` activity. No pre-edit agent status endpoint or MCP tool.
   * **MCP:** `artifact_list` filters (`folder`, `unreadOnly`, `needsAgent`), `artifact_create.folder`, and `artifact_comments` document anchors, `ask` with choices, and mentions.
   * **Client:** Board 01 workspace shell, Board 02 conversation pane (patch cards, choice chips, document composer, post-patch toast), Board 03 history diffstats, Board 04 session banner, Boards 05–07 settings/share/mobile.
