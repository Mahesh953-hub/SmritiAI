# SmritiAI TODO

This file tracks the implementation gap against `AGENT.md`. Keep it updated before every phase commit.

## Current Status

- [x] Monorepo scaffold with pnpm workspaces
- [x] Shared TypeScript base config
- [x] Core runtime types and 10 named pipeline stages
- [x] Hono API route skeleton and SSE placeholder
- [x] Next.js agent-terminal UI shell
- [x] CLI command scaffold
- [x] Private GitHub backup on `main`
- [ ] CI green on GitHub Actions (workflow template is in `docs/ci/github-actions-ci.yml`; pushing active workflows needs a token with `workflow` scope)
- [x] Drizzle schema and migrations for operational Postgres
- [x] Auth package with Clerk verification, internal sessions, dev-user fallback
- [x] AES-256-GCM/HKDF encryption helpers
- [x] Redis cache namespaces
- [x] Qdrant vector memory package
- [x] Real 10-stage pipeline implementation (8 of 10 stages active with DB, encryption, and Qdrant integration)
- [x] OpenAI-compatible streaming model adapter
- [x] Built-in skills and resolver behavior
- [x] Live SSE chat UI and stats panel state
- [x] Settings, memory, skills, tools, logs routes (core CRUD completed; config/MCP toggle endpoints pending)
- [ ] MCP server
- [ ] CLI commands wired to API/MCP
- [ ] Cloudflare Pages/Workers deployment config
- [ ] Security audit against AGENT.md Section 14

## Behavioral Gap

The codebase currently matches the shape of `AGENT.md`, not the full behavior. The next implementation milestone is the persistence/security foundation: Drizzle schema, migrations, auth/session, and encryption.
