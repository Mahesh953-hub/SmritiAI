# SmritiAI Kickstart

This repository started from `AGENT.md`, which is the architectural source of truth. The current scaffold implements the first build-order foundation without pretending the runtime is production-ready.

## What exists

- `pnpm-workspace.yaml` with `apps/*` and `packages/*` workspaces.
- Strict shared TypeScript config in `tsconfig.base.json`.
- `packages/core` with shared agent, skill, model, token policy, event, error, and pipeline types.
- A no-op `SmritiPipeline` that preserves all 10 required stages and emits scaffold SSE-compatible events.
- `packages/api` with a Hono app, `/api/agent/query` SSE scaffold, `/api/agent/status`, and 501 stubs for the specified endpoints.
- `apps/web` with a Next.js App Router shell for the three-panel agent terminal UI.
- `apps/cli` with the specified CLI command names scaffolded.
- Placeholder packages for `db`, `memory`, `cache`, `mcp`, `auth`, `skills`, and `ui`.

## Local setup

```bash
corepack prepare pnpm@9.15.9 --activate
pnpm install
pnpm typecheck
pnpm dev
```

Run the API separately with:

```bash
pnpm api:dev
```

## Current limitations

- Dependencies are declared but not installed in this workspace yet.
- The API returns 501 for every subsystem except status and the query SSE placeholder.
- The model router, auth exchange, database schemas, vector store, Redis cache, and real memory/skill implementations are not wired yet.
- The web app is static scaffold UI only; it is not connected to the API stream yet.

## Recommended next implementation step

Implement build-order item 2 from `AGENT.md`: the operational database schema package with Drizzle models for users, agents, sessions, settings, skills, tool bindings, audit logs, and memory metadata pointers. Keep vector memory as a separate package boundary and do not store raw memory text in the vector DB.
