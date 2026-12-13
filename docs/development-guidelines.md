# Scholia Development Guidelines

Practical engineering standards, conventions, and verification steps for contributing to Scholia across `apps/api`, `apps/web`, `packages/mcp`, and `scripts/`.

---

## 1. Environment & Local Setup

- **Toolchain**: Node.js `26` and pnpm `12.23.0` pinned in `mise.toml`. Run `mise install` (and use `mise exec -- <cmd>` if your shell shims are stale).
- **Local secrets**:
  - Copy `.env.example` → `.env` for Cloudflare deploy/provisioning values (optional for purely local dev).
  - Copy `apps/api/.dev.vars.example` → `apps/api/.dev.vars` and set `JWT_SECRET` (e.g., `openssl rand -hex 32`).
- **Bootstrap**:

  ```bash
  pnpm install
  pnpm db:migrate      # Applies apps/api/migrations/* to local Miniflare D1
  pnpm dev             # Starts API (:8787) and Web (:5173, proxies /v1 + WS + /health)
  ```
- **Never commit** `.env`, `.dev.vars`, `apps/web/.env`, `apps/api/.dev.vars`, `apps/api/wrangler.deploy.json`, or real Cloudflare account/D1 IDs.

---

## 2. TypeScript, Formatting & Code Style

- **Strict TypeScript 7** (`tsconfig.base.json`):
  - `strict: true`, `noUncheckedIndexedAccess: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `verbatimModuleSyntax: true`, `isolatedModules: true`.
  - Always use `import type` for type-only imports (`verbatimModuleSyntax`).
  - Handle `undefined` from indexed array/record access explicitly instead of unsafe `!` assertions.
  - **No `any`** unless strictly unavoidable, and only with a brief comment explaining why.
- **Biome** (`biome.json`):
  - 2-space indentation, 120-character line width, double quotes, semicolons always.
  - Run `pnpm lint` to check and `pnpm format` to auto-fix before opening a PR.
  - Biome ignores `docs/specs` — do not edit spec files unless explicitly requested.
- **Pure helpers first**:
  - Keep non-trivial logic (UTF-16 offset math, Markdown parsing/annotation, quote matching, diffstats, image sniffing, theme WCAG contrast math, deploy config transforms) in small, pure modules under `src/lib/` (API) or co-located helper files (Web) so they can be unit-tested without spinning up full infrastructure.
- **Keep changes minimal and cohesive**:
  - Match existing patterns in the file you touch. Avoid introducing new heavy dependencies when the platform (WebCrypto, `CompressionStream`, History API, native `fetch`) or an existing dependency already covers the need.

---

## 3. Backend Guidelines (`apps/api`)

### 3.1 Stateless vs. Durable Object Boundary

- **Default to stateless D1**: Reads, public shares, listings, feeds (`/updates`, `/needs-you`, `/search`), folders, favorites, read cursors, review requests, metadata-only artifact updates (`title`, `folderId`), and comment CRUD must execute directly in the Hono Worker against D1 (and `caches.default` where cacheable).
- **Never wake the DO on reads**: When commenting or mutating metadata, only invoke `stub.broadcastEvent(...)` inside `c.executionCtx.waitUntil(...)` **if** `artifact.live_viewers > 0`.
- **Route document writes through `ArtifactCoordinator`**: Creating an artifact, applying agent patches (`operations[]` / `commentActions[]`), restoring a revision, and entering/flushing `live_yjs` edit sessions must go through DO RPC.

### 3.2 Durable Object Rules (`apps/api/src/coordinator.ts`)

- **Serialize async writes explicitly**: Durable Object input gates do not stay locked across `await` calls to D1 or R2. Wrap every state-mutating RPC method in `#serialized(async () => { ... })`.
- **Consume SQLite cursors synchronously**: Always call `.toArray()` or `.one()` on `this.ctx.storage.sql.exec(...)` **before** any `await` boundary.
- **Use `transactionSync()` for atomic local DO writes** (e.g., writing `revision_blobs` + updating `coord_meta`).
- **Avoid redundant SQLite indexes**: `revision_blobs` uses clustered `seq INTEGER PRIMARY KEY`, and `ephemeral_yjs_updates` uses `id INTEGER PRIMARY KEY` (no `AUTOINCREMENT`, no extra secondary index) to minimize billable `rows_written`.
- **Preserve WebSocket hibernation**: Keep `setWebSocketAutoResponse("ping" → "pong")` in the constructor, store reconnectable socket state in `ws.serializeAttachment(...)` (`SocketAttachment`), and tag sockets with `access:public` or `access:member` + `user:<id>` so `revokeConnections` works immediately when permissions or `is_public` change.
- **Keep RPC payloads flat & serializable**: Avoid passing class instances or deeply nested unserializable errors across Workers RPC; follow the `JsonObject` / `AgentPatchResult` pattern.

### 3.3 D1 Queries & Schema Migrations

- **Forward-only numbered migrations**: Add new schema changes as `apps/api/migrations/000N_<description>.sql` (never edit already-applied migrations). Verify locally with `pnpm db:migrate` and via `pnpm test` (which loads all files from `./migrations`).
- **Batch related writes**: Combine multi-table writes (e.g., inserting a comment thread + initial message + `activity_events` row + updating `artifacts.open_comment_count`) into a single `env.DB.batch([...])` call.
- **Use `WITHOUT ROWID`** on composite primary-key join tables (`workspace_members`, `artifact_favorites`, `artifact_reads`).
- **Protect `LIKE` queries**: Escape `%`, `_`, and `\` with `ESCAPE '\'` when searching comments or names.
- **Handle `r2_overflow` (`> 1 MB`)**: Always read/write canonical bodies through `readContent()` / `storeContent()` in `apps/api/src/content.ts`. `'r2_overflow'` is the sole overflow storage enum value (never `'r2'`). Note that FTS5 indexes only the title for overflowed bodies.
- **Keep `activity_events` accurate**: Every user/agent write (create, patch, comment, answer, review, share, edit session lifecycle) should append an activity row using `activityStatement()` in the same D1 batch.

### 3.4 Validation, Errors, Auth & Security

- **Validate all inputs with Zod**: Use `parseJson(c, schema)` / `parseJsonValue(value, schema)` from `apps/api/src/http.ts`. Reject invalid payloads with `422 validation_failed`.
- **Throw `HttpError`** with stable machine-readable error codes (`not_found`, `unauthorized`, `forbidden`, `conflict`, `slug_taken`, etc.). Never leak internal stack traces to clients.
- **Preserve RBAC non-leakage**: `requireRole(min, { humanOnly })` returns `401` when unauthenticated, `404` when not a workspace member (avoiding workspace/artifact existence leaks), and `403` when authenticated as a member whose role is insufficient.
- **Role hierarchy**: `viewer < commenter < editor < owner`. Agent tokens cannot hold `owner` and are blocked from `humanOnly: true` endpoints (member management, token creation/revocation, favorites, read cursors, interactive edit mode).
- **CSRF & Cookies**: Cookie-authenticated non-GET requests enforce `Origin` checks against `ALLOWED_ORIGIN` / same-origin. Use `sessionSameSite()` so same-origin deploys use `SameSite=Lax` and cross-origin deploys use `SameSite=None; Secure`.
- **Credentials & Assets**:
  - Store only SHA-256 hashes of agent tokens (`agent_tokens.token_sha256`); return the plaintext `agt_live_*` secret once at creation.
  - Password hashing uses WebCrypto PBKDF2-SHA256 at 100,000 iterations (Workers cap) with constant-time verification.
  - Image uploads (`apps/api/src/routes/assets.ts`) must enforce `MAX_ASSET_BYTES` (10 MB), validate raster magic bytes via `sniffImageType()` (never trust client `Content-Type` or allow raw SVG), authorize **before** reading `caches.default`, stream `object.body` zero-copy, and attach `Content-Security-Policy: ... sandbox` + `X-Content-Type-Options: nosniff`.

---

## 4. Frontend Guidelines (`apps/web`)

### 4.1 Bundle Budget & Lazy Loading

- **Keep the default reader bundle lean**: `App.tsx` eagerly imports only `Reader` and `PublicReader`. Any new route or heavy modal/popover must use `React.lazy()`.
- **Never eagerly import editor or heavy rendering libraries**:
  - `codemirror`, `@codemirror/*`, `yjs`, `y-codemirror.next`, `y-protocols` must only be imported under `apps/web/src/editor/` and `apps/web/src/pages/EditSession.tsx`.
  - `shiki`, `mermaid`, `katex`, and `micromark-extension-math`/`mdast-util-math` must stay dynamically imported only when a document needs them.
- **Keep Markdown parsing parse-only**: `reader/pipeline.ts` intentionally uses `micromark` + `mdast-util-from-markdown` + `mdast-util-to-hast` directly rather than pulling in full `unified`/`remark` serializer pipelines.

### 4.2 Styling, Design Tokens & Theming

- **Use semantic tokens only**: Style components with Tailwind v4 utilities backed by `@theme` CSS custom properties in `apps/web/src/styles/tokens.css` (`bg-paper`, `bg-surface`, `text-ink`, `text-muted`, `border-line`, `bg-indigo`, etc.) or `var(--color-*)` / `var(--font-*)`. **Do not hardcode raw hex colors** in JSX/TSX components.
- **Support all 7 color palettes × 2 modes (14 themes) and 5 font presets**:
  - Palettes (`scholia`, `catppuccin`, `rose-pine`, `tokyo-night`, `gruvbox`, `flexoki`, `nord`) and fonts (`geist`, `editorial`, `humanist`, `plex`, `mono`) are managed via `data-theme`, `data-palette`, and `data-font` on `document.documentElement` (`apps/web/src/theme.ts`).
  - Every new or modified palette token must meet **WCAG 2.1 AA contrast** (`>= 4.5:1` for text/ink tokens, `>= 3:1` for UI accents). Verify with `apps/web/src/theme.test.ts`.
  - Syntax highlighting tokens in `MarkdownView.tsx` must pass through `ensureReadableTokenColor()` against `--color-code-bg`.
- **Co-locate reusable class recipes** in `apps/web/src/ui.tsx` (`btnPrimary`, `btnOutline`, `btnDark`, `field`, `card`, `chipOn`/`chipOff`) instead of duplicating long utility chains.

### 4.3 Reader, Comment Anchors & Editor Rules

- **Preserve UTF-16 source offset mapping**: Any change to `reader/pipeline.ts`, `remarkCallouts`, or `hast-react.ts` must keep `data-utf16-start` / `data-utf16-end` attributes accurate so DOM text selection maps cleanly back to `content_markdown` UTF-16 offsets (`reader/selection.ts`).
- **Distinguish range vs. document threads**: `anchorKind === "document"` threads have `null` offsets and `null` `quoteExact` — render them in the Conversation pane without attempting to highlight text in the document body.
- **Keep CodeMirror mounted in `EditSession`**: Switching between **Write | Split | Preview** must toggle visibility/layout rather than unmounting `EditorView`, so the active Yjs WebSocket session and undo stack are preserved.
- **No pre-edit agent status UI**: Surface agent updates via post-patch toasts (`artifact_updated`) and edit-session merge banners (`session_agent_merged`).

---

## 5. MCP Server Guidelines (`packages/mcp`)

- **Stay in sync with API contracts**: When adding filters, fields, or actions to `/v1/workspaces/:ws/artifacts*` or `/comments*`, update `packages/mcp/src/server.ts` and `packages/mcp/src/api.test.ts` in the same PR.
- **Keep tool descriptions LLM-friendly**: Clearly document `headSeq` → `baseSeq`, `targetCommentId` preference, `anchor: "document"` vs `"range"`, and `action: "ask"` choice chips so agents use tools accurately on the first attempt.
- **Never crash stdio transport**: Wrap every tool handler in `safe(...)` so API and validation errors return structured MCP `isError: true` text results via `describeError()`.
- **ESM relative imports**: Because `packages/mcp` compiles with `tsc` (`tsconfig.build.json`) to Node ESM, keep explicit `.js` extensions on relative imports inside `packages/mcp/src/`.

---

## 6. Testing & Verification

### Test Suites

- **`apps/api`**: Runs on Vitest + `@cloudflare/vitest-plugin` against real Miniflare Workers, D1 (with all migrations applied via `test/apply-migrations.ts`), R2, Edge Cache, and SQLite Durable Objects.
  - Pure unit tests live alongside source files (`src/lib/markdown.test.ts`, `src/lib/patch.test.ts`, `src/index.test.ts`).
  - End-to-end API/DO/R2 integration tests live in `apps/api/test/*.test.ts`.
- **`apps/web`**: Vitest unit tests for pure modules (`src/reader/pipeline.test.ts`, `src/editor/table.test.ts`, `src/theme.test.ts`).
- **`packages/mcp`**: Vitest tests (`src/api.test.ts`) using mocked `fetch` against `createScholiaServer`.
- **`scripts`**: Vitest tests (`scripts/cf-scripts.test.mjs`) for deploy config generation and Cloudflare API provisioning helpers.

### Required Pre-PR Verification Checklist

Run the exact same checks enforced by `.github/workflows/ci.yml` (`verify` job):

```bash
pnpm lint          # Biome lint + format check
pnpm typecheck     # tsc --noEmit across api, web, mcp
pnpm test          # Vitest across scripts, api, web, mcp
pnpm build         # Wrangler dry-run bundle, Vite production build, MCP tsc emit
pnpm db:migrate    # Verify all D1 migrations apply cleanly locally
```

Also verify before pushing:

1. New backend endpoints/behaviors have integration tests in `apps/api/test/`.
2. Pure algorithms (offset shifting, parsing, table transforms, theme contrast) have unit tests.
3. `apps/api/wrangler.jsonc` still has `"database_id": "00000000-0000-0000-0000-000000000000"` and no `routes`.
4. Production dependencies pass `pnpm audit --prod --audit-level=high`.

---

## 7. Git, PR & Deployment Workflow

- **Protected `main` branch**: Direct pushes to `main` are rejected. Always work on a descriptive feature/fix branch (`feat/...`, `fix/...`, `chore/...`, `docs/...`) and open a Pull Request.
- **Linear history**: PRs merge via squash or rebase only.
- **Commit style**: Conventional commit prefixes (`feat(web): ...`, `fix(api): ...`, `docs: ...`, `chore(deps): ...`).
- **CI Deployments**: Merging to `main` triggers the `deploy` job in `.github/workflows/ci.yml` targeting the `production` GitHub Environment (manual approval gate). It runs:
  1. `pnpm cf:config` → generates `apps/api/wrangler.deploy.json`
  2. `node scripts/cf-provision.mjs r2-bucket` → ensures R2 bucket exists
  3. Remote D1 migrations → `wrangler deploy` → `wrangler secret put JWT_SECRET`
  4. `pnpm --filter @scholia/web build` → Cloudflare Pages deploy → `cf-provision.mjs pages-domain` (if `CLOUDFLARE_PAGES_DOMAIN` is set)
- **Dependency hygiene**: Dependabot runs weekly; keep runtime and dev dependencies on current stable versions and run `pnpm audit --prod` when adding packages.
