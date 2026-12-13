# AGENTS.md

Scholia is an agent-native artifact service on Cloudflare. Agents write Markdown, humans read and comment inline, agents resolve those comments in one atomic patch. The design source of truth is [`docs/specs/artifact-service-agent-native-spec.md`](docs/specs/artifact-service-agent-native-spec.md); the UI reference is [`docs/specs/artifact-service-ui-ux.html`](docs/specs/artifact-service-ui-ux.html). Do not edit specs unless asked.

## Documentation Map (When to Read What)

Read the relevant guide before making non-trivial changes (full index in [`docs/README.md`](docs/README.md)):

- **[`docs/architecture.md`](docs/architecture.md)** — Read when locating files/modules, understanding package boundaries, data flows, storage tiers (D1/DO/R2/Edge Cache), or deployment topologies.
- **[`docs/development-guidelines.md`](docs/development-guidelines.md)** — Read before writing code, adding D1 migrations, editing `ArtifactCoordinator`, changing UI/themes/editor bundles, updating MCP tools, writing tests, or opening a PR.
- **[`docs/roadmap.md`](docs/roadmap.md)** — Read when planning features, prioritizing refactors/tech debt, or checking what is already shipped vs. planned (including non-goals).
- **[`docs/specs/artifact-service-agent-native-spec.md`](docs/specs/artifact-service-agent-native-spec.md)** — Read when verifying exact API/MCP/RPC contracts, comment annotation syntax, or schema design intent.
- **[`docs/specs/artifact-service-ui-ux.html`](docs/specs/artifact-service-ui-ux.html)** — Read when designing or modifying the seven UI boards (01–07).

Keep living docs (`docs/architecture.md`, `docs/development-guidelines.md`, `docs/roadmap.md`) in sync when structural changes land.

## Toolchain

- Node.js 26 and pnpm 12.23.0, pinned in `mise.toml` (`mise install`, then use `mise exec -- <cmd>` if shims are stale).
- TypeScript 7, strict mode, ES modules, pnpm workspace.

## Layout

- `apps/api` — Hono Worker: auth, stateless D1 reads/comments, R2 assets, WebSocket upgrades, `ArtifactCoordinator` Durable Object.
- `apps/web` — Vite + React 19 reader/commenter deployed to Cloudflare Pages.
- `packages/mcp` — `@scholia/mcp` stdio MCP server (`artifact_list/read/patch/create/comments/upload_image`).
- `scripts/cf-deploy-config.mjs` — generates `apps/api/wrangler.deploy.json` from `.env`/CI secrets.
- `apps/api/migrations` — D1 schema; `coordinator.ts` holds the DO SQLite schema.

## Commands

```bash
pnpm install
pnpm dev                 # api :8787 (wrangler) + web :5173 (vite, proxies /v1 and /health)
pnpm typecheck
pnpm build               # api dry-run bundle, web build, mcp tsc
pnpm db:migrate          # apply D1 migrations locally
pnpm cf:config           # generate deploy config (needs CLOUDFLARE_D1_DATABASE_ID)
```

## Architectural invariants

1. **Reads and comments stay stateless.** `GET` artifacts, public views, and comment CRUD go through D1/Edge Cache. Never route these through the Durable Object.
2. **The DO is for writes only.** Agent `PATCH`es and opt-in Yjs edit sessions go through `ArtifactCoordinator` (`applyAgentPatch`, `enter/flushInteractiveEditMode`). Keep its SQLite cursors synchronous (`.toArray()` / `.one()` before any `await`).
3. **D1 is canonical.** `artifacts.content_markdown` + monotonic `head_seq` are the source of truth; revisions live in DO `revision_blobs`. Anything over 1 MB overflows to R2 and sets `content_storage = 'r2_overflow'`.
4. **Comment anchors are UTF-16 offsets** (`start_offset_utf16`, `end_offset_utf16`) plus a W3C `quote_exact`/`quote_prefix`/`quote_suffix`. Every content change must shift remaining anchors deterministically. `anchor_kind = 'document'` is the one exception: whole-document messages ("Message everyone on this doc…") carry null offsets and a null `quote_exact` and never shift.
5. **Agent patches are atomic**: text `operations[]` and `commentActions[]` (reply/resolve/reopen) apply in one transaction and bump `head_seq` once.
6. **Heavy client code is lazy.** The default bundle is the Remark/Rehype reader + selection commenter; CodeMirror 6 + Yjs must only load when a human clicks "Edit".
7. **No secrets or personal IDs in git.** `wrangler.jsonc` keeps the placeholder D1 id and no routes; real values come from `.env` (gitignored) or the `production` GitHub Environment via `scripts/cf-deploy-config.mjs`.
8. **Hibernation over polling.** WebSocket handlers use `setWebSocketAutoResponse("ping" → "pong")` and tags (`access:public`, `access:member`) so idle viewers cost ~0.

## Git and CI

- `main` is protected: open a PR, pass the `verify` check (lint, typecheck, test, build, local D1 migrations, secret/config guardrails, `pnpm audit --prod`). Direct pushes are rejected; history is linear (squash or rebase only).
- `.github/workflows/ci.yml` also deploys Worker + Pages from `main` via the `production` environment (manual approval required; skips when Cloudflare secrets are absent).
- Dependabot runs weekly; keep dependencies on latest stable.
- Never commit `.env`, `.dev.vars`, `apps/api/wrangler.deploy.json`, or real Cloudflare account/D1 IDs.

## Conventions

- Keep changes minimal, typed, and consistent with existing patterns; no `any` without a comment.
- Prefer small pure helpers for offset math, Markdown annotation, and validation so they stay testable (`pnpm test` runs Vitest, with `@cloudflare/vitest-plugin` for Workers/DO in `apps/api`).
- Follow the milestone order in the spec: stateless API → DO patch engine → MCP + R2 → dual-mode client.
