# Scholia Architecture & Layout

High-level package boundaries, Cloudflare runtime responsibilities, and system invariants. For exact schemas and API/MCP contracts, see [docs/specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md).

## Workspace Boundaries

Scholia is a pnpm monorepo with three packages plus deployment scripts and docs:

- **`apps/api`** (`@scholia/api`) — Cloudflare Worker (Hono) and the `ArtifactCoordinator` Durable Object. Owns authentication/RBAC, stateless D1 reads and comments, R2 asset proxy, WebSocket upgrades, atomic agent patching, revision history, and opt-in Yjs session coordination.
- **`apps/web`** (`@scholia/web`) — Vite + React SPA deployed to Cloudflare Pages. Owns the default lightweight Markdown reader/commenter, workspace views, theming, and the lazy-loaded CodeMirror 6 + Yjs editor.
- **`packages/mcp`** (`@scholia/mcp`) — Local stdio MCP server translating agent tool calls into authenticated API requests.
- **`scripts/`** — Deployment config generation and idempotent Cloudflare resource provisioning.
- **`docs/`** — Living engineering guides and read-only design specifications (`docs/specs/`).

## System Model & Storage Tiers

Scholia optimizes for the **Agent Writes → Human Reads & Comments → Agent Resolves** loop:

- **Cloudflare Pages** serves the SPA. Default loads ship only the reader and selection commenter; heavy editing and rendering capabilities load on demand.
- **API Worker (Hono)** handles the stateless fast path: auth/CSRF, direct D1 reads/comments/feeds/search, Edge Cache (`caches.default`) for public views and assets, and zero-copy R2 asset streaming.
- **Cloudflare D1** is the canonical store for workspace metadata, canonical Markdown (`content_markdown`), monotonic `head_seq`, comment anchors/threads, activity, revision metadata, and full-text search.
- **`ArtifactCoordinator` Durable Object** (one instance per artifact) handles only serialized document writes (create, atomic agent patch, restore), opt-in `live_yjs` collaborative sessions, revision snapshots/archival, and hibernatable WebSocket live push.
- **Cloudflare R2** stores uploaded images, `>1 MB` overflow document bodies (`r2_overflow`), and archived cold revision snapshots.

### Request Routing Principle

| Workload                                             | Path                                                             |      Wakes Durable Object?      |
| :--------------------------------------------------- | :--------------------------------------------------------------- | :-----------------------------: |
| Reads, public views, feeds, search, metadata updates | Worker → Edge Cache / D1                                         |              Never              |
| Comment CRUD & agent question answers                | Worker → D1 (+ async WS push only if live viewers are connected) | Only when viewers are connected |
| Document content writes (agent patch, restore)       | Worker → DO RPC → DO SQLite + D1 batch + WS push                 |               Yes               |
| Human collaborative edit mode                        | Browser WS ↔ DO (`live_yjs`) → flush back to D1                  |               Yes               |
| Image uploads & downloads                            | Worker → R2 + Edge Cache + D1                                    |              Never              |

### Deployment Topologies

Deployment config is generated at deploy time from the generic committed Wrangler config plus environment secrets/vars:

- **Same-origin (recommended):** Worker zone routes claim `/v1/*` and `/health` on the web host while Pages serves the rest, keeping session cookies first-party (`SameSite=Lax`).
- **Separate hosts:** Worker owns a dedicated API custom domain and enforces `ALLOWED_ORIGIN` CORS/CSRF with cross-site secure cookies.

## Core Invariants

1. **Reads and comments stay stateless.** Never route reads, public views, or comment CRUD through the Durable Object.
2. **The DO owns content writes and live sessions only.** All concurrent content mutations serialize through `ArtifactCoordinator`.
3. **D1 is canonical.** `content_markdown` (with automatic `r2_overflow` above 1 MB) and monotonic `head_seq` are the source of truth.
4. **Comment anchors stay deterministic.** Range threads use UTF-16 offsets plus W3C text-quote context and shift on every content edit; whole-document threads (`anchor_kind = 'document'`) carry null offsets/quote and never shift.
5. **Agent patches are atomic.** Content operations and comment actions (reply/resolve/reopen) commit together and bump `head_seq` once.
6. **Heavy client code stays lazy.** CodeMirror 6, Yjs, syntax highlighting, diagrams, and math must never enter the initial reader bundle.
7. **No pre-edit "agent is typing" signals.** Communicate agent changes after commit via revision diffs, toasts, and edit-session merge banners.
8. **No secrets or real Cloudflare IDs in git.** Keep the committed Wrangler config generic and inject real IDs/routes at deploy time.
