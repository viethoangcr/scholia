# Scholia Documentation

High-level engineering guides and design specifications for Scholia.

## Document Index

| Document                                                                                   | Purpose                                                          | Maintenance                            |
| :----------------------------------------------------------------------------------------- | :--------------------------------------------------------------- | :------------------------------------- |
| [README.md](../README.md)                                                                  | Quickstart, commands, and CI/deploy overview                     | Living doc                             |
| [AGENTS.md](../AGENTS.md)                                                                  | Core invariants and doc routing for coding agents                | Living doc                             |
| [architecture.md](architecture.md)                                                         | Package boundaries, Cloudflare storage/traffic model, invariants | Living doc                             |
| [development-guidelines.md](development-guidelines.md)                                     | Engineering standards across API, Web, MCP, testing, and PRs     | Living doc                             |
| [roadmap.md](roadmap.md)                                                                   | Strategic aims for future development and explicit non-goals     | Living doc                             |
| [specs/artifact-service-agent-native-spec.md](specs/artifact-service-agent-native-spec.md) | Detailed architecture, schema, RPC, API, and MCP spec            | Design spec (do not edit unless asked) |
| [specs/artifact-service-ui-ux.html](specs/artifact-service-ui-ux.html)                     | Visual reference for the workspace UI boards                     | Design spec (do not edit unless asked) |

## When to Read Which Document

| If you are…                                           | Read first                                                     | Consult for exact details                                                                            |
| :---------------------------------------------------- | :------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| **Onboarding or getting oriented**                    | [README.md](../README.md) → [architecture.md](architecture.md) | —                                                                                                    |
| **Writing backend code, migrations, or DO logic**     | [development-guidelines.md](development-guidelines.md)         | [architecture.md](architecture.md), [agent-native spec](specs/artifact-service-agent-native-spec.md) |
| **Working on frontend UI, themes, reader, or editor** | [development-guidelines.md](development-guidelines.md)         | [architecture.md](architecture.md), [UI/UX reference](specs/artifact-service-ui-ux.html)             |
| **Updating MCP tools**                                | [development-guidelines.md](development-guidelines.md)         | [agent-native spec](specs/artifact-service-agent-native-spec.md)                                     |
| **Opening a PR or changing CI/deploys**               | [development-guidelines.md](development-guidelines.md)         | [README.md](../README.md)                                                                            |
| **Planning features or prioritizing refactors**       | [roadmap.md](roadmap.md)                                       | [architecture.md](architecture.md)                                                                   |

Keep living docs high-level and durable: describe boundaries, rules, and intent—not file trees or fast-changing implementation details.
