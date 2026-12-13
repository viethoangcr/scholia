# Scholia Roadmap & Future Aims

Strategic direction, maintainability priorities, and product guardrails for future development.

## Where We Are

The core platform is in place: stateless edge reads and commenting, atomic `ArtifactCoordinator` agent patches with deterministic UTF-16 anchor shifting, R2 asset streaming and cold revision archival, opt-in collaborative Yjs editing, the workspace UI boards, theming/typography with WCAG contrast guards, and the local stdio MCP server.

## Maintainability & Engineering Quality

- **Modularize large surfaces:** As the reader, workspace shell, theme tokens, and coordinator grow, split them into smaller focused modules with clear boundaries.
- **Share API contracts across packages:** Introduce shared DTO and schema definitions across API, Web, and MCP to eliminate manual drift.
- **Strengthen automated verification:** Add browser end-to-end tests for core read/comment/edit flows and enforce client initial-bundle size budgets in CI.

## Near-Term Platform & Security Aims

- **Enterprise / Team Authentication:** Support SSO via Cloudflare Access / OIDC alongside local auth, plus workspace invite links, password reset, and session revocation.
- **Abuse Protection & Access Granularity:** Add edge rate limiting on auth, public, and upload paths; support scoped/rotatable agent tokens and exportable audit logs.
- **Global Scale & Storage Hygiene:** Adopt D1 Global Read Replication with session-bookmark consistency, add R2 garbage collection for orphaned/deleted assets, and expand search coverage for large `r2_overflow` documents.

## Mid-to-Long-Term Product Aims

- **Event-Driven Agent Loops:** Add signed outbound webhooks (on comments, answers, review requests, and mentions) and a hosted Streamable HTTP MCP endpoint so agents react automatically without polling, alongside publishing the local MCP package.
- **Richer Review Workflows:** Support inline suggested edits, comment-on-diff, semantic side-by-side diffs, and lightweight revision sign-offs/approvals.
- **Portability & Ecosystem Sync:** Add bi-directional Git/GitHub spec sync, clean document/workspace export & import, and reusable templates.
- **Mobile & Offline Experience:** Improve touch selection commenting, keyboard-first navigation, and offline-capable reading for pinned/favorite documents.

## Non-Goals & Product Guardrails

Future work must preserve Scholia's core thesis:

- **No always-on CRDT on the read path** — default reading and commenting stay stateless.
- **No proprietary block database format** — canonical documents stay portable plain Markdown.
- **No pre-edit "agent is typing" protocol** — surface agent work cleanly through post-patch revisions and diffs.
- **No bloated default client bundle** — keep reading instant and heavy capabilities strictly lazy.
