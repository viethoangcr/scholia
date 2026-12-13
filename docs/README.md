# Scholia Documentation

This directory holds the engineering documentation and design specifications for Scholia.

## Document Index

| Document                                                                                   | Scope                                                                          | Ownership                            |
| :----------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------- | :----------------------------------- |
| [README.md](../README.md)                                                                  | Quickstart, local setup, CLI commands, GitHub Actions & MCP usage              | Living doc                           |
| [AGENTS.md](../AGENTS.md)                                                                  | Fast-path rules, architectural invariants, and doc routing for coding agents   | Living doc                           |
| [architecture.md](architecture.md)                                                         | Monorepo layout, package/file maps, data flows, storage boundaries, topologies | Living doc                           |
| [development-guidelines.md](development-guidelines.md)                                     | Coding standards, D1/DO/R2/Web/MCP rules, theming/WCAG, testing, Git & CI      | Living doc                           |
| [roadmap.md](roadmap.md)                                                                   | Shipped baseline, structural tech debt, near-term & long-term development aims | Living doc                           |
| [specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md) | System design specification (v2.1): schemas, RPC, API & MCP contracts          | Design spec (read-only unless asked) |
| [specs/artifact-service-ui-ux.html](specs/artifact-service-ui-ux.html)                     | Visual reference for the seven UI/UX v2 boards (01–07)                         | Design spec (read-only unless asked) |

---

## When to Read Which Document

Use this guide to load only the documents relevant to your task:

| If you are…                                                                | Read first                                                                                                 | Also consult as needed                                                                                                                        |
| :------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| **Onboarding to the repository or setting up local dev**                   | [README.md](../README.md) → [architecture.md](architecture.md)                                             | [development-guidelines.md](development-guidelines.md) §1                                                                                     |
| **Finding where a feature, route, table, or component lives**              | [architecture.md](architecture.md)                                                                         | —                                                                                                                                             |
| **Adding or modifying an API route, auth rule, or D1 migration**           | [development-guidelines.md](development-guidelines.md) §3 & §6                                             | [architecture.md](architecture.md) §3.1, [specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md) §3 & §7.1 |
| **Changing `ArtifactCoordinator` DO, patch engine, offsets, Yjs, or WS**   | [architecture.md](architecture.md) §3.1 & §4 → [development-guidelines.md](development-guidelines.md) §3.2 | [specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md) §4 & §6                                            |
| **Building or styling UI pages, reader blocks, themes, or the CM6 editor** | [development-guidelines.md](development-guidelines.md) §4                                                  | [architecture.md](architecture.md) §3.2, [specs/artifact-service-ui-ux.html](specs/artifact-service-ui-ux.html)                               |
| **Adding or updating MCP tools (`packages/mcp`)**                          | [development-guidelines.md](development-guidelines.md) §5                                                  | [architecture.md](architecture.md) §3.3, [specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md) §7.2      |
| **Running CI checks, opening a PR, or changing Cloudflare deploys**        | [development-guidelines.md](development-guidelines.md) §6 & §7                                             | [README.md](../README.md) (GitHub Actions)                                                                                                    |
| **Planning new features, refactors, or prioritizing work**                 | [roadmap.md](roadmap.md)                                                                                   | [architecture.md](architecture.md) §4 (invariants)                                                                                            |

---

## Keeping Documentation Current

- **Update living docs in the same PR** whenever you add/move major modules (`architecture.md`), change engineering/testing/deploy rules (`development-guidelines.md`), or complete/re-prioritize roadmap items (`roadmap.md`).
- **Do not edit `docs/specs/*`** unless explicitly requested — specs are the archival design source of truth.
