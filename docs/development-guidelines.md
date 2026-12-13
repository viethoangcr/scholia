# Scholia Development Guidelines

High-level engineering standards and workflow rules for contributing to Scholia. Exact toolchain versions, compiler flags, linter rules, and CI steps live in `mise.toml`, `tsconfig.base.json`, `biome.json`, and `.github/workflows/ci.yml`.

## General Standards

- **Strict TypeScript & clean formatting:** Keep code strictly typed (avoid `any` unless justified with a comment) and formatted/linted with Biome (`pnpm lint` / `pnpm format`).
- **Pure helpers for core logic:** Put offset math, Markdown parsing/annotation, quote matching, validation, and config transforms into small, pure functions so they are easy to unit-test in isolation.
- **Minimal dependencies:** Prefer platform primitives (WebCrypto, streams, native `fetch`, History API) and existing dependencies over adding heavy packages.

## Backend (`apps/api`)

- **Respect the stateless/DO boundary:** Serve reads, search, feeds, metadata updates, and comment CRUD directly from D1/Edge Cache. Only wake the DO for content mutations, edit sessions, or async live broadcasts when viewers are actually connected.
- **Durable Object discipline:**
  - Explicitly serialize async write methods across `await` boundaries (input gates do not hold across D1/R2 I/O).
  - Consume DO SQLite cursors synchronously (`.toArray()` / `.one()`) before any `await`.
  - Keep DO SQLite writes atomic (`transactionSync`) and avoid unnecessary secondary indexes.
  - Preserve WebSocket hibernation (`setWebSocketAutoResponse`) and connection tagging for immediate access revocation.
- **D1 & R2 discipline:**
  - Add schema changes as forward-only numbered migrations; never edit applied migrations.
  - Batch multi-table writes with `DB.batch()`, and record activity in the same batch.
  - Always read/write document bodies through the inline/R2-overflow abstraction (`r2_overflow`).
  - Escape wildcards on `LIKE` queries.
- **Security & API contracts:**
  - Validate request payloads with Zod and return structured `HttpError` responses (no stack leaks).
  - Enforce RBAC without leaking resource existence (`401` unauthenticated, `404` non-member, `403` insufficient role or human-only restriction).
  - Preserve CSRF origin checks on cookie-authenticated mutations.
  - Hash agent tokens (SHA-256) and passwords (PBKDF2-SHA256); never store or re-expose plaintext secrets.
  - Validate uploaded images by magic bytes (never trust `Content-Type` or allow raw SVG), authorize before reading Edge Cache, stream from R2 without buffering, and send CSP sandbox + `nosniff` headers.

## Frontend (`apps/web`)

- **Protect initial load performance:** Keep the default bundle focused on reading and commenting. Lazy-load non-reader routes, the CodeMirror 6 + Yjs editor, and heavy document renderers (code highlighting, diagrams, math).
- **Use design tokens, never hardcoded colors:** Style via Tailwind utilities backed by CSS custom properties so all color palettes, light/dark modes, and font presets stay consistent.
- **Guarantee accessible contrast:** Any palette or syntax-highlighting change must maintain WCAG 2.1 AA contrast and pass automated contrast checks.
- **Preserve source-offset mapping:** Keep `data-utf16-start` / `data-utf16-end` mapping intact in the reader pipeline so DOM selections map cleanly to Markdown UTF-16 offsets, and handle whole-document threads without range highlights.
- **Keep live edit sessions stable:** Switching editor view modes (Write / Split / Preview) must not tear down the mounted editor or Yjs session.

## MCP Server (`packages/mcp`)

- **Maintain API parity:** Update MCP tool schemas, descriptions, and tests in the same PR whenever relevant API routes or filters change.
- **Keep tool guidance clear for LLMs:** Document key semantics (`headSeq` → `baseSeq`, comment-targeted patches, document vs. range comments, choice chips) clearly in tool descriptions.
- **Fail gracefully:** Catch and return API/validation errors as structured MCP error responses rather than crashing the stdio transport.

## Testing, Git & CI

- **Test at the right layer:** Unit-test pure logic across all packages, and cover API/D1/DO/R2 flows with Workers integration tests (`@cloudflare/vitest-plugin`).
- **Pre-PR verification:** Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm db:migrate` locally before opening a PR.
- **Git hygiene:** Never push directly to `main`; use feature/fix/docs branches with linear history (squash or rebase) and conventional commit messages.
- **Secrets & config guardrails:** Never commit `.env`, `.dev.vars`, generated deploy configs, or real Cloudflare IDs/routes.
