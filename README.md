# Scholia

Agent-native artifact service on Cloudflare. Agents write Markdown, humans read and comment inline, agents resolve comments in a single atomic patch.

- **Stateless reads & comments** — Edge Cache + D1, zero Durable Object wakeups for ~95% of traffic.
- **`ArtifactCoordinator` DO** — serializes agent patches, shifts comment offsets, pushes live events over hibernatable WebSockets.
- **On-demand Yjs edit mode** — CodeMirror 6 + Yjs loaded only when a human clicks "Edit".
- **MCP server** — `artifact_list`, `artifact_read`, `artifact_patch`, `artifact_create`, `artifact_comments`, `artifact_upload_image`.

Documentation lives in [`docs/`](docs/README.md):

- [Documentation index & reading guide](docs/README.md) — **start here** to see when to read which document
- [Architecture & project layout](docs/architecture.md) — monorepo structure, package/module maps, data flows, invariants
- [Development guidelines](docs/development-guidelines.md) — coding standards, D1/DO/Web/MCP rules, testing, and CI/PR workflow
- [Roadmap & future aims](docs/roadmap.md) — shipped baseline, maintainability targets, and planned milestones
- [Agent-native architecture spec](docs/specs/artifact-service-agent-native-spec.md) & [UI/UX reference](docs/specs/artifact-service-ui-ux.html) — design source of truth

## Layout

```
apps/api        Hono Worker: auth, D1 reads/comments, R2 assets, DO RPC, WS
apps/web        Vite + React reader/commenter (Cloudflare Pages)
packages/mcp    Local MCP server for agents (stdio)
scripts         Deploy config generation
docs/specs      Source specifications
```

## Setup

Requires Node.js 26 and pnpm 12.23.0, pinned in `mise.toml` (run `mise install`), plus a Cloudflare account for deploys.

```bash
pnpm install
cp .env.example .env     # fill in Cloudflare values for deploys
```

Provision Cloudflare resources:

```bash
npx wrangler d1 create scholia
npx wrangler r2 bucket create scholia-assets
# then put the returned database_id into .env (keep the placeholder in apps/api/wrangler.jsonc)
```

```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars   # set JWT_SECRET (openssl rand -hex 32)
pnpm db:migrate          # apply D1 schema locally
pnpm dev                 # api on :8787, web on :5173
```

In production set the session secret once with `npx wrangler secret put JWT_SECRET --config apps/api/wrangler.deploy.json`.

## Commands

| Command                  | Description                                          |
| ------------------------ | ---------------------------------------------------- |
| `pnpm dev`               | Run API and web dev servers                          |
| `pnpm lint`              | Lint and check formatting with Biome                 |
| `pnpm format`            | Auto-format with Biome                               |
| `pnpm typecheck`         | Type-check all packages                              |
| `pnpm test`              | Run tests across all packages                        |
| `pnpm build`             | Build API (dry-run), web, and MCP                    |
| `pnpm cf:config`         | Generate `apps/api/wrangler.deploy.json` from `.env` |
| `pnpm deploy:api`        | Apply remote migrations and deploy the Worker        |
| `pnpm deploy:web`        | Build and deploy web to Cloudflare Pages             |
| `pnpm db:migrate`        | Apply D1 migrations locally                          |
| `pnpm db:migrate:remote` | Apply D1 migrations to production                    |

## GitHub Actions

`.github/workflows/ci.yml` runs typecheck, build, local migrations, guardrails, and an audit on every PR and push to `main`. Deploys run from `main` only when the secrets below exist in the `production` environment.

| Kind     | Name                          | Purpose                                                        |
| -------- | ----------------------------- | -------------------------------------------------------------- |
| Secret   | `CLOUDFLARE_API_TOKEN`        | Wrangler token (Workers + Pages + D1 + R2)                     |
| Secret   | `CLOUDFLARE_ACCOUNT_ID`       | Cloudflare account                                             |
| Secret   | `CLOUDFLARE_D1_DATABASE_ID`   | Real D1 UUID (kept out of git)                                 |
| Secret   | `CLOUDFLARE_CUSTOM_DOMAIN`    | Optional API hostname (Worker owns the whole host)             |
| Secret   | `JWT_SECRET`                  | Session signing key, uploaded with `wrangler secret put`       |
| Variable | `CLOUDFLARE_D1_DATABASE_NAME` | Defaults to `scholia`                                          |
| Variable | `CLOUDFLARE_WORKER_NAME`      | Defaults to `scholia-api`                                      |
| Variable | `CLOUDFLARE_PAGES_PROJECT`    | Defaults to `scholia-web`                                      |
| Variable | `API_URL`                     | Public URL of the API Worker (used as `VITE_API_URL`)          |
| Variable | `WEB_URL`                     | Public URL of the Pages site                                   |
| Variable | `CLOUDFLARE_ROUTE_HOST`       | Same-origin host: Worker routes `<host>/v1/*`, `<host>/health` |
| Variable | `CLOUDFLARE_ZONE_NAME`        | Zone of `CLOUDFLARE_ROUTE_HOST` / `CLOUDFLARE_PAGES_DOMAIN`    |
| Variable | `CLOUDFLARE_PAGES_DOMAIN`     | Custom domain attached to Pages (+ proxied CNAME)              |
| Variable | `ALLOWED_ORIGIN`              | Optional; overrides `WEB_URL` for the CORS/CSRF allowlist      |

For a same-origin deploy set `CLOUDFLARE_ROUTE_HOST` and `CLOUDFLARE_PAGES_DOMAIN` to the same host and leave `API_URL` empty: Worker routes win over the Pages custom domain for `/v1/*` and `/health`, and everything else is served by Pages. `CLOUDFLARE_ROUTE_HOST` and `CLOUDFLARE_CUSTOM_DOMAIN` are mutually exclusive. The API token needs Workers Scripts, Workers Routes, D1, R2, Pages (edit), Zone (read) and DNS (edit).

Without secrets, deploy jobs log a notice and skip. The committed `apps/api/wrangler.jsonc` keeps the placeholder D1 id; `pnpm cf:config` injects the real one at deploy time.

## MCP server

Create an agent token under **Agents & members** (shown once), then:

```bash
pnpm --filter @scholia/mcp build
claude mcp add scholia -e SCHOLIA_API_URL=http://localhost:8787 -e SCHOLIA_TOKEN=<agent-token> \
  -- node packages/mcp/dist/index.js --workspace <workspace-slug>
```

Flags (`--api-url`, `--token`, `--workspace`) override the `SCHOLIA_*` env vars; `--workspace` makes the `workspace`
tool argument optional.

## Roadmap

Milestones 1–5 (stateless API, `ArtifactCoordinator` DO patch engine, MCP server + R2 assets/revision archival, dual-mode React client, UI/UX v2 boards, and color/typography theming) are shipped. See [docs/roadmap.md](docs/roadmap.md) for current technical debt targets and near-term / long-term development aims.
