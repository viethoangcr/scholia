# Scholia Roadmap & Aims for Future Development

This document captures what is already shipped in Scholia, identifies structural technical debt observed in the current codebase, and lays out near-term and long-term aims for future development.

---

## 1. Current Baseline (Shipped)

All five milestones from the [Agent-Native Architecture Spec](specs/artifact-service-agent-native-spec.md) plus key Phase 2 storage and UX enhancements are implemented:

- **M1 — Stateless API & D1 Control Plane**: Local JWT auth, SHA-256 agent bearer tokens, RBAC (`owner`/`editor`/`commenter`/`viewer`), stateless D1 reads/comments, immutable Edge Cache + ETag public sharing (`/v1/public/*`), and inline `<!-- @comment_start -->` Markdown annotation.
- **M2 — `ArtifactCoordinator` DO & Atomic Patch Engine**: Serialized `applyAgentPatch()` via Workers RPC, fast-forward/conflict detection, deterministic UTF-16 anchor shifting + W3C quote re-anchoring, local DO SQLite `revision_blobs`, and hibernatable WebSocket live push.
- **M3 — `@scholia/mcp` & R2 Asset Pipeline**: Six stdio MCP tools (`artifact_list`, `artifact_read`, `artifact_patch`, `artifact_create`, `artifact_comments`, `artifact_upload_image`), raster magic-byte validation, zero-copy R2 streaming with Edge Cache and CSP sandboxing, and `>1 MB` `r2_overflow` storage.
- **M4 — Dual-Mode React Client**: Parse-only Markdown reader (Obsidian callouts, lazy Shiki/Mermaid/KaTeX, sortable GFM tables, DOM selection commenting) + lazy-loaded CodeMirror 6 + `y-codemirror.next` full Markdown editor (`Write | Split | Preview`, live cursors, 60s idle flush alarm).
- **M5 — UI/UX v2 Workspace (Boards 01–07)**: Folders, favorites, per-user read cursors, activity feed, `Needs you` triage, FTS5 + `LIKE` search (`⌘K`), review requests, whole-document comments (`anchor_kind = 'document'`), agent question choice chips, revision diffstats, and post-patch toasts.
- **Beyond Spec v2.1**:
  - **Phase 2 R2 Revision Archival**: Alarm-driven gzipped archival of old revisions from DO SQLite to R2 (`revisions/{ws}/{artifact}/{seq}.md.gz`) with seamless diff/conflict fallback.
  - **Restore as `seq N`**: Non-destructive revision restore preserving untouched comment anchors.
  - **Appearance & Typography System**: 7 color theme families (14 Light/Dark palettes), 5 font presets, and automated WCAG 2.1 AA contrast guards (`apps/web/src/theme.ts`, `theme.test.ts`).

---

## 2. Engineering Quality & Maintainability Aims

Before adding large new surfaces, prioritize structural cleanliness in the codebase's largest hotspots:

1. **Modularize high-LOC files**:
   - `apps/web/src/pages/Reader.tsx` (~1,625 lines): Split into focused subcomponents (`ReaderHeader`, `TocOutline`, `ConversationPane`, `ThreadCard`, `SelectionComposer`, `MobileCommentSheet`).
   - `apps/api/src/coordinator.ts` (~1,483 lines): Separate revision/archival storage helpers, Yjs session lifecycle, and WebSocket connection/presence helpers into `apps/api/src/coordinator/` submodules while keeping `ArtifactCoordinator` as a clean orchestrator.
   - `apps/web/src/styles/tokens.css` (~1,397 lines): Organize palette definitions into cleanly scoped CSS files (e.g., `styles/palettes/*.css`) imported into `tokens.css`.
   - `apps/web/src/pages/WorkspaceHome.tsx` (~846 lines) and `apps/web/src/pages/EditSession.tsx` (~738 lines): Extract reusable list/filter views and edit toolbar/session-log panels.
2. **Eliminate API contract duplication**:
   - Introduce a lightweight `packages/shared` (or shared DTO/Zod contract module) imported by `apps/api`, `apps/web`, and `packages/mcp` so response shapes, patch operation schemas, and live WS event types cannot drift.
3. **Browser E2E & Bundle Budget Gates in CI**:
   - Add Playwright end-to-end tests covering the seven boards, text-selection commenting, live WS updates, and Yjs collaborative editing.
   - Add a CI check verifying the initial reader JS bundle stays under a strict gzipped size budget (preventing accidental eager imports of CodeMirror, Yjs, Shiki, or Mermaid).

---

## 3. Near-Term Platform & Security Aims

1. **Auth v2 — Cloudflare Access / OIDC & Team Onboarding**:
   - Implement SSO via Cloudflare Access / OIDC using the existing `users.auth_provider = 'cf_access_oidc'` and `users.external_sub` columns.
   - Add workspace invite links/emails (currently `POST /members` requires the invitee's account to already exist), password reset flows, and active session revocation.
2. **Abuse Protection & Security Hardening**:
   - Add Cloudflare Workers Rate Limiting on auth (`/v1/auth/*`), public share endpoints, and asset uploads.
   - Support fine-grained agent token scopes (e.g., restrict a token to specific folders or artifacts, read-only vs patch-only) and token rotation without downtime.
   - Add exportable workspace audit logs built on `activity_events`.
3. **Scale, Consistency & Storage Hygiene**:
   - Adopt **D1 Global Read Replication** with `DB.withSession()` bookmark tokens so global reads hit nearby replicas while guaranteeing read-your-writes consistency right after comments or agent patches.
   - Add **R2 orphan asset garbage collection** (periodic cleanup of uploaded images no longer referenced by any active revision, plus cleanup on soft-deleted artifact purge).
   - Address the Phase 1 search limit for `>1 MB` `r2_overflow` documents (e.g., storing a truncated searchable summary/extract or chunked FTS index alongside R2 overflow).

---

## 4. Mid-to-Long-Term Product & Agent-Native Aims

1. **Event-Driven Agent Loop (Push Instead of Poll)**:
   - Outbound **workspace webhooks** (signed HMAC-SHA256) firing on `comment_created`, `comment_answered`, `review_requested`, or `@agent` mentions so autonomous agents/CI runners wake up automatically when a human leaves feedback.
   - **Remote Streamable HTTP MCP Endpoint** hosted directly on Cloudflare Workers (with OAuth or Bearer auth), alongside publishing `@scholia/mcp` to npm for local CLI agents.
2. **Richer Review & Diff Workflows**:
   - Inline **suggested edits** (GitHub-style suggestion blocks from either humans or agents that accept/apply as an atomic revision).
   - **Comment-on-diff** in Board 03 History and visual side-by-side / semantic rendered diffs.
   - Lightweight **approval / sign-off gates** on documents (e.g., "Approved at `v12` by Hoang").
3. **Interoperability & Workspace Portability**:
   - Bi-directional **Git / GitHub sync** for keeping living specs in Scholia synchronized with repository Markdown files (`docs/`).
   - One-click **Export / Import** (clean Markdown, Markdown with comments, PDF/print stylesheet, ZIP archive per folder/workspace).
   - **Document templates** and nested folders (if workspace scale outgrows one-level folders).
4. **Reader & Mobile Polish**:
   - Offline-capable PWA read cache for pinned/favorite documents.
   - Touch-friendly mobile text-selection commenting improvements and full keyboard shortcut navigation (`j`/`k`, `c`, `e`, `⌘K`) across every board.

---

## 5. Non-Goals & Product Guardrails

Future features must **not** compromise Scholia's core product thesis:

- **No always-on CRDT on the read path**: Default reading and commenting must remain 100% stateless (D1 + Edge Cache, zero DO wakeup).
- **No per-block proprietary document format**: Canonical content stays portable plain Markdown with deterministic UTF-16 anchors.
- **No pre-edit "agent is typing" protocol**: Avoid noisy transient agent presence endpoints; communicate agent changes through crisp post-patch revisions, diffs, and toasts.
- **No heavy default client payload**: Never compromise reader load speed for editor or niche formatting features.
