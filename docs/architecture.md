# Scholia Architecture, Structure & Project Layout

This document describes how the Scholia repository is organized, how each package works internally, and how data flows across the Cloudflare platform.

For the original design specification, see [docs/specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md) and the visual reference [docs/specs/artifact-service-ui-ux.html](specs/artifact-service-ui-ux.html).

---

## 1. Repository Layout

Scholia is a **pnpm monorepo** running on **Node.js 26**, **pnpm 12.23.0**, and **TypeScript 7** (ES modules, strict mode).

```text
scholia/
├── AGENTS.md                        # Concise agent rules, invariants, and doc routing
├── README.md                        # Quickstart, commands, and CI/deploy overview
├── mise.toml                        # Pinned Node.js 26 + pnpm 12.23.0 toolchain
├── package.json                     # Workspace root scripts (dev, lint, typecheck, test, build, deploy)
├── pnpm-workspace.yaml              # Workspace packages: apps/*, packages/*
├── biome.json                       # Formatter & linter configuration (excludes docs/specs)
├── tsconfig.base.json               # Shared strict TS7 compiler options
├── .github/
│   ├── dependabot.yml               # Weekly dependency update config
│   └── workflows/ci.yml             # Verify (PR + main) and Cloudflare production deploy jobs
├── docs/
│   ├── README.md                    # Documentation index & "when to read what" guide
│   ├── architecture.md              # This file — system topology, layout, module map
│   ├── development-guidelines.md    # Coding, testing, security, styling, and git conventions
│   ├── roadmap.md                   # Current state, tech debt, and future development aims
│   └── specs/                       # Immutable design source of truth (do not edit unless asked)
│       ├── artifact-service-agent-native-spec.md
│       └── artifact-service-ui-ux.html
├── apps/
│   ├── api/                         # @scholia/api — Cloudflare Worker (Hono) + ArtifactCoordinator DO
│   └── web/                         # @scholia/web — Vite + React 19 SPA (Cloudflare Pages)
├── packages/
│   └── mcp/                         # @scholia/mcp — Stdio MCP server for AI agents
└── scripts/
    ├── cf-deploy-config.mjs         # Generates gitignored apps/api/wrangler.deploy.json
    ├── cf-provision.mjs             # Idempotent R2 bucket & Pages custom-domain provisioning
    └── cf-scripts.test.mjs          # Unit tests for deploy/provision scripts
```

---

## 2. System Topology & Core Data Flows

Scholia is built around the **"Agent Writes → Human Reads & Comments → Agent Resolves"** loop on Cloudflare:

- **Cloudflare Pages (`apps/web`)**: Serves the dual-mode React SPA. Default visits load only the lightweight reader + selection commenter; CodeMirror 6 + Yjs load lazily only when a human clicks **Edit**.
- **Cloudflare Worker (`apps/api`, Hono)**: Stateless API gateway handling auth/RBAC, direct D1 reads/comments/search/feeds, Edge Cache (`caches.default`) for public views and assets, zero-copy R2 image streaming, and Workers RPC / WebSocket routing to Durable Objects.
- **Cloudflare D1 (`DB`)**: Canonical global SQLite store holding users, workspaces, memberships, hashed agent tokens, canonical `artifacts.content_markdown` + monotonic `head_seq`, comment threads/messages, folders, favorites, read cursors, activity feed, review requests, revision metadata, asset metadata, and FTS5 search index (`artifact_search`).
- **Durable Object (`ArtifactCoordinator`)**: One SQLite-backed DO instance per `artifact.id` (`env.ARTIFACT_COORDINATOR.getByName(artifactId)`). Used **only** for writes (`applyAgentPatch`, artifact creation/restore), opt-in interactive Yjs edit sessions (`enterInteractiveEditMode` / `flushInteractiveEditMode`), historical revision lookup/archival, and hibernatable WebSocket live push.
- **Cloudflare R2 (`ASSETS_BUCKET`)**: Stores three object prefixes:
  - `images/{workspaceId}/{artifactId}/{assetId}.{ext}` — uploaded raster images.
  - `blobs/{workspaceId}/{artifactId}/{seq}.md` — overflow bodies exceeding `1,000,000` bytes (`content_storage = 'r2_overflow'`).
  - `revisions/{workspaceId}/{artifactId}/{seq}.md.gz` — gzipped cold revision snapshots tiered out of DO SQLite via DO Alarm (default after 7 days).
- **Local MCP Server (`packages/mcp`)**: Stdio Model Context Protocol server translating agent tool calls into authenticated Bearer-token HTTPS requests against `/v1/workspaces/:ws/artifacts/...`.

### Traffic Split

| Path                                                                                           | Execution                                                                    |           Wakes DO?            |
| :--------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------- | :----------------------------: |
| Artifact reads, public views (`/v1/public/*`), search, feeds, folders, favorites, read cursors | Worker → Edge Cache / D1                                                     |             **No**             |
| Comment create / reply / resolve / reopen / answer choice                                      | Worker → D1 batch (+ `waitUntil` WS push only if `live_viewers > 0`)         | **Only if live viewers exist** |
| Metadata-only `PATCH /artifacts/:id` (`title`, `folderId`)                                     | Worker → D1                                                                  |             **No**             |
| Agent `PATCH /artifacts/:id` (`operations[]`, `commentActions[]`)                              | Worker → DO RPC `applyAgentPatch` → DO SQLite + D1 batch + WS push           |            **Yes**             |
| Human **Edit** mode (`live_yjs`)                                                               | Browser WS ↔ DO (`y-protocols/sync` + `ephemeral_yjs_updates`) → flush to D1 |            **Yes**             |
| Image upload & download (`/v1/assets/:id`)                                                     | Worker → R2 + Edge Cache + D1                                                |             **No**             |

### Deployment Topologies

`scripts/cf-deploy-config.mjs` supports two mutually exclusive production topologies:

1. **Same-Origin (Recommended)**: `CLOUDFLARE_ROUTE_HOST` and `CLOUDFLARE_PAGES_DOMAIN` point to the same hostname (e.g., `scholia.example.com`). Worker zone routes claim `/v1/*` and `/health`; Cloudflare Pages serves everything else. Cookies stay `SameSite=Lax` and `VITE_API_URL` stays empty.
2. **Separate Hosts**: `CLOUDFLARE_CUSTOM_DOMAIN` assigns a dedicated API host (e.g., `api.example.com`), while Pages runs on `WEB_URL`. Cross-origin requests use `ALLOWED_ORIGIN` CORS/CSRF rules and `SameSite=None; Secure` session cookies.

---

## 3. Package Deep Dives

### 3.1 `apps/api` — Cloudflare Worker & Durable Object

```text
apps/api/
├── wrangler.jsonc              # Committed generic config (placeholder D1 UUID, no routes)
├── migrations/
│   ├── 0001_initial.sql        # Core tables: users, workspaces, members, tokens, artifacts, comments, revisions, assets
│   ├── 0002_live_viewers.sql   # Adds artifacts.live_viewers for skipping DO wakeups on idle comments
│   └── 0003_ui_v2.sql          # Folders, favorites, reads, activity, review_requests, diffstats, doc comments, choices, FTS5
├── src/
│   ├── index.ts                # Hono app bootstrap, CORS, route mounting, error handler, DO export
│   ├── env.ts                  # Cloudflare Env bindings + D1 row & domain TypeScript interfaces
│   ├── auth.ts                 # Bearer token + JWT cookie auth, CSRF origin guard, workspaceAccess, requireRole
│   ├── http.ts                 # HttpError class, JSON body parsing & Zod validation helpers
│   ├── content.ts              # D1 inline vs R2 overflow (>1 MB) content read/write helpers
│   ├── repo.ts                 # Shared D1 queries (findArtifact, readArtifactWithComments, URL builders)
│   ├── dto.ts                  # API response DTO mappers (artifactDto, threadDto, revisionDto, activityDto)
│   ├── coordinator.ts          # ArtifactCoordinator DO: patch engine, Yjs sessions, WS hibernation, R2 archival
│   ├── routes/
│   │   ├── auth.ts             # /v1/auth (signup/login/logout) and /v1/me
│   │   ├── workspaces.ts       # Workspace CRUD, members, agent tokens, /attention, mounts nested routes
│   │   ├── artifacts.ts        # Artifact CRUD, metadata vs agent PATCH dispatch, share, edit-mode, revisions, restore, WS upgrade
│   │   ├── comments.ts         # Comment thread list/create/reply/resolve/reopen/answerChoice
│   │   ├── folders.ts          # Workspace folder CRUD (one level deep)
│   │   ├── reviews.ts          # Review requests list/create/resolve/dismiss
│   │   ├── updates.ts          # Board 01 feeds: /updates, /needs-you, /search (FTS5 + escaped LIKE)
│   │   ├── public.ts           # Unauthenticated /v1/public/artifacts/:slugOrId with immutable Edge Cache + ETag
│   │   └── assets.ts           # Image upload to R2 + zero-copy authorized streaming via /v1/assets/:assetId
│   └── lib/
│       ├── activity.ts         # Activity event statement builder & active editor aggregation
│       ├── annotate.ts         # Injects <!-- @comment_start --> & <!-- @document_comments --> markers for artifact_read
│       ├── crypto.ts           # WebCrypto SHA-256, byteLength, PBKDF2-SHA256 password hashing (100k iterations)
│       ├── ids.ts              # UUIDv7, prefixed IDs (agt_, thr_), slugs, cryptographic random strings
│       ├── images.ts           # Raster magic-byte sniffing (PNG, JPEG, GIF, WebP, AVIF)
│       ├── listing.ts          # Shared SQL query builder for enriched artifact listings & updates feed
│       ├── markdown.ts         # Heading path parsing, section bounds, W3C TextQuoteSelector matching & context
│       ├── patch.ts            # Pure agent patch operation engine, UTF-16 splice math & deterministic offset shifting
│       ├── stats.ts            # Line-level diffstat computation (lines_added / lines_deleted)
│       └── yjs.ts              # Yjs sync protocol framing, relative/absolute anchor conversion, spliceText
└── test/
    ├── apply-migrations.ts     # Vitest setup applying D1 migrations to Miniflare
    ├── helpers.ts              # Shared HTTP/auth/fixture test helpers
    ├── api.test.ts             # Auth, workspaces, RBAC, stateless CRUD, public cache
    ├── patch.test.ts           # Atomic patches, fast-forward/conflicts, comment shifting, orphaning
    ├── edit-mode.test.ts       # Yjs edit mode entry/sync/flush, concurrent agent merges, WS events
    ├── assets.test.ts          # Image upload validation, R2 streaming, authorization, caching
    ├── ui-v2.test.ts           # Folders, favorites, reads, updates, needs-you, search, reviews, doc comments, choices
    └── gaps.test.ts            # R2 revision archival, restore-as-seq-N, cookie SameSite & edge cases
```

#### Inside `ArtifactCoordinator` (`apps/api/src/coordinator.ts`)

- **Embedded SQLite Schema**: `coord_meta` (singleton), `revision_blobs` (clustered `seq INTEGER PRIMARY KEY` storing snapshots & unified diffs), `ephemeral_yjs_updates` (populated only during `live_yjs`, truncated on flush).
- **Write Serialization**: Uses an explicit `#serialized` promise-chain mutex because Durable Object input gates do not stay locked across async D1/R2 awaits.
- **Conflict & Fast-Forward Detection**: When `baseSeq < headSeq`, compares target ranges against diffs since `baseSeq` (fetching archived snapshots from R2 if needed). Non-overlapping edits fast-forward cleanly; overlapping edits return HTTP `409` with conflict metadata.
- **Hibernatable WebSockets**: Constructor sets `setWebSocketAutoResponse("ping" → "pong")`. Sockets carry hibernatable attachments (`SocketAttachment`) and tags (`access:public`, `access:member`, `user:<id>`). Only `0 ↔ 1` viewer transitions update `artifacts.live_viewers` in D1.
- **Alarms**: Handle two lifecycle timers — flushing idle `live_yjs` sessions after 60s of inactivity (`EDIT_IDLE_MS`) and archiving non-head revisions older than 7 days (`ARCHIVE_AFTER_MS`, overridable via `REVISION_ARCHIVE_AFTER_SECONDS`) to gzipped R2 objects.

---

### 3.2 `apps/web` — Dual-Mode React 19 Client

```text
apps/web/
├── index.html                  # HTML entry point
├── vite.config.ts              # Vite 8 + Tailwind v4 + React plugin; dev proxy /v1 (incl. WS) & /health -> :8787
└── src/
    ├── main.tsx                # React mount & root stylesheet imports
    ├── App.tsx                 # Top-level route matcher; eagerly loads only Reader & PublicReader, lazy-loads all other pages
    ├── router.tsx              # Lightweight History API router (useSyncExternalStore, match, navigate, Link)
    ├── api.ts                  # Typed fetch client, ApiError, DTO interfaces, asset/WS URL helpers
    ├── shell.tsx               # AppRail, workspace chrome, ⌘K search modal, shell info hook
    ├── ui.tsx                  # Shared primitives (Avatar, Badge, timeAgo, formatBytes, copyText, Tailwind class recipes)
    ├── theme.ts                # 7 color palettes (14 Light/Dark themes), 5 font presets, WCAG 2.1 AA contrast guards
    ├── theme.test.ts           # Automated WCAG contrast & token verification across all palettes
    ├── components/
    │   ├── Select.tsx          # Accessible custom dropdown component
    │   └── ThemePicker.tsx     # Appearance & typography switcher popover
    ├── pages/                  # Maps to the 7 boards in docs/specs/artifact-service-ui-ux.html
    │   ├── WorkspaceHome.tsx   # Board 01 — folders, Updates/Favourites/Recent, filter chips, Needs you, ⌘K search
    │   ├── Reader.tsx          # Board 02 & 07 — reader, TOC outline with comment ticks, conversation pane, mobile sheet
    │   ├── History.tsx         # Board 03 — revision timeline, author badges, diffstats, unified/rendered diff, restore
    │   ├── EditSession.tsx     # Board 04 — Write | Split | Preview editor, live session banner, remote cursors (lazy)
    │   ├── Settings.tsx        # Board 05 — workspace members & agent token management (lazy)
    │   ├── SharePopover.tsx    # Board 06 — workspace link, public toggle, copy artifact ID (lazy)
    │   ├── PublicReader.tsx    # Unauthenticated /p/:slug read-only document view
    │   └── Login.tsx           # Local email/password sign-in, sign-up & workspace onboarding (lazy)
    ├── reader/                 # Default Read & Comment Engine
    │   ├── pipeline.ts         # Direct micromark + mdast-util-to-hast pipeline, Obsidian callouts, offset-preserving highlight slicing, lazy math
    │   ├── pipeline.test.ts    # Unit tests for Markdown parsing, callouts, and highlight range slicing
    │   ├── hast-react.ts       # HAST-to-React element renderer
    │   ├── MarkdownView.tsx    # Block components: callouts, lazy Shiki code blocks, sortable GFM tables, lazy Mermaid, lazy KaTeX, R2 lightbox
    │   ├── selection.ts        # DOM Selection -> exact UTF-16 source offsets + W3C quote context via data-utf16-start/end
    │   ├── live.ts             # WebSocket hook for live push events & presence
    │   └── katex.ts            # Lazy KaTeX loader wrapper
    ├── editor/                 # Lazy-Loaded Collaborative Editor Engine (loaded only on "Edit")
    │   ├── cm6-markdown.ts     # Full Markdown CodeMirror 6 setup, slash commands, @mentions, comment anchor marks, image drop
    │   ├── yjs-provider.ts     # WebSocket y-protocols/sync client with 75ms Y.mergeUpdates batching & awareness
    │   ├── anchors.ts          # Maps comment offsets / Y.RelativePosition into CodeMirror decorations
    │   ├── table.ts            # Cursor-aware GFM table editing (add row/column, format)
    │   └── table.test.ts       # Unit tests for table editing helpers
    └── styles/
        ├── tokens.css          # Tailwind v4 @theme + 7 palettes × Light/Dark + 5 font preset CSS variables
        ├── prose.css           # Document typography, callouts, code blocks, tables, comment highlights
        └── editor.css          # CodeMirror 6 & Yjs remote cursor styles
```

#### Frontend Performance Architecture

- **Minimal Default Bundle**: `App.tsx` eagerly imports only `Reader` and `PublicReader`. `WorkspaceHome`, `History`, `EditSession`, `Settings`, `Login`, and `SharePopover` use `React.lazy()`.
- **Parse-Only Markdown**: `reader/pipeline.ts` calls `micromark` + `mdast-util-from-markdown` + `mdast-util-to-hast` directly (avoiding `unified`/`remark` serializers that the reader never uses).
- **Feature-Triggered Lazy Imports**: `shiki`, `mermaid`, `katex`, and `micromark-extension-math`/`mdast-util-math` are dynamically imported only when a document actually contains code blocks, Mermaid fences, or `$` math delimiters.
- **Persistent Editor Mount**: In `EditSession.tsx`, switching between **Write | Split | Preview** hides/shows panes via CSS rather than unmounting CodeMirror, keeping the live Yjs session intact.

---

### 3.3 `packages/mcp` — Stdio MCP Server

```text
packages/mcp/
├── tsconfig.build.json         # Emits ESM JS + declarations to dist/
└── src/
    ├── index.ts                # CLI entrypoint parsing --api-url, --token, --workspace / SCHOLIA_* env vars + StdioServerTransport
    ├── api.ts                  # Minimal fetch client with Bearer auth, workspace default resolution, ScholiaApiError
    ├── server.ts               # Registers the 6 MCP tools on McpServer
    └── api.test.ts             # Unit tests for CLI/API client and tool handlers
```

**Registered MCP Tools**:

1. `artifact_list` — list artifacts with `onlyWithOpenComments`, `folder`, `unreadOnly`, `needsAgent` filters.
2. `artifact_read` — fetch Markdown + `headSeq`; defaults to `includeOpenComments: true` returning inline `<!-- @comment_start -->` markers and `<!-- @document_comments -->` header block.
3. `artifact_patch` — atomic content operations (`replace_section`, `insert_after_heading`, `replace_text`, `append`, including `targetCommentId`) + `commentActions` (reply/resolve/reopen).
4. `artifact_create` — create a new artifact (optionally public and/or in a folder) and return workspace/public URLs.
5. `artifact_comments` — `list`, `create`, `reply`, `resolve`, or `ask` (with 2–6 choice chips and optional `anchor: "document"` + `mentions`).
6. `artifact_upload_image` — upload a local raster image via multipart form data to R2 and return `![alt](/v1/assets/:id)`.

---

## 4. Key Architectural Invariants

All changes must preserve these system invariants (also summarized in [AGENTS.md](../AGENTS.md)):

1. **Stateless reads & comments**: `GET` artifacts, public views, feeds, search, and comment CRUD hit D1/Edge Cache directly and never wake the DO (except non-blocking `waitUntil` WS fan-out when `live_viewers > 0`).
2. **DO for writes & live sessions only**: Mutations to document content (`applyAgentPatch`, `createArtifact`, `restoreRevision`) and `live_yjs` sessions serialize through `ArtifactCoordinator`.
3. **D1 is canonical**: `artifacts.content_markdown` (or `r2_overflow_key` when `> 1 MB`) + monotonic `head_seq` is the source of truth.
4. **Deterministic UTF-16 anchors**: Range comment threads store UTF-16 offsets (`start_offset_utf16`, `end_offset_utf16`) plus W3C `quote_exact`/`quote_prefix`/`quote_suffix`. Every edit shifts or re-anchors open threads deterministically. `anchor_kind = 'document'` threads store `NULL` offsets and quote and never shift.
5. **Atomic agent patches**: Text `operations[]` and `commentActions[]` commit together and increment `head_seq` once.
6. **Lazy heavy client bundles**: CodeMirror 6, Yjs, Shiki, Mermaid, and KaTeX never enter the initial reader bundle.
7. **No pre-edit "agent is typing" signal**: Agent edits surface via post-patch `artifact_updated` toasts and `session_agent_merged` banners after commit.
8. **Zero secrets or personal Cloudflare IDs in git**: `apps/api/wrangler.jsonc` always keeps the placeholder D1 UUID and no routes; real deployment config is generated into gitignored `apps/api/wrangler.deploy.json`.
