# SmritiAI — Bug & Improvement Audit Report

**Repository:** `Mahesh953-hub/SmritiAI`
**Audited commit:** `5d7612e` ("docs: add deployment README and platform expansion plan") on `main`
**Audit date:** 2026-08-24
**Audit type:** Read-only static + dynamic (live pipeline smoke test) review. No source files were modified during this review.

## Executive summary

SmritiAI is an ambitious, well-documented monorepo (see `AGENT.md`) implementing an
agentic AI runtime: a 10-stage query pipeline, dual-store memory
(Postgres + Qdrant), Redis caching, a fully-featured Hono API, and a
minimal Next.js chat shell. The codebase **builds, typechecks, and passes
all existing unit tests cleanly**. The backend API actually implements
every endpoint documented in `AGENT.md` §8.1 (`/api/memory`, `/api/skills`,
`/api/tools`, `/api/logs`, `/api/settings`, `/api/auth/session`), which is
a genuinely strong result for a project at this stage.

However, live testing surfaced a **concrete, reproducible chat-breaking
bug** (frontend/backend URL mismatch), a **data-integrity bug in the SSE
event stream** (duplicated/hardcoded pipeline events, including token/
latency metrics that are always reported as zero), and a large **frontend
implementation gap** — only 1 of the 7 UI routes described in `AGENT.md`
exists. None of these were caught by the existing test suite, because no
test exercises the API end-to-end or the frontend's data fetching at all.

---

## 1. Bugs

### 1.1 Chat UI cannot reach the backend API (frontend/backend routing gap) — **Critical**

- **File:** `apps/web/app/page.tsx`, line 94
- **Issue:** The chat composer submits via `fetch("/api/agent/query", { ... })`
  — a relative URL, resolved against the Next.js app itself. There is no
  Next.js route handler under `apps/web/app/api/`, no `rewrites()` entry in
  `apps/web/next.config.ts` (which contains only `{ reactStrictMode: true }`),
  and the component never reads `process.env.NEXT_PUBLIC_API_URL`, even
  though `README.md`'s deployment section documents `NEXT_PUBLIC_API_URL` as
  a required env var for Vercel/Cloudflare Pages deploys.
- **Reproduction (live, this session):**
  ```
  $ curl -i -X POST http://localhost:3100/api/agent/query -d '{"message":"test"}'
  HTTP/1.1 404 Not Found      # hits Next.js itself, no such route

  $ curl -X POST http://localhost:8787/api/agent/query -d '{"message":"test"}'
  event: pipeline_start        # real Hono API responds correctly
  ...
  ```
- **Impact:** The chat feature — the entire product surface currently
  shipped in the UI — is non-functional in local dev, and would be
  non-functional in any deployment unless some out-of-repo infra (e.g. a
  reverse proxy) happens to paper over it. No error is surfaced to the user
  in the UI when this fails (see 1.6).
- **Suggested fix:** Either (a) read `NEXT_PUBLIC_API_URL` (or a sane
  localhost default) and call the absolute backend URL from the client, or
  (b) add a Next.js route handler / `next.config.ts` rewrite that proxies
  `/api/agent/*` to the Hono service. Pick one strategy consistently
  (mixing both causes CORS/duplicate-route confusion).

### 1.2 SSE pipeline emits duplicate and hardcoded-zero events — **High**

- **File:** `packages/core/src/pipeline/pipeline.ts`
- **Issue:** `SmritiPipeline.run()` (lines 7–36) calls each stage's own
  `run()` — which, per `stages.ts`, already emits its own semantically
  correct event via `onEvent` — and then **unconditionally** also calls
  `getStageEvent()` (lines 60–82) which emits a second, generic/hardcoded
  event for the same stage:
  - Line 61–63: `MemoryRetriever` → always emits
    `{ event: "memory_retrieved", data: { count: 0, chunks: [] } }`
    regardless of what was actually retrieved.
  - Line 73–75: `ModelRouter` → emits `stream_start` **after** the stage's
    `run()` has already synchronously streamed every `token` event (see
    `stages.ts` ~lines 278–300), so `stream_start` arrives *after* the
    tokens it's supposed to precede.
  - Line 77–79: `MemoryWriter` → always emits
    `{ event: "memory_written", data: { count: 0, importanceScore: 0 } }`,
    duplicating and overwriting the real event `stages.ts`'s `MemoryWriter`
    stage already sent.
  - Line 30: the final `pipeline_end` event **always** hardcodes
    `tokensOut: 0, totalLatencyMs: 0`, discarding the real values computed
    by the `AuditLogger` stage (`stages.ts` ~line 573/580,
    `tokensOut: estimateTokens(context.responseText)`).
- **Reproduction (live, this session)** — `curl -N -X POST
  http://localhost:8787/api/agent/query -d '{"message":"Hello Smriti"}'`
  produced, verbatim:
  - **Two** `memory_retrieved` events.
  - `stream_start` firing *after* all 15 `token` events that spelled out
    "Mock response."
  - **Two** `memory_written` events: first the real
    `{"count":1,"importanceScore":0.7}`, immediately followed by the
    hardcoded `{"count":0,"importanceScore":0}`.
  - Final event: `{"tokensIn":9,"tokensOut":0,"totalLatencyMs":0,"cacheHit":false}`.
- **Impact:** Directly contradicts `AGENT.md` §7 ("Token management ... is
  not a display feature. It is a control system") and the §3.1 [10]
  `AuditLogger` spec, which requires logging "token counts in/out ...
  latency per stage." Any client (including the shipped UI's Token Budget
  meter) that trusts the SSE stream's `pipeline_end`/`memory_*` payloads
  will show permanently-zero token/memory stats, and any client that
  naively appends every event of a given type will double-count.
- **Suggested fix:** Remove `getStageEvent()` and its call site entirely;
  have each stage in `stages.ts` be the single source of truth for its own
  event. If a generic tracing hook is still wanted, make it side-channel
  telemetry, not a duplicate of the same public event name.

### 1.3 Failed API requests are silently swallowed in the UI — **Medium**

- **File:** `apps/web/app/page.tsx` (composer submit handler, around line 94)
- **Issue:** Given 1.1, every chat submission 404s, yet nothing in the
  observed markup/behavior indicates an error message, toast, or retry
  affordance is shown to the user — the composer simply appears to do
  nothing. (Confirmed indirectly: the rendered page has no error banner
  element, and the initial assistant message never changes after a failed
  send during manual testing.)
- **Suggested fix:** Surface fetch/network errors in the conversation
  panel (e.g., an inline "assistant" error bubble) instead of failing
  silently.

### 1.4 Cyclic workspace dependency between `packages/core` and `packages/skills` — **Low/Medium**

- **Evidence:** `corepack pnpm install` prints:
  `WARN There are cyclic workspace dependencies: /packages/core, /packages/skills`.
- **Root cause:** `packages/skills/package.json` depends on `@smriti/core`
  for pipeline/type definitions, while the root `package.json`'s `build`
  script has to sequence `--filter @smriti/core build` strictly before
  `--filter @smriti/skills build` to work around the cycle (evidence: the
  build script explicitly splits them into two separate filtered
  invocations instead of one `-r build`).
- **Impact:** Fragile build ordering; a future contributor who runs
  `pnpm --filter @smriti/skills build` in isolation without building `core`
  first, or who reorders the root build script, will get confusing type
  errors. Also blocks using simple `pnpm -r build` / most task-graph tools
  (Turborepo, Nx) that assume an acyclic workspace graph.
- **Suggested fix:** Break the cycle — likely by moving the shared
  `Skill`/pipeline-stage interfaces `skills` actually needs into a separate
  small package (or into `packages/core`'s public types re-exported without
  a runtime import back into `skills`), so dependencies are strictly
  one-directional.

### 1.5 `apps/web` lint is not CI-safe — **Medium**

- **File:** `apps/web/package.json` (`"lint": "next lint"`); no
  `.eslintrc*` / `eslint.config.*` committed anywhere under `apps/web`.
- **Reproduction:** `corepack pnpm lint` (root, running `pnpm -r lint`)
  fails at `@smriti/web`: `next lint` prints a deprecation notice (Next.js
  16 is dropping `next lint`) and then tries to launch an **interactive**
  ESLint setup wizard ("How would you like to configure ESLint?"), which
  exits 1 immediately under a non-TTY shell —
  `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL @smriti/web@0.0.0 lint`.
- **Impact:** `pnpm lint` cannot run unattended. It happens to not be
  wired into the currently-active `.github/workflows/deploy.yml` (which
  only runs build/typecheck/test — see 3.4), so it doesn't break CI today,
  but it will break the moment lint is added to CI or run via a pre-commit
  hook.
- **Suggested fix:** Commit an ESLint config (flat config recommended,
  since `next lint` itself is deprecated in Next 16): e.g.
  `eslint.config.mjs` extending `next/core-web-vitals` + `next/typescript`.

### 1.6 Drizzle-kit schema push is not scriptable non-interactively — **Low**

- **File:** `packages/db/drizzle.config.ts`, `package.json` script `db:push`.
- **Reproduction:** `npx drizzle-kit push` (no `DATABASE_URL` override
  needed) errors:
  `Error: Interactive prompts require a TTY terminal (process.stdin.isTTY or process.stdout.isTTY is false)`.
  Workaround used in this session: `yes | npx drizzle-kit push --force`.
- **Impact:** Onboarding friction / breaks any scripted setup or CI step
  that needs to apply schema changes.
- **Suggested fix:** Since a migration file already exists
  (`packages/db/migrations/0000_initial.sql`), prefer `drizzle-kit
  generate` + `drizzle-kit migrate` (fully scriptable, no prompts) as the
  documented/standard workflow instead of `push`.

### 1.7 Unit tests are not isolated from a real Postgres connection — **Low**

- **File:** `packages/core/src/pipeline/__tests__/pipeline.test.ts` (and the
  `MemoryWriter`/`AuditLogger` stages they exercise in `stages.ts`).
- **Reproduction:** Running `pnpm -r test` while a real Postgres reachable
  at the schema's default `DATABASE_URL` fallback (`packages/db/drizzle.config.ts`)
  exists (as it did during this session, before migrations were applied)
  produced real stderr noise:
  `PostgresError: relation "memories" does not exist` (42P01) and
  `PostgresError: relation "audit_logs" does not exist`, from
  `MemoryWriter error:` / `AuditLogger writing error:` console.error calls.
  Tests still pass because the errors are caught internally and don't fail
  assertions — but this means the pipeline unit tests are silently
  depending on (or at best tolerating an unmocked connection to) a live
  database rather than mocking the DB layer.
- **Suggested fix:** Inject a mock/fake DB client into these stages for
  unit tests so `pnpm test` is deterministic and doesn't depend on
  environment state.

### 1.8 Latent SSRF surface in MCP tool registration (not yet exploitable, but undefended) — **Low (defense-in-depth)**

- **File:** `packages/api/src/index.ts`, `CreateMcpToolSchema` (line ~70)
  and the `POST /api/tools/mcp` handler (line ~622).
- **Issue:** `CreateMcpToolSchema` validates the registered MCP server URL
  with only `z.string().url()` — any syntactically valid URL is accepted,
  including `http://169.254.169.254/...` (cloud metadata endpoints),
  `http://localhost:5432`, or other internal/private-network addresses.
  There is no scheme allowlist (e.g. https-only) and no private-IP/
  hostname denylist.
- **Current exploitability:** Low today — `ToolCallInterceptor`
  (`packages/core/src/pipeline/stages.ts` line ~385) does not actually
  dereference the stored `capabilityManifest.url`; it just looks up the
  binding row and returns a hardcoded `"Tool execution completed."`
  string. So registering a malicious MCP URL currently has no live SSRF
  effect.
- **Impact if left unaddressed:** The moment `ToolCallInterceptor` (or the
  planned MCP client in `packages/mcp`) is wired up to actually fetch a
  registered MCP server, this becomes a real SSRF vector, and
  `AGENT.md` §14 (security requirements) does not call out any URL
  validation policy for this endpoint.
- **Suggested fix:** Add scheme (https-only) and private-IP/hostname
  validation to `CreateMcpToolSchema` (or to the MCP client's fetch layer)
  before real invocation is implemented.

---

## 2. Missing / incomplete features

### 2.1 Only 1 of 7 documented frontend routes exists — **High**

`AGENT.md` §8.1 specifies 7 page routes: `/auth`, `/` (chat), `/settings`,
`/memory`, `/skills`, `/tools`, `/logs`. `apps/web/app/` currently contains
only `layout.tsx`, `page.tsx` (the `/` chat shell), and `styles.css` — **no
`/auth`, `/settings`, `/memory`, `/skills`, `/tools`, or `/logs` routes
exist at all.** This is notable because the *backend* already implements
the full corresponding API surface for all of these (`/api/memory/*`,
`/api/skills/*`, `/api/tools/*`, `/api/logs/*`, `/api/settings`,
`/api/auth/session` — all present in `packages/api/src/index.ts`), so the
missing piece is purely the UI layer, not the data/API layer.

### 2.2 No Clerk-embedded auth page — **High**

`AGENT.md` §8 mandates `/auth` as "the only unauthenticated route" with an
embedded Clerk `<SignIn />`. No such route/component exists in `apps/web`.
Combined with 2.1, there is currently no way for an end user to actually
sign in through the UI — the app only works via the dev-fallback identity.

### 2.3 Magic link auth has no stub at all — **Low**

`AGENT.md` line 266 explicitly instructs: "Magic link auth is planned for
v2 (scaffold the interface now, leave implementation stubbed)." A
repo-wide search (`grep -ri "magic.link"`) finds **zero** references
outside `AGENT.md` itself — not even a stub interface exists.

### 2.4 Only 1 of 5 documented model adapters is implemented — **Medium**

`AGENT.md` §5.2 (line 203–207) specifies five `ModelAdapter` implementations:
`AnthropicAdapter`, `OpenAIAdapter`, `GeminiAdapter`, `DeepseekAdapter`,
`OllamaAdapter`. Only `packages/core/src/model/openai-compatible.ts`
(`OpenAICompatibleAdapter`) exists. `TODO.md` only tracks "OpenAI-compatible
streaming model adapter" as done and doesn't list the other four as
outstanding items at all, even though `AGENT.md`'s own roadmap (line 772)
calls them out as milestone 12 — i.e. the project's two internal tracking
docs (`AGENT.md` roadmap vs. `TODO.md`) have drifted out of sync with each
other.

### 2.5 CLI (`apps/cli`) is an empty scaffold — **Low**

`apps/cli/package.json` declares a `smriti` bin and build/typecheck/lint
scripts, but there is no implemented command logic beyond the scaffold;
`TODO.md` explicitly notes it is "Deferred for future implementation."
Consistent/expected, just noting it's not a hidden gap.

### 2.6 Qdrant and Upstash integrations are unit-tested only, never exercised live — **Low**

No `QDRANT_URL` / Upstash credentials were available or requested for this
audit (none are needed for the mock/dev-fallback pipeline path used in
testing), so `packages/memory`'s `QdrantMemoryClient` and `packages/cache`'s
`UpstashCache` are verified only by their unit tests
(`qdrant.test.ts`, `keys.test.ts`, `upstash.test.ts`), not by a live
round-trip. Flagging as an untested-in-practice integration surface for a
future pass with real credentials.

### 2.7 "CI Deploy Pipeline" workflow doesn't deploy anything — **Low**

See 3.4 below.

---

## 3. Upgrades / improvements

### 3.1 Outdated dependencies (read-only `pnpm outdated`, root workspace)

```
┌──────────────────┬─────────┬────────┐
│ Package          │ Current │ Latest │
├──────────────────┼─────────┼────────┤
│ typescript (dev)  │ 5.9.3   │ 7.0.2  │
├──────────────────┼─────────┼────────┤
│ vitest (dev)      │ 3.2.6   │ 4.1.11 │
└──────────────────┴─────────┴────────┘
```
Only 2 outdated dev-dependencies were found workspace-wide — dependency
hygiene is otherwise good. TypeScript 7 and Vitest 4 are both major
version bumps; upgrade in a dedicated PR after checking each package's
breaking-change notes (TS 7's native-port compiler changes especially).

### 3.2 ESLint config gap (see bug 1.5) is also a code-quality gap

Beyond breaking `pnpm lint`, the complete absence of lint rules across
`apps/web` means no `eslint-plugin-react-hooks`/`jsx-a11y` coverage is
actually enforced on the one page that exists — worth fixing at the same
time as 1.5.

### 3.3 Accessibility / SEO of the shipped page

- `apps/web/app/page.tsx` renders icon-only buttons (Settings, Copy
  response, Regenerate response) with `aria-label`s already present — good
  practice observed.
- `apps/web/app/layout.tsx` sets only `title`/`description` metadata; no
  Open Graph / Twitter card metadata, no `viewport` theme-color, and (per
  2.1/2.2) no way to reach most of the app without JS-only client
  interactions. Low priority given the app's current single-page scope,
  but worth revisiting once `/settings`, `/memory`, etc. are built.

### 3.4 Duplicate/confusingly-named CI workflows

- `.github/workflows/deploy.yml` ("CI Deploy Pipeline") IS active (runs on
  push/PR to `main`) and runs install → build → typecheck → test — but
  despite the name, it has **no deploy step** at all.
- `docs/ci/github-actions-ci.yml` is a near-duplicate template
  (install → typecheck → test, no build) that is NOT wired into
  `.github/workflows/` and appears to be superseded by `deploy.yml`.
- `TODO.md`'s claim that "pushing active workflows needs a token with
  `workflow` scope" (implying no CI is active) is **out of date** — a CI
  workflow *is* already active via `deploy.yml`.
- **Suggested fix:** pick one workflow, rename it accurately (e.g. `ci.yml`
  if it doesn't deploy), delete the redundant template or turn it into the
  single source of truth, and update `TODO.md` to reflect current state.

### 3.5 Test coverage gaps

`apps/web`, `packages/api`, `packages/mcp`, and `apps/cli` all report
"No tests yet". Given `packages/api/src/index.ts` is ~800+ lines
implementing the entire documented REST surface, it currently has zero
automated coverage — the highest-value next testing investment given how
much surface area it covers.

### 3.6 Documentation drift

`TODO.md` marks nearly everything `[x]` "done" (including "Security audit
against AGENT.md Section 14") while this audit found the SSRF gap (1.8),
the missing auth page (2.2), and the CI status discrepancy (3.4) — the
`[x]` marks in `TODO.md` should be treated as "matches the shape of
AGENT.md", per its own closing note ("The codebase currently matches the
shape of AGENT.md, not the full behavior"), not as "fully verified."

---

## 4. Suggested priority order for a future coding agent

### Quick wins (small, isolated, high value)
1. **1.2** — Remove the duplicate/hardcoded `getStageEvent()` events in
   `pipeline.ts`; make `pipeline_end` report real `tokensOut`/`totalLatencyMs`.
2. **1.5** — Add an ESLint flat config to `apps/web` so `pnpm lint` runs
   non-interactively.
3. **1.6** — Switch `packages/db` from `drizzle-kit push` to
   `generate`+`migrate` in docs/scripts.
4. **3.4** — Consolidate/rename the two CI workflow files; update `TODO.md`.
5. **1.8** — Add https-only + private-IP denylist validation to
   `CreateMcpToolSchema` (cheap defense-in-depth before real MCP fetch
   exists).

### Medium effort
6. **1.1** — Fix the frontend/backend API URL wiring (read
   `NEXT_PUBLIC_API_URL` or add a Next.js proxy route). This unblocks the
   entire chat feature and should be prioritized right after the quick
   wins.
7. **1.3** — Surface fetch errors in the chat UI once 1.1 is fixed (so
   future regressions of this kind are visible, not silent).
8. **1.4** — Break the `core` ↔ `skills` cyclic workspace dependency.
9. **1.7** — Mock the DB layer in `packages/core` pipeline unit tests.
10. **3.5** — Add basic route/handler tests for `packages/api` (the
    largest untested surface).

### Larger work
11. **2.1 / 2.2** — Build the missing `/auth`, `/settings`, `/memory`,
    `/skills`, `/tools`, `/logs` pages, wired to the already-implemented
    backend endpoints.
12. **2.4** — Implement the remaining model adapters (Anthropic, Gemini,
    Deepseek, Ollama) behind the existing `ModelAdapter` interface.
13. **2.3** — Scaffold the magic-link auth interface (stubbed) per
    `AGENT.md`'s explicit instruction.
14. **2.6** — Exercise Qdrant/Upstash integrations live once credentials
    are available, beyond their current unit-test-only coverage.

---

## Appendix: commands run for this audit (for reproducibility)

```bash
corepack pnpm install
corepack pnpm build       # all 11 packages succeed
corepack pnpm typecheck   # all 11 packages pass
corepack pnpm test        # all existing suites pass (cache, auth, memory, db, core, skills)
corepack pnpm lint        # FAILS at apps/web (see 1.5)
corepack pnpm outdated    # see 3.1
cd packages/db && yes | DATABASE_URL=postgres://smriti:smriti@localhost:5432/smriti npx drizzle-kit push --force
curl http://localhost:8787/api/agent/status
curl -N -X POST http://localhost:8787/api/agent/query -d '{"message":"Hello Smriti, tell me about yourself"}'
curl -i -X POST http://localhost:3100/api/agent/query -d '{"message":"test"}'   # 404, confirms bug 1.1
grep -rn "magic.link" -i .                                                       # confirms 2.3
grep -n "app\.\(get\|post\|patch\|delete\)(" packages/api/src/index.ts           # confirms 2.1 backend completeness
```
