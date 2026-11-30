# Scholia

Agent-native artifact service on Cloudflare. Agents write Markdown, humans read and comment inline, agents resolve comments in a single atomic patch.

- **Stateless reads & comments** — Edge Cache + D1, zero Durable Object wakeups for ~95% of traffic.
- **`ArtifactCoordinator` DO** — serializes agent patches, shifts comment offsets, pushes live events over hibernatable WebSockets.
- **On-demand Yjs edit mode** — CodeMirror 6 + Yjs loaded only when a human clicks "Edit Manually".
- **MCP server** — `artifact_list`, `artifact_read`, `artifact_patch`, `artifact_create`, `artifact_comments`, `artifact_upload_image`.

Design documents live in [`docs/specs`](docs/specs):

- [Agent-native architecture spec](docs/specs/artifact-service-agent-native-spec.md)
- [UI/UX reference](docs/specs/artifact-service-ui-ux.html)

## Layout

```
apps/api        Hono Worker: auth, D1 reads/comments, R2 assets, DO RPC, WS
apps/web        Vite + React reader/commenter (Cloudflare Pages)
packages/mcp    Local MCP server for agents (stdio)
docs/specs      Source specifications
```

## Prerequisites

- Node.js >= 22
- pnpm 12 (`corepack enable` or use your version manager)
- A Cloudflare account with Workers Paid (D1, R2, Durable Objects)

## Setup

```bash
pnpm install

# Provision Cloudflare resources
npx wrangler d1 create scholia
npx wrangler r2 bucket create scholia-assets
# then put the returned database_id into apps/api/wrangler.jsonc

pnpm db:migrate          # apply D1 schema locally
pnpm dev                 # api on :8787, web on :5173
```

## Commands

| Command | Description |
| --- | --- |
| `pnpm dev` | Run API and web dev servers |
| `pnpm typecheck` | Type-check all packages |
| `pnpm build` | Build API (dry-run), web, and MCP |
| `pnpm deploy:api` | Deploy the Worker |
| `pnpm deploy:web` | Build and deploy web to Cloudflare Pages |
| `pnpm db:migrate` | Apply D1 migrations locally (`--remote` for production) |

## MCP server

```bash
SCHOLIA_API_URL=http://localhost:8787 SCHOLIA_TOKEN=<agent-token> pnpm --filter @scholia/mcp dev
```

Register it with your agent client (e.g. Claude Code) as a stdio server running `pnpm --filter @scholia/mcp start`.

## Roadmap

1. D1 schema, auth, stateless reader/commenter API, inline comment annotator.
2. `ArtifactCoordinator` DO + atomic `applyAgentPatch()` diff/offset engine + live WS push.
3. MCP server + R2 image pipeline.
4. Dual-mode React client + lazy CodeMirror 6/Yjs edit mode.
