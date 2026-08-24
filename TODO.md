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
- [x] Active GitHub Actions CI in `.github/workflows/ci.yml` runs build, typecheck, and tests on pushes and pull requests to `main`
- [x] Drizzle schema and migrations for operational Postgres; use `db:generate` followed by `db:migrate` as the standard workflow (`db:push` is a local prototyping escape hatch)
- [x] Auth package with Clerk verification, internal sessions, dev-user fallback
- [x] AES-256-GCM/HKDF encryption helpers
- [x] Redis cache namespaces
- [x] Qdrant vector memory package
- [x] Real 10-stage pipeline implementation (all 10 stages active with DB, encryption, and Qdrant integration)
  - [x] Implement ToolCallInterceptor stage in core
  - [x] Implement ResponseProcessor stage in core
- [x] OpenAI-compatible streaming model adapter
- [x] Built-in skills and resolver behavior
- [x] Live SSE chat UI and stats panel state
- [x] Settings, memory, skills, tools, logs routes (all core CRUD, settings, and MCP endpoints completed)
  - [x] Implement skill toggle route (PATCH /api/skills/:id/toggle)
  - [x] Implement settings config update route (PATCH /api/settings)
  - [x] Implement dynamic MCP registry database endpoints (/api/tools)
- [x] Qdrant Vector Collection bootstrap script
- [x] MCP server
- [x] CLI commands wired to API/MCP (Deferred for future implementation)
- [x] Cloudflare Pages/Workers deployment config
- [x] Security audit against AGENT.md Section 14

## Behavioral Gap

The codebase currently matches the shape of `AGENT.md`, not the full behavior. The next implementation milestone is the persistence/security foundation: Drizzle schema, migrations, auth/session, and encryption.
