# SmritiAI — Detailed Fix Execution Plan

**Repository:** `Mahesh953-hub/SmritiAI`
**Base commit for this plan:** `bdf93ae8f6723a4a3e652ccb5a9c4d5af5c5ca8b` ("docs: add bug and improvement audit report") on `main`
**Source document:** `BUGS-REPORT.md` (audit dated 2026-08-24)
**Plan date:** 2026-08-24
**Author:** Planning-only pass (no source/app code touched). Every file/line reference below was re-verified against the current `main` HEAD, not copied blindly from `BUGS-REPORT.md`.

## How to use this document

Each work item below is self-contained: title, severity, exact files/lines, root cause, a
concrete fix approach specific enough to implement without further investigation, acceptance
criteria, effort estimate, and dependencies. Item numbers mirror `BUGS-REPORT.md` (§1 Bugs, §2
Missing/incomplete features, §3 Upgrades) so the two documents can be cross-referenced, plus one
new item (**1.9**) discovered during this planning pass that BUGS-REPORT.md did not capture.

A recommended execution order (with dependency reasoning), a testing strategy, and risk/rollback
notes follow the work items.

---

## Section 1 — Bugs

### 1.1 — Chat UI cannot reach the backend API (frontend/backend routing gap)

- **Severity:** Critical
- **Files:** `apps/web/app/page.tsx` (fetch call at line 94); `apps/web/next.config.ts` (whole
  file, 6 lines, no `rewrites()`); `apps/web/package.json` (no `NEXT_PUBLIC_API_URL` default
  documented in code, only in `README.md` lines 37 and 50).
- **Root cause:** `submitQuery()` in `page.tsx` calls `fetch("/api/agent/query", { method: "POST", ... })`
  with a relative URL. This resolves against the Next.js app's own origin. There is no
  `apps/web/app/api/` route handler and `next.config.ts` only exports
  `{ reactStrictMode: true }` — no `rewrites()`/`redirects()` entry proxies `/api/agent/*` (or any
  `/api/*` path) to the Hono API service (`packages/api`, default port `8787`, see
  `packages/api/src/server.ts` line 4). Verified still true at current HEAD: `grep -rn "rewrites\|NEXT_PUBLIC_API_URL" apps/web/` returns nothing under `apps/web/app` or `apps/web/next.config.ts`.
- **Concrete fix approach:**
  1. In `apps/web/app/page.tsx`, add near the top of the file (after the `Message` interface,
     before `initialSkills`):
     ```ts
     const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";
     ```
  2. Change line 94 from `fetch("/api/agent/query", {` to
     `` fetch(`${API_BASE_URL}/api/agent/query`, { ``.
  3. Do **not** also add a Next.js proxy route — mixing an absolute-URL client fetch with a
     server-side rewrite causes double-routing/CORS confusion (this was called out explicitly in
     `BUGS-REPORT.md` §1.1 and still applies). Pick the absolute-URL approach because: (a) the
     Hono API already sets permissive CORS in non-production (`packages/api/src/index.ts`
     lines 124–133, `origin: (origin) => process.env.NODE_ENV !== "production" ? origin : ...`),
     so no CORS changes are needed for local dev; (b) it matches what `README.md` already
     documents as the deploy-time contract (`NEXT_PUBLIC_API_URL` pointing at the deployed
     Cloudflare Worker).
  4. Add `NEXT_PUBLIC_API_URL=http://localhost:8787` to `.env.example` (currently missing — the
     file only has `OWNER_USER_ID`, `MASTER_SECRET`, `CLERK_*`, `DATABASE_URL`, `QDRANT_*`,
     `UPSTASH_*`) so local setup docs and the actual required var line up.
  5. In production (Cloudflare Pages), `NEXT_PUBLIC_API_URL` must be set to the deployed API
     Worker's public URL, and the API's `ALLOWED_ORIGINS` env var (see
     `packages/api/src/index.ts` line 127) must include the Pages deployment origin — note this
     in the deployment README section but it is out of scope to change here since it's
     infra/env config, not code.
- **Acceptance criteria:**
  - Start the API: `cd packages/api && corepack pnpm dev` (or equivalent dev script) so it
    listens on `:8787`.
  - Start the web app: `cd apps/web && corepack pnpm dev` (listens on `:3100` per
    `BUGS-REPORT.md`'s reproduction, confirm actual port from `next dev` output).
  - `curl -i -X POST http://localhost:3100/api/agent/query -d '{"message":"test"}'` must **no
    longer** 404 against the Next.js app — the browser network tab (or an `agent-browser`
    walkthrough) must show the POST going to `http://localhost:8787/api/agent/query` and
    receiving a `200` with an SSE body (`text/event-stream`).
  - Typing a message in the chat composer and submitting it must show the assistant response
    stream in ("Mock response." in dev/mock mode) rendered token-by-token in the UI.
- **Estimated effort:** S
- **Dependencies:** None. This is the highest-value, lowest-risk fix — do first among "unblock
  chat" work.

---

### 1.2 — SSE pipeline emits duplicate and hardcoded-zero events

- **Severity:** High
- **Files:** `packages/core/src/pipeline/pipeline.ts` (whole file, 92 lines); consumed types in
  `packages/core/src/types/events.ts`; test in
  `packages/core/src/pipeline/__tests__/pipeline.test.ts`.
- **Root cause (re-verified at current line numbers, which have drifted slightly from
  `BUGS-REPORT.md`'s line citations — confirmed against current HEAD):**
  - `SmritiPipeline.run()` loop (lines 25–31) calls `stage.run(context, handleEvent)` and then
    **always** also calls `getStageEvent(context, stage.stage)` (function body at lines 67–91,
    called at line 27) which returns a second, generic event for 5 of the 10 stages.
  - Of those 5, **3 are genuine duplicates that also hardcode wrong data**, because the stage
    itself (in `stages.ts`) *already* emits the correct event via its own `onEvent` call:
    - `MemoryRetriever` (stage emits the real event at `stages.ts` lines 98–101) vs.
      `getStageEvent` line 68–70 always returning `{ count: 0, chunks: [] }`.
    - `ModelRouter` — `getStageEvent` line 83–85 returns `stream_start` *after* `stage.run()` has
      already resolved, i.e. after the mock branch has synchronously streamed all 14 `token`
      events for `"Mock response."` (`stages.ts` lines 296–300) or after a real streaming loop
      has fully drained (`stages.ts` lines 356–376). `ModelRouter.run()` itself never emits
      `stream_start` at all.
    - `MemoryWriter` (stage emits the real event at `stages.ts` lines 548–551) vs.
      `getStageEvent` line 87–89 always returning `{ count: 0, importanceScore: 0 }`.
  - The other **2 are NOT duplicates — they are the *only* source of that event**, because the
    stage itself never calls `onEvent`:
    - `SkillResolver.run()` (`stages.ts` lines 110–168) never calls `onEvent`; the
      `skills_resolved` event only exists because `getStageEvent` line 72–77 synthesizes it from
      `context.activeSkills`/`context.deactivatedSkills`.
    - `TokenBudgetManager.run()` (`stages.ts` lines 170–226) never calls `onEvent`; the
      `token_budget` event only exists because `getStageEvent` line 79–81 synthesizes it from
      `context.tokenBudget`.
  - **This means `BUGS-REPORT.md`'s suggested fix ("Remove `getStageEvent()` and its call site
    entirely") is incomplete and would silently delete the `skills_resolved` and `token_budget`
    events** — both of which the shipped UI depends on (`apps/web/app/page.tsx` lines 141–142
    read `skills_resolved`/`data.active`, and lines 139–140 read `token_budget`/full payload to
    drive the Token Budget meter). A correct fix must keep those two events but move their
    emission into the stages themselves, not just delete the generic dispatcher.
  - `pipeline_end` (line 33–36) additionally **always** hardcodes
    `tokensOut: 0, totalLatencyMs: 0` regardless of the real values available: `tokensOut` should
    equal `estimateTokens(context.responseText)` (the same helper `AuditLogger` already uses at
    `stages.ts` line 580, but `estimateTokens` is not exported from `stages.ts` at present —
    confirmed via `grep -n "^function estimateTokens\|^export.*estimateTokens" packages/core/src/pipeline/stages.ts`
    → currently unexported at line 621); `totalLatencyMs` has no timer anywhere in `pipeline.ts`
    today.
  - `cacheHit: false` on `pipeline_end` (line 35) is **not a bug** — there is no query-level
    response cache anywhere in the pipeline (the only cache usage, `UpstashCache`, is wired into
    `packages/api/src/index.ts`'s per-endpoint rate limiter, not into `SmritiPipeline`). Leave
    `cacheHit: false` as an accurate placeholder; do not attempt to "fix" it as part of this item
    — implementing real query caching is out of scope (not tracked elsewhere in
    `BUGS-REPORT.md` either).
- **Concrete fix approach:**
  1. **Export `estimateTokens` from `stages.ts`.** Change line 621 from
     `function estimateTokens(text: string): number {` to
     `export function estimateTokens(text: string): number {`.
  2. **Move `stream_start` into `ModelRouter.run()`.** In `stages.ts`, immediately after the
     `if (!context.prompt) { throw ... }` check (currently lines 286–288) and *before* the
     `NODE_ENV === "test" || providerRef === "dev*"` mock branch (line 295), insert:
     `await onEvent({ event: "stream_start", data: {} });`. This guarantees `stream_start`
     precedes every `token` event, including the mock path.
  3. **Move `skills_resolved` into `SkillResolver.run()`.** In `stages.ts`, right before the
     stage's `return { ...context, activeSkills, deactivatedSkills };` (currently lines 162–166),
     insert:
     ```ts
     await onEvent({
       event: "skills_resolved",
       data: { active: activeSkills, deactivated: deactivatedSkills }
     });
     ```
  4. **Move `token_budget` into `TokenBudgetManager.run()`.** In `stages.ts`, right before the
     stage's final `return { ...context, retrievedMemories, tokenBudget: {...} };` (currently
     lines 213–224), compute the budget object into a local `const tokenBudget = {...}` first,
     `await onEvent({ event: "token_budget", data: tokenBudget })`, then return
     `{ ...context, retrievedMemories, tokenBudget }`.
  5. **Delete `getStageEvent()` entirely** (lines 67–91 in `pipeline.ts`) and its call site
     (lines 26–30 becomes just `context = await stage.run(context, handleEvent);` with no
     `getStageEvent`/`stageEvent` lines).
  6. **Fix the `pipeline_end` payload.** At the top of `SmritiPipeline.run()` (after line 10,
     `let context = createInitialContext(input);`), add `const startedAt = Date.now();`. Change
     the final `handleEvent` call (currently lines 33–36) to:
     ```ts
     await handleEvent({
       event: "pipeline_end",
       data: {
         tokensIn: context.inputTokens,
         tokensOut: estimateTokens(context.responseText),
         totalLatencyMs: Date.now() - startedAt,
         cacheHit: false
       }
     });
     ```
     and add `import { estimateTokens } from "./stages.js";` to the top of `pipeline.ts`.
  7. **Fix the `context.emittedEvents` bookkeeping bug** — see new item **1.9** below; this must
     land together with 1.2 or the existing/updated unit test will not see the moved events (see
     1.9's root cause for why).
  8. **Update the existing test** `packages/core/src/pipeline/__tests__/pipeline.test.ts` (the
     `"preserves the required event order for a basic query"` test, lines 50–62). The mock
     `ModelRouter` path streams the 14 characters of `"Mock response."` as individual `token`
     events, which are real per-character events now correctly retained (once 1.9 is fixed) —
     the old test's exact-array assertion never accounted for `token` events (because they were
     silently dropped by the 1.9 closure bug) and will need to change to something like:
     ```ts
     const eventTypes = result.emittedEvents.map((e) => e.event);
     const nonToken = eventTypes.filter((t) => t !== "token");
     expect(nonToken).toEqual([
       "pipeline_start",
       "memory_retrieved",
       "skills_resolved",
       "token_budget",
       "stream_start",
       "memory_written",
       "pipeline_end"
     ]);
     expect(eventTypes.filter((t) => t === "token").length).toBe(14); // "Mock response.".length
     const pipelineEnd = result.emittedEvents.find((e) => e.event === "pipeline_end");
     expect(pipelineEnd?.data.tokensOut).toBeGreaterThan(0);
     expect(pipelineEnd?.data.totalLatencyMs).toBeGreaterThanOrEqual(0);
     ```
     Do this update as part of the *same* work item/PR as the production fix, since the old
     assertion is a direct casualty of it.
- **Acceptance criteria:**
  - `corepack pnpm --filter @smriti/core test` passes with the updated assertions above.
  - Live reproduction (matches `BUGS-REPORT.md`'s repro steps, must now show the corrected
    behavior): with the API running, `curl -N -X POST http://localhost:8787/api/agent/query -d '{"message":"Hello Smriti"}'`
    must show: exactly **one** `memory_retrieved` event; `stream_start` firing **before** the
    first `token` event; exactly **one** `memory_written` event; and the final `pipeline_end`
    event with `tokensOut > 0` and `totalLatencyMs > 0`.
  - `apps/web`'s Token Budget and Memory panels (once 1.1 is fixed) show non-zero/real values
    after a query completes, not permanently-zero placeholders.
- **Estimated effort:** M
- **Dependencies:** Must be implemented together with **1.9**. Independent of 1.1, but doing 1.1
  first makes live/browser verification of this item possible end-to-end (curl verification alone
  does not require 1.1).

---

### 1.3 — Failed API requests are silently swallowed in the UI

- **Severity:** Medium
- **Files:** `apps/web/app/page.tsx`, `submitQuery` function (lines 84–170), specifically the
  `catch (err)` block at lines 162–166.
- **Root cause:** The `catch` block *does* currently push an error message into the conversation
  (`{ role: "assistant", content: \`Error executing query: ${String(err)}\` }`) — but only when
  `submitQuery` itself throws (e.g., a rejected `fetch` due to network failure, or the explicit
  `throw new Error("Failed to start agent query stream.")` at line 101 when `!res.ok`). Verified
  by re-reading current lines 100–102 and 162–169: the throw-and-catch path exists. The actual gap
  `BUGS-REPORT.md` observed (§1.3) is a **consequence of bug 1.1**: before 1.1 is fixed, every
  request 404s against the Next.js server itself, `res.ok` is `false`, the code *does* throw and
  *does* push an error bubble — but the report's live manual test apparently did not visually
  register this bubble as an "error", and there is no distinct visual treatment (color, icon,
  `role="alert"`) distinguishing an error bubble from a normal assistant message, so it can read
  as just another (empty-ish) response. There is also no error surfaced for the case where the
  stream starts (`res.ok` true) but is later aborted mid-stream, or where `JSON.parse(dataText)`
  at line 128 throws on a malformed SSE frame (uncaught inside the `while` loop, but it *would*
  propagate up to the same `catch`, so this is fine) — however there is no `finally`-level guard
  restoring the placeholder assistant message if the stream fails immediately after being added
  at line 109 without ever getting `token` events.
- **Concrete fix approach:**
  1. Give error bubbles a distinct, assistant-message-adjacent but visually distinguishable
     treatment. In `apps/web/app/page.tsx`, change the `Message` interface (lines 7–12) to add an
     optional `isError?: boolean` field.
  2. In the `catch` block (lines 162–166), set `isError: true` on the pushed message:
     ```ts
     } catch (err) {
       setMessages((prev) => [
         ...prev,
         { role: "assistant", content: `Error executing query: ${String(err)}`, isError: true }
       ]);
     }
     ```
  3. In the message rendering block (around line 201), add `role="alert"` and an `error` CSS
     class when `message.isError` is true:
     `` <article key={idx} className={`message ${message.role}${message.isError ? " error" : ""}`} role={message.isError ? "alert" : undefined}> ``.
  4. Add a `.message.error` rule to `apps/web/app/styles.css` (e.g. a red-tinted left border/
     background so failed turns are visually obvious at a glance) — exact colors are a design
     choice, not specified here; keep consistent with the existing dark terminal theme.
  5. Additionally, if the placeholder assistant message (added at line 109) is still empty
     (`content.length === 0`) when the `catch` fires, replace that placeholder in place rather
     than appending a second bubble, so the user doesn't see two assistant turns for one failed
     submission:
     ```ts
     } catch (err) {
       setMessages((prev) => {
         const next = [...prev];
         const last = next[next.length - 1];
         if (last && last.role === "assistant" && last.content.length === 0) {
           next[next.length - 1] = { role: "assistant", content: `Error executing query: ${String(err)}`, isError: true };
           return next;
         }
         return [...next, { role: "assistant", content: `Error executing query: ${String(err)}`, isError: true }];
       });
     }
     ```
- **Acceptance criteria:**
  - Temporarily stop the API server (or point `NEXT_PUBLIC_API_URL` at an unreachable port) and
    submit a chat message: the UI must show a single, visually-distinct error bubble
    (`role="alert"`) with the failure text, not a silent no-op and not two stacked bubbles.
  - Restore the API and confirm a normal successful query still renders without the error
    styling.
- **Estimated effort:** S
- **Dependencies:** Should land **after 1.1** (so there is a real happy-path to contrast against
  during manual verification), but is not technically blocked by it.

---

### 1.4 — Cyclic workspace dependency between `packages/core` and `packages/skills`

- **Severity:** Low/Medium
- **Files:** `packages/core/package.json` (dependency on `"@smriti/skills": "workspace:^"`);
  `packages/skills/package.json` (dependency on `"@smriti/core": "workspace:*"`);
  `packages/core/src/types/skills-fallback.d.ts` (ambient module fallback, 4 lines);
  `packages/skills/src/built-ins.ts` line 1 (`import type { Skill } from "@smriti/core"`);
  `packages/skills/src/resolver.ts` line 1
  (`import type { PipelineContext, Skill, SkillBinding } from "@smriti/core"`); root
  `package.json` `build` script (splits `@smriti/core` and `@smriti/skills` into two sequential
  `pnpm --filter` invocations to work around the cycle).
- **Root cause:** `packages/skills` only needs **type-only** imports from `@smriti/core`
  (`Skill`, `SkillBinding`, and `PipelineContext["intent"]` via `resolver.ts`'s
  `ResolveSkillsInput.intent: PipelineContext["intent"]`) — confirmed by grepping
  `packages/skills/src/*.ts` for `@smriti/core`: both hits are `import type`, never a value
  import. `packages/core` only needs `@smriti/skills` at **runtime**, and always via dynamic
  `await import("@smriti/skills")` (3 call sites in `stages.ts`: lines 117, 186, 244) — never a
  static import — with an ambient module declaration
  (`packages/core/src/types/skills-fallback.d.ts`) already providing loose `any`-typed fallback
  signatures for `builtInSkills`/`resolveSkills` so `core` can typecheck without a structural
  dependency on `skills`'s real types. Despite this, **both packages declare the other as a
  normal `dependencies` entry** in `package.json`, which is what pnpm's workspace graph (and any
  DAG-based build tool) sees — hence the cyclic-dependency warning and the workaround of manually
  sequencing the root build script (`corepack pnpm --filter @smriti/core build && corepack pnpm --filter @smriti/skills build`
  — actually verified current root `package.json`: `@smriti/core` is built, *then*
  `@smriti/skills`, in that explicit order, before the `mcp`/`api`/`web`/`cli` group).
- **Concrete fix approach (break the cycle by making the type-only edge non-structural):**
  1. Create a new workspace package `packages/skill-types` (`@smriti/skill-types`) containing
     **only** type declarations, no runtime code: move `Skill`, `SkillBinding`,
     `TriggerCondition`, `ContextInjection` (currently `packages/core/src/types/skill.ts`, all 32
     lines) into `packages/skill-types/src/index.ts`, and add a minimal `Intent` type alias
     (extract the literal union currently inlined as `PipelineContext["intent"]` — check
     `packages/core/src/types/pipeline.ts` for where `intent` is declared on `PipelineContext` and
     lift that union type out as `export type Intent = "question" | "memory-op" | "settings-op" | "task";`
     or whatever the actual union is once re-read).
  2. `packages/core/src/types/skill.ts` becomes a re-export shim:
     `export * from "@smriti/skill-types";` (keeps every existing `import { Skill } from "@smriti/core"`
     call site working with zero changes elsewhere in `core`, `api`, etc.).
  3. `packages/core/package.json`: add `"@smriti/skill-types": "workspace:*"` to `dependencies`.
  4. `packages/skills/package.json`: replace the `"@smriti/core": "workspace:*"` dependency with
     `"@smriti/skill-types": "workspace:*"`.
  5. `packages/skills/src/built-ins.ts` line 1: change
     `import type { Skill } from "@smriti/core";` to `import type { Skill } from "@smriti/skill-types";`.
  6. `packages/skills/src/resolver.ts` line 1: change to
     `import type { Skill, SkillBinding, Intent } from "@smriti/skill-types";` and change the
     `ResolveSkillsInput.intent` field type from `PipelineContext["intent"]` to `Intent`.
  7. Now the dependency graph is: `skill-types` ← `skills`, and `skill-types` ← `core` ← `skills`
     (runtime only, via dynamic import — no `package.json` entry needed for `core` → `skills` at
     all once we also address step 8), which is **still cyclic at the `package.json` level**
     unless we also drop `core`'s structural dependency on `skills`. Since `core` never
     statically imports `@smriti/skills` (only dynamic `await import(...)`, always guarded by
     try/catch fallback-to-built-ins logic already in `stages.ts`), **remove
     `"@smriti/skills": "workspace:^"` from `packages/core/package.json`'s `dependencies`
     entirely.** Runtime resolution of `await import("@smriti/skills")` from within `core` at
     execution time works because in the final deployed/dev topology `@smriti/skills` is always
     installed as a sibling workspace package that `packages/api` (which depends on both `core`
     and, transitively or directly, needs `skills` resolvable in its own `node_modules`) — **this
     is the one genuinely risky step; verify it explicitly** (see Acceptance criteria) because
     pnpm's strict `node_modules` linking means a package can normally only resolve what it
     explicitly lists as a dependency. If removing the entry breaks the dynamic import at runtime
     (test in Acceptance criteria below), the fallback is to keep
     `"@smriti/skills": "workspace:^"` in `core`'s `dependencies` but downgrade it to
     `optionalDependencies` (pnpm still symlinks it into `node_modules` but some graph tools treat
     `optionalDependencies` edges differently) — try the full removal first since `skills` has no
     other consumers of its runtime exports besides `core`'s dynamic imports and `packages/api`
     (which already depends on `@smriti/skills`... verify via
     `grep -n "@smriti/skills" packages/api/package.json` — if present, `api`'s own dependency
     entry plus pnpm's workspace hoisting may already make it resolvable from `core` without a
     direct edge, but do not rely on hoisting; test explicitly).
  8. Delete `packages/core/src/types/skills-fallback.d.ts` once the ambient ad-hoc module
     declaration is no longer needed for typecheck — but only after confirming `core`'s
     typecheck still passes without it (the dynamic `await import("@smriti/skills")` calls in
     `stages.ts` will type as `any` either way since they're dynamic; the fallback file's real
     purpose was avoiding a *structural* type dependency, which is now moot once step 1–6 land,
     so it can likely stay OR go — verify empirically, don't assume either way, and prefer
     keeping it if removing it introduces new implicit-`any` typecheck noise).
- **Acceptance criteria:**
  - `corepack pnpm install` (frozen-lockfile‑safe) no longer prints
    `WARN There are cyclic workspace dependencies: /packages/core, /packages/skills`.
  - `corepack pnpm -r build` succeeds when invoked as a single recursive command (not just the
    manually-sequenced root `build` script) — this is the concrete proof the cycle is gone, since
    `pnpm -r` requires an acyclic graph to auto-order packages.
  - `corepack pnpm --filter @smriti/skills build` run in isolation (without building `core`
    first) succeeds.
  - Runtime check: start the API (`corepack pnpm --filter @smriti/api dev`) and send a query via
    `curl -N -X POST http://localhost:8787/api/agent/query -d '{"message":"Hi"}'` — the response
    must still include a `skills_resolved` event with `active` containing
    `"skill:concise-responder"`, proving `stages.ts`'s `await import("@smriti/skills")` still
    resolves correctly at runtime after `core`'s `package.json` dependency on `skills` is
    removed/changed.
  - `corepack pnpm --filter @smriti/core test` and `corepack pnpm --filter @smriti/skills test`
    both still pass.
- **Estimated effort:** M
- **Dependencies:** None functionally, but do this **after** 1.2 (which also touches
  `stages.ts`) to avoid merge conflicts in the same file; safe to parallelize with 1.5/1.6/1.8.

---

### 1.5 — `apps/web` lint is not CI-safe

- **Severity:** Medium
- **Files:** `apps/web/package.json` line 9 (`"lint": "next lint"`); no `eslint.config.*` or
  `.eslintrc*` anywhere in the repo (confirmed:
  `find . -iname "eslint.config.*" -o -iname ".eslintrc*" | grep -v node_modules` returns
  nothing). Installed Next.js version resolves to `15.5.19` (confirmed via
  `node_modules/.pnpm/next@15.5.19...`), which already emits the deprecation notice for
  `next lint` ahead of the Next 16 removal.
- **Root cause:** `next lint` with no committed ESLint config launches an interactive setup
  wizard on first run; under a non-TTY shell (any CI runner, or a coding agent's shell) it exits
  non-zero immediately instead of running lint.
- **Concrete fix approach:**
  1. Add `apps/web/eslint.config.mjs` (flat config, since `next lint` itself is deprecated in
     Next 16 — using flat config now means the config keeps working when the script is switched
     to plain `eslint` later):
     ```js
     import { FlatCompat } from "@eslint/eslintrc";
     import path from "node:path";
     import { fileURLToPath } from "node:url";

     const compat = new FlatCompat({
       baseDirectory: path.dirname(fileURLToPath(import.meta.url))
     });

     export default [
       ...compat.extends("next/core-web-vitals", "next/typescript")
     ];
     ```
  2. Add the necessary devDependencies to `apps/web/package.json`: `eslint`, `eslint-config-next`,
     `@eslint/eslintrc` (versions matching whatever `eslint-config-next` ships for Next 15.x —
     check the installed `next` version's companion `eslint-config-next` release and pin the same
     major/minor).
  3. Leave the `"lint": "next lint"` script as-is for now (it will pick up the committed flat
     config automatically and stop prompting); optionally rename it to `"lint": "eslint ."` in a
     follow-up once Next 16 fully drops `next lint`, but that's out of scope here — don't
     preemptively break the working `next lint` invocation while Next 15 is still in use.
- **Acceptance criteria:**
  - `corepack pnpm --filter @smriti/web lint` run from a non-TTY shell
    (`printf '' | corepack pnpm --filter @smriti/web lint` or simply run it under
    `bash_execute`, which is inherently non-TTY) exits 0 (or exits non-zero **only** due to real
    lint violations, never due to the interactive wizard) and prints normal ESLint output, not a
    "How would you like to configure ESLint?" prompt.
  - `corepack pnpm lint` (root, recursive) no longer fails at `@smriti/web` with
    `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`.
- **Estimated effort:** S
- **Dependencies:** None. Independent, parallelizable with everything else.

---

### 1.6 — Drizzle-kit schema push is not scriptable non-interactively

- **Severity:** Low
- **Files:** `packages/db/drizzle.config.ts` (whole file, 12 lines); `packages/db/package.json`
  lines 13–14 (`"db:generate": "drizzle-kit generate"`, `"db:push": "drizzle-kit push"`);
  `packages/db/migrations/0000_initial.sql` (already exists, confirmed present with 7 enum types
  and multiple `CREATE TABLE` statements).
- **Root cause:** `drizzle-kit push` diffs the live DB against the schema and prompts
  interactively for destructive/ambiguous changes; under a non-TTY shell it hard-fails with
  `Error: Interactive prompts require a TTY terminal`. A migration file already exists, meaning
  the project has already adopted the generate+migrate workflow in principle but the scripts
  still expose `db:push` as the primary/only-documented command.
  the fallback default connection string (matches `drizzle.config.ts` line 8,
  `postgres://smriti:smriti@localhost:5432/smriti`).
- **Concrete fix approach:**
  1. Add a `"db:migrate": "drizzle-kit migrate"` script to `packages/db/package.json` (currently
     absent — only `db:generate` and `db:push` exist).
  2. Update `README.md`'s setup/deployment instructions (search for the current `db:push`
     mention — `grep -n "db:push\|drizzle-kit" README.md`) to document the non-interactive
     sequence: `pnpm --filter @smriti/db db:generate` (only when the schema changed and a new
     migration file is needed) followed by `pnpm --filter @smriti/db db:migrate` (applies
     pending migration files from `packages/db/migrations/`, fully non-interactive) as the
     **standard** workflow; keep `db:push` documented only as an explicit opt-in
     "quick local prototyping, will prompt interactively" escape hatch, not the default path.
  3. Do **not** remove `db:push` — some contributors may still want schema-diff-and-push for
     rapid local iteration; just stop it being the *only*/*first* documented option.
- **Acceptance criteria:**
  - `cd packages/db && DATABASE_URL=postgres://smriti:smriti@localhost:5432/smriti corepack pnpm db:migrate`
    runs to completion with exit code 0 against a fresh Postgres instance with no existing schema,
    with no interactive prompt at any point, and results in the same tables/enums that
    `0000_initial.sql` defines.
  - Re-running the same `db:migrate` command a second time (idempotency check) exits 0 and makes
    no further changes (drizzle's migration table already marks `0000_initial.sql` as applied).
- **Estimated effort:** S
- **Dependencies:** None.

---

### 1.7 — Unit tests are not isolated from a real Postgres connection

- **Severity:** Low
- **Files:** `packages/core/src/pipeline/__tests__/pipeline.test.ts` (whole file); the DB-touching
  stages it exercises transitively: `MemoryRetriever` (`stages.ts` lines 30–108, DB read inside
  the `if (process.env.QDRANT_URL)` branch), `SkillResolver` (lines 110–168, DB read wrapped in
  try/catch that silently falls back), `TokenBudgetManager` (lines 170–226, DB read for skill
  costs, also try/catch-guarded), `MemoryWriter` (lines 475–555, DB insert inside try/catch,
  `console.error("MemoryWriter error:", err)` at line 544), `AuditLogger` (lines 557–588, DB
  insert inside try/catch, `console.error("AuditLogger writing error:", err)` at line 584); the DB
  client singleton in `packages/db/src/index.ts` lines 1–7 (`const client = postgres(connectionString); export const db = drizzle(client, { schema });` —
  eagerly constructed at module-import time, no lazy init, no DI seam).
- **Root cause:** No `vitest.config.*` exists anywhere in the repo (confirmed via
  `find . -iname "vitest.config.*" -not -path "*/node_modules/*"` → empty) and no test file calls
  `vi.mock("@smriti/db", ...)`. Every stage that needs DB access does so via
  `const { db, ... } = await import("@smriti/db")` inline, which — absent a mock — resolves the
  real singleton `db` client pointed at `DATABASE_URL` (or the hardcoded
  `postgres://smriti:smriti@localhost:5432/smriti` fallback). Because every DB call site in
  `stages.ts` is already wrapped in `try { ... } catch (err) { console.error(...); }`, the test
  suite doesn't *fail* when Postgres is unreachable or the schema doesn't exist — it just emits
  stderr noise and silently exercises the fallback path, meaning **the pipeline tests currently
  test the fallback/error-tolerance behavior, not the real DB-integration behavior**, without that
  being an explicit, intentional test design choice.
- **Concrete fix approach:**
  1. At the top of `packages/core/src/pipeline/__tests__/pipeline.test.ts`, before any other
     imports, add a `vi.mock("@smriti/db", () => ({ ... }))` block that provides a minimal
     chainable fake matching the subset of the Drizzle query builder surface actually used by
     `stages.ts`: `db.select().from().where()` (used by `MemoryRetriever`, `SkillResolver`,
     `TokenBudgetManager`), `db.insert().values()` (used by `MemoryWriter`, `AuditLogger`), and
     re-exported table objects (`memories`, `skills`, `toolBindings`, `modelConfigs`,
     `auditLogs`) as opaque placeholder objects (their identity doesn't matter since the mocked
     query builder ignores them). Example shape:
     ```ts
     import { vi } from "vitest";

     function chainable(result: unknown[] = []) {
       const builder: any = {
         from: () => builder,
         where: () => Promise.resolve(result),
         values: () => Promise.resolve(undefined)
       };
       return builder;
     }

     vi.mock("@smriti/db", () => ({
       db: {
         select: () => chainable([]),
         insert: () => ({ values: () => Promise.resolve(undefined) }),
         update: () => ({ set: () => ({ where: () => Promise.resolve(undefined) }) }),
         delete: () => ({ where: () => Promise.resolve(undefined) })
       },
       memories: {},
       skills: {},
       toolBindings: {},
       modelConfigs: {},
       auditLogs: {}
     }));
     ```
     Adjust the exact chain shape by re-reading each call site's actual chain (e.g.
     `db.select().from(memories).where(inArray(memories.id, memoryIds))` needs `.where()` to
     resolve to an array of fake DB rows when a test wants to exercise the "memory found" path —
     make the mock's default empty-array behavior the baseline, and use `vi.mocked(db.select)...mockReturnValueOnce(...)`
     per-test where a specific test needs to simulate rows).
  2. Also mock `@smriti/memory`'s `QdrantMemoryClient` and `@smriti/auth`'s
     `decryptForUser`/`encryptForUser` if any new test exercises the `QDRANT_URL`-gated branch in
     `MemoryRetriever`/`MemoryWriter` (not required for the existing two tests, which run with
     `QDRANT_URL` unset in the test environment, but document this so a future test author knows
     the seam exists).
  3. Confirm `process.env.DATABASE_URL` is intentionally left unset in the test environment (or
     explicitly set to an obviously-fake value like `postgres://mock:mock@127.0.0.1:1/mock` in a
     test setup file) so that if the mock is ever accidentally bypassed, the test fails fast with
     a connection error instead of silently hitting a real local Postgres a developer happens to
     have running.
- **Acceptance criteria:**
  - Run `corepack pnpm --filter @smriti/core test` twice: once with no local Postgres reachable
    at all (e.g. `docker stop` any local Postgres container, or run in an environment without
    one), and once with a local Postgres running with the real schema applied. Both runs must
    produce **identical** pass/fail results and **zero** `console.error` output containing
    `"PostgresError"`, `"MemoryWriter error"`, or `"AuditLogger writing error"` — proving the
    tests no longer depend on (or tolerate-by-accident) a live DB connection.
- **Estimated effort:** M
- **Dependencies:** Should land after **1.2** (both touch `pipeline.test.ts`); do 1.2 first, then
  layer the `vi.mock` on top in the same or an immediately-following commit to avoid rebasing a
  large test-file diff twice.

---

### 1.8 — Latent SSRF surface in MCP tool registration (defense-in-depth)

- **Severity:** Low (defense-in-depth; not currently exploitable)
- **Files:** `packages/api/src/index.ts`, `CreateMcpToolSchema` (lines 70–73:
  `z.object({ name: z.string().min(1), url: z.string().url() }).strict()`); the
  `POST /api/tools/mcp` handler (line 622 onward); `packages/core/src/pipeline/stages.ts`,
  `ToolCallInterceptor.run()` (lines 385–454), specifically the `fetch(manifest.url, ...)` call at
  line 415.
- **Root cause:** `z.string().url()` only validates URL *syntax*, not scheme or target-host
  safety — `http://169.254.169.254/latest/meta-data/`, `http://localhost:5432`,
  `http://10.0.0.1/`, etc. all pass. Today this is inert because `ToolCallInterceptor` only
  dereferences `manifest.url` when a stored binding's `source === "mcp"` (line 412) — confirmed
  the code path is live and does perform a real `fetch(manifest.url, { method: "POST", ... })` at
  line 415, so this is **not** as inert as `BUGS-REPORT.md` implies for the general
  `ToolCallInterceptor` path (only the *hardcoded string return* framing in the report referred to
  bindings that aren't `source === "mcp"`, or where `manifest.url` is falsy) — re-verify: line
  412–431 shows the MCP-sourced branch **does** call `fetch` against the stored URL whenever a
  tool call's name matches a registered `mcp` binding. This makes the SSRF surface **more
  immediately relevant than the audit's "not yet exploitable" framing suggested** — any user who
  can (a) register an MCP tool via `POST /api/tools/mcp` with an internal URL, and (b) get the
  model to emit a `tool_call` with a matching `name` (the mock `ModelRouter` never emits tool
  calls, but a real OpenAI-compatible provider with function-calling could), can trigger a POST
  request from the API's server-side network to an attacker-chosen internal address. Flag this
  upgrade in the plan's priority framing (see §4/Execution order) relative to the original audit.
- **Concrete fix approach:**
  1. In `packages/api/src/index.ts`, replace the `url: z.string().url()` field in
     `CreateMcpToolSchema` (line 71) with a custom refinement:
     ```ts
     const CreateMcpToolSchema = z.object({
       name: z.string().min(1),
       url: z.string().url().refine(isSafeMcpUrl, {
         message: "MCP server URL must be a public https:// address, not a private/loopback/link-local host."
       })
     }).strict();
     ```
  2. Implement `isSafeMcpUrl` (add near the top of `packages/api/src/index.ts`, or in a new
     `packages/api/src/security.ts` module if the team prefers separating validation helpers):
     ```ts
     function isSafeMcpUrl(value: string): boolean {
       let parsed: URL;
       try {
         parsed = new URL(value);
       } catch {
         return false;
       }
       if (parsed.protocol !== "https:") return false;
       const host = parsed.hostname;
       if (host === "localhost" || host === "0.0.0.0") return false;
       // Block RFC 1918 / loopback / link-local / cloud-metadata ranges by literal IP.
       const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
       if (ipv4) {
         const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
         if (a === 127) return false;               // loopback
         if (a === 10) return false;                 // 10.0.0.0/8
         if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12
         if (a === 192 && b === 168) return false;   // 192.168.0.0/16
         if (a === 169 && b === 254) return false;   // link-local / cloud metadata
       }
       if (host === "::1") return false;             // IPv6 loopback
       return true;
     }
     ```
     Note: this is a **hostname/literal-IP denylist**, not a DNS-resolution check — it does not
     protect against DNS rebinding (a hostname that resolves to an internal IP at fetch time).
     Given this is explicitly scoped as "defense-in-depth" for a currently-low-severity item, a
     literal-IP denylist at registration time plus the https-only requirement is a reasonable,
     bounded first pass; a follow-up hardening item (resolve-and-check-IP at *fetch* time inside
     `ToolCallInterceptor`, not just at registration time) should be filed separately if/when this
     becomes higher priority — note this explicitly as a known limitation in the PR description.
  3. Add a second, defense-in-depth check directly in `ToolCallInterceptor.run()`
     (`stages.ts` line 415, immediately before the `fetch(manifest.url, ...)` call): re-validate
     `manifest.url` with the same `isSafeMcpUrl` check (import it from `packages/api`... but
     `packages/core` cannot depend on `packages/api` — instead, duplicate the minimal check
     locally in `packages/core` or, better, extract `isSafeMcpUrl` into `packages/core`'s own
     `src/security/url-safety.ts` and have `packages/api` import it from there, so there is a
     single source of truth reused by both the registration-time Zod schema and the
     execution-time interceptor). This matters because a URL could be safe at registration time
     but the check should still run at execution time as a second layer (e.g., if validation
     logic ever changes, or a row is inserted by a path that bypasses the Zod schema).
- **Acceptance criteria:**
  - `POST /api/tools/mcp` with `{"name": "evil", "url": "http://169.254.169.254/latest/meta-data/"}`
    returns `400 INVALID_REQUEST` (rejected for non-https scheme).
  - `POST /api/tools/mcp` with `{"name": "evil2", "url": "https://169.254.169.254/"}` returns
    `400 INVALID_REQUEST` (rejected for link-local IP).
  - `POST /api/tools/mcp` with `{"name": "evil3", "url": "https://localhost:9999/"}` returns
    `400 INVALID_REQUEST`.
  - `POST /api/tools/mcp` with a normal public `https://example.com/mcp` URL is accepted
    (`200`/`201` per whatever the handler currently returns on success).
  - A unit test in a new `packages/api/src/__tests__/mcp-url-safety.test.ts` (or wherever
    `packages/api` test conventions land per item 3.5) directly exercises `isSafeMcpUrl` against
    the cases above without needing a live DB/HTTP server.
- **Estimated effort:** S
- **Dependencies:** None. Safe to parallelize with everything else; does not touch any file also
  touched by 1.2/1.4/1.7.

---

### 1.9 — `context.emittedEvents` silently drops events emitted from inside a stage's own `run()` (newly discovered; not in BUGS-REPORT.md)

- **Severity:** Low standalone, but **High-impact interaction** with 1.2 (must be fixed together)
- **Files:** `packages/core/src/pipeline/pipeline.ts`, `SmritiPipeline.run()` (lines 7–39),
  specifically the `handleEvent` closure (lines 13–18) and the `emit()` helper (lines 63–65).
- **Root cause:** `handleEvent` closes over the outer `let context` variable and does
  `context = emit(context, event)` (i.e., reassigns the *outer* binding) whenever it's called —
  including when it's called *from inside* a stage's own `run(context, onEvent)` method (stages
  are passed `handleEvent` as their `onEvent` parameter). But each stage's `run()` method receives
  `context` as a **plain function parameter** — a snapshot captured at call time — and, per the
  existing `PassThroughStage` pattern, returns a **new** object built by spreading that same
  parameter snapshot (e.g. `MemoryRetriever.run()` line 103–106:
  `return { ...context, retrievedMemories };`, where `context` refers to the function's own
  parameter, not whatever the outer pipeline-level variable has been reassigned to in the
  meantime). When the pipeline's `for` loop then does
  `context = await stage.run(context, handleEvent)` (line 26), it overwrites the outer variable
  with this returned object — which is built from the *pre-call* snapshot and therefore does
  **not** include any events that were appended to `context.emittedEvents` via nested
  `handleEvent`/`onEvent` calls made *during* that same stage's execution. Those nested-call
  events are still correctly forwarded to the live SSE subscriber (because `handleEvent` also
  does `if (onEvent) await onEvent(event);`, and *that* callback is the real one passed in from
  `packages/api/src/index.ts` line 407–412, which writes directly to the SSE stream) — so **live
  streaming behavior is unaffected** — but the `context.emittedEvents` array returned from
  `pipeline.run()` (used only by `pipeline.test.ts` today) ends up recording only whichever events
  were appended *between* stage-loop iterations (i.e., exactly the `getStageEvent()`-sourced
  events from 1.2, plus `pipeline_start`/`pipeline_end`), never the ones emitted from inside a
  stage body. This is precisely why the existing `pipeline.test.ts` assertion (lines 53–61) lists
  no `token` events and a single `memory_retrieved`/`memory_written` each — it was inadvertently
  asserting against the *broken* bookkeeping, not real behavior, and is exactly why 1.2's live-SSE
  duplicate-event bug was never caught by a unit test.
- **Concrete fix approach:**
  1. In `packages/core/src/pipeline/pipeline.ts`, replace the `context`-spreading event
     bookkeeping with a plain mutable array that isn't subject to the stage-return overwrite
     problem:
     ```ts
     async run(
       input: PipelineInput,
       onEvent?: (event: PipelineEvent) => void | Promise<void>
     ): Promise<PipelineContext> {
       let context = createInitialContext(input);
       const allEvents: PipelineEvent[] = [];
       const startedAt = Date.now();

       const handleEvent = async (event: PipelineEvent) => {
         allEvents.push(event);
         if (onEvent) {
           await onEvent(event);
         }
       };

       await handleEvent({
         event: "pipeline_start",
         data: { requestId: input.requestId, timestamp: input.timestamp }
       });

       for (const stage of this.stages) {
         context = await stage.run(context, handleEvent);
       }

       await handleEvent({
         event: "pipeline_end",
         data: {
           tokensIn: context.inputTokens,
           tokensOut: estimateTokens(context.responseText),
           totalLatencyMs: Date.now() - startedAt,
           cacheHit: false
         }
       });

       return { ...context, emittedEvents: allEvents };
     }
     ```
  2. Delete the now-unused `emit()` helper function (lines 63–65) since bookkeeping no longer
     goes through `context`.
  3. `createInitialContext` (lines 42–61) can keep initializing `emittedEvents: []` on the
     `PipelineContext` type for backward compatibility with the type shape, since it's
     overwritten wholesale at the `return` statement above; alternatively, if nothing else in the
     codebase reads `context.emittedEvents` mid-pipeline (confirm via
     `grep -rn "emittedEvents" packages/ apps/` — as of this audit, only `pipeline.ts` itself and
     `pipeline.test.ts` reference it), consider removing the field from `PipelineContext`
     entirely and returning `{ context, emittedEvents: allEvents }` as a distinct return shape
     instead of bolting `emittedEvents` onto `context`. **Prefer the minimal, lower-risk change
     (keep the field, just populate it correctly)** unless the coding agent confirms no other
     consumer depends on the current `PipelineContext.emittedEvents` type shape.
- **Acceptance criteria:** covered by 1.2's acceptance criteria (the updated
  `pipeline.test.ts` assertions in 1.2 step 8 are the direct proof this item is fixed — they would
  fail if 1.9 were not also fixed, since `token` events and the real per-stage events would still
  be missing from `result.emittedEvents` otherwise).
- **Estimated effort:** S (small diff, but conceptually load-bearing for 1.2's test to be
  meaningful)
- **Dependencies:** Implement in the same change as **1.2**; there is no independent value in
  fixing one without the other (1.2's stage-emission moves would leave `emittedEvents` broken
  without 1.9, and 1.9 alone has no user-visible effect without 1.2 since nothing outside tests
  reads `emittedEvents`).

---

## Section 2 — Missing / incomplete features

### 2.1 — Only 1 of 7 documented frontend routes exists

- **Severity:** High
- **Files:** `apps/web/app/` (currently only `layout.tsx`, `page.tsx`, `styles.css` —
  re-confirmed via `find apps/web/app -type f`: no other files exist); `AGENT.md` §8.1
  (lines 393–402) lists the 7 required routes: `/auth`, `/` (chat), `/settings`, `/memory`,
  `/skills`, `/tools`, `/logs`.
- **Root cause:** The backend already implements the full API surface for every missing
  route (confirmed by re-grepping `packages/api/src/index.ts`, 842 lines): `/api/memory`,
  `/api/memory/:id`, `/api/memory/search`, `/api/memory/export` (lines 433, 472, 482, 486);
  `/api/skills`, `/api/skills/:id/toggle`, `/api/skills/:id` (495/527, 562, 603); `/api/tools`,
  `/api/tools/mcp` (613, 622/650); `/api/logs`, `/api/logs/:requestId` (660, 669); `/api/settings`
  (684 GET, 728 PATCH); `/api/auth/session` (779 POST, 823 DELETE). Only the UI layer is missing,
  not the data layer. This item and 2.2 should be scoped as one connected body of work since they
  land in the same directory and share layout/nav chrome.
- **Concrete fix approach (per-route, in build order that respects AGENT.md §16's roadmap —
  auth first since every other page needs an authenticated session to call its API):**
  1. **Shared shell first:** add a persistent nav/sidebar component (e.g.
     `apps/web/app/components/AppShell.tsx`) listing the 6 authenticated routes
     (`/`, `/settings`, `/memory`, `/skills`, `/tools`, `/logs`), wrap it around
     `apps/web/app/layout.tsx`'s `{children}` — but only when NOT on `/auth` (check `usePathname()`
     or use a Next.js route group: `app/(app)/layout.tsx` for the 6 authenticated pages vs.
     `app/(auth)/auth/page.tsx` standing alone outside that group). Prefer the route-group
     approach — it lets `/auth` render without the shell/nav without extra conditionals.
  2. **`/settings`** (`apps/web/app/(app)/settings/page.tsx`): fetch `GET /api/settings` on
     mount, render categorized form sections (model/provider tier, BYO API key input,
     token budget policy, skill defaults — see AGENT.md §10 for the exact category list),
     submit via `PATCH /api/settings` with partial diffs.
  3. **`/memory`** (`apps/web/app/(app)/memory/page.tsx`): paginated list from
     `GET /api/memory`, a search box wired to `GET /api/memory/search`, a delete button per row
     wired to `DELETE /api/memory/:id`, and an "Export" button wired to `POST /api/memory/export`
     (trigger a file download of the returned JSON via a `Blob` + `URL.createObjectURL`).
  4. **`/skills`** (`apps/web/app/(app)/skills/page.tsx`): list from `GET /api/skills`, an
     enable/disable toggle per row wired to `PATCH /api/skills/:id/toggle`, a delete action wired
     to `DELETE /api/skills/:id`, and an "Add custom skill" form (JSON editor or structured form
     matching the `Skill` type in `packages/core/src/types/skill.ts`) wired to `POST /api/skills`.
  5. **`/tools`** (`apps/web/app/(app)/tools/page.tsx`): list from `GET /api/tools`, a
     "Register MCP server" form (name + HTTPS URL) wired to `POST /api/tools/mcp` — client-side
     validate the URL against the same `isSafeMcpUrl` allow-scheme check being added in fix 1.8 so
     users get immediate feedback instead of a round-trip 400 — and a remove action wired to
     `DELETE /api/tools/mcp/:id`.
  6. **`/logs`** (`apps/web/app/(app)/logs/page.tsx`): paginated/filterable table from
     `GET /api/logs` (filters: date range, requestId, stage), row click opens a detail view
     (drawer or nested route `/logs/[requestId]`) fetching `GET /api/logs/:requestId` and
     rendering the full per-stage pipeline trace (reuse the `PipelineEvent` type from
     `packages/core/src/types/events.ts` to render a stage timeline, mirroring the existing SSE
     event handling already written in `page.tsx` lines 139–142 for live queries).
  7. Use `@tanstack/react-query` (already a dependency in `apps/web/package.json`) for all of the
     above data fetching/mutation instead of ad-hoc `useState`+`useEffect`, since it is already
     installed but currently unused anywhere in the codebase (confirmed via
     `grep -rn "react-query" apps/web/app` returning nothing) — this keeps the new pages
     consistent and gives free caching/invalidation for list+mutate flows.
- **Acceptance criteria:** all 7 routes in AGENT.md §8.1 return 200 and render real data from a
  seeded backend (not empty states) when navigated to directly; each mutation (skill toggle,
  memory delete, tool registration/removal, settings update) round-trips against the live API and
  is reflected in the UI without a full page reload.
- **Estimated effort:** L (this is the single largest item in the whole plan — six new pages plus
  a shared shell/nav). Consider splitting into one sub-task per route for parallel execution by
  multiple coding agents, with the shared shell (step 1) landing first as a prerequisite.
- **Dependencies:** `/settings`, `/memory`, `/skills`, `/tools`, `/logs` all depend on the shared
  shell (step 1) but are otherwise independent of each other and can be built in parallel. Should
  land after 1.1 (API base URL wiring) since every one of these pages needs working
  frontend→backend fetches, and ideally after 2.2 (auth page) since AGENT.md mandates `/auth` be
  the only unauthenticated route — without it, the dev-fallback identity is the only way to
  exercise these pages locally, which is acceptable for initial development but should not ship.

### 2.2 — No Clerk-embedded auth page

- **Severity:** High
- **Files:** `apps/web/package.json` (dependencies list re-checked in full — **no
  `@clerk/nextjs` or `@clerk/clerk-react` dependency exists at all**, confirmed by reading the
  complete `dependencies`/`devDependencies` blocks); `apps/web/app/` (no `auth/` directory);
  `AGENT.md` lines 264–266 (mandates `/auth` as "the only unauthenticated route", embedded
  `<SignIn />`, no redirects/pop-ups); `packages/auth/src/clerk.ts` (backend-side JWT
  verification already implemented via `jose`'s `createRemoteJWKSet`/`jwtVerify` against Clerk's
  JWKS endpoint — this part is real and working, it is purely the frontend embed that is
  missing); `.env.example` (already has `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` — the
  publishable key is present and ready for frontend use, but only consumed by nothing today).
- **Root cause:** The project has real backend JWT verification wired to Clerk's JWKS but has
  never added the Clerk frontend SDK or built the actual sign-in page, so end users have no way
  to authenticate through the UI at all — the app only ever runs under the dev-fallback identity
  (`packages/auth/src/clerk.ts` `verifyIdentity()`, lines 18–24: when no token is provided and
  `allowDevFallback && nodeEnv !== "production"`, returns a synthetic dev identity). This explains
  why every `curl` command in `BUGS-REPORT.md`'s appendix worked with no auth headers.
- **Concrete fix approach:**
  1. Add `@clerk/nextjs` to `apps/web/package.json` dependencies (this is the officially
     supported Next.js App Router integration and is what provides the embedded, no-redirect
     `<SignIn />` component AGENT.md requires).
  2. Wrap `apps/web/app/layout.tsx`'s `<body>` in `<ClerkProvider>` (from `@clerk/nextjs`),
     reading `publishableKey` from `process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` — note this
     requires adding a `NEXT_PUBLIC_`-prefixed mirror of the existing `CLERK_PUBLISHABLE_KEY` env
     var to `.env.example` (Next.js only exposes `NEXT_PUBLIC_*` vars to the browser bundle; the
     existing unprefixed `CLERK_PUBLISHABLE_KEY` is presumably intended for a server-only use, but
     since the publishable key is not a secret, exposing a `NEXT_PUBLIC_` copy is safe and
     standard Clerk practice).
  3. Create `apps/web/app/auth/page.tsx` outside the authenticated route group described in 2.1
     step 1, rendering `<SignIn routing="hash" />` (hash-based routing keeps the user on `/auth`
     with no full-page navigation, satisfying "no redirects, no pop-ups, no leaving the page")
     inside a centered layout matching the app's existing visual style
     (`apps/web/app/styles.css`).
  4. Add Next.js middleware (`apps/web/middleware.ts`) using `clerkMiddleware()` from
     `@clerk/nextjs/server`, configured so `/auth` is public and all other routes require a
     session — this is what actually enforces "the only unauthenticated route" rather than just
     rendering the sign-in UI without gating anything else.
  5. On successful Clerk sign-in, exchange the Clerk session JWT for SmritiAI's internal session
     token per AGENT.md §5.2 by calling the already-implemented `POST /api/auth/session` (line
     779 in `packages/api/src/index.ts`) from a client-side effect after Clerk reports a signed-in
     user (e.g. via Clerk's `useAuth()` hook's `getToken()`), storing the returned internal token
     (per AGENT.md, 15-minute lifetime, refreshable) and attaching it as the `Authorization`
     header on all subsequent `fetch` calls to the API (including the existing chat query call
     fixed in 1.1) instead of relying on the dev-fallback path.
  6. Add a "sign out" action (Clerk's `useClerk().signOut()`) that also calls
     `DELETE /api/auth/session` to revoke the internal token server-side.
- **Acceptance criteria:** visiting any authenticated route while signed out redirects (via
  middleware) to `/auth`; the embedded `<SignIn />` completes email/password and OAuth flows
  without leaving `/auth`; after sign-in, an internal session token is present and successfully
  authorizes a real `/api/agent/query` call (verify via network inspection that the
  `Authorization` header is set and the response is not the dev-fallback identity); signing out
  clears the session and blocks further authenticated API calls.
- **Estimated effort:** M
- **Dependencies:** Should land before or alongside 2.1's shared shell (step 1) since the route
  group split (`(app)` vs `(auth)`) and the middleware gating decision are easiest to make
  together, rather than retrofitting middleware onto an already-built shell.

### 2.3 — Magic link auth has no stub at all

- **Severity:** Low
- **Files:** `AGENT.md` line 266 ("Magic link auth is planned for v2 (scaffold the interface
  now, leave implementation stubbed)."); repo-wide search re-run this session
  (`grep -ri "magic.link" -r . --include="*.ts" --include="*.tsx"` excluding `node_modules`)
  confirms **zero** matches outside `AGENT.md` itself.
- **Root cause:** The instruction to scaffold-only was never acted on at all — not even an
  unused type or a disabled UI element exists.
- **Concrete fix approach:** Add a minimal, clearly-stubbed interface so the intent is visible
  without implementing real behavior:
  1. In `packages/auth/src/clerk.ts` (or a new `packages/auth/src/magic-link.ts`), add an
     exported stub: `export function requestMagicLink(_email: string): never { throw new
     AuthError("NOT_IMPLEMENTED", "Magic link auth is planned for v2."); }` (reuse the existing
     `AuthError` class from `packages/auth/src/errors.ts` so it fits the existing error-handling
     convention rather than a bare `Error`).
  2. On the `/auth` page built in 2.2, add a disabled "Sign in with magic link (coming soon)"
     button/link so the v2 intent is visible in the UI without being clickable — do not wire it to
     the stub function above (a disabled UI control is sufficient scaffolding; wiring a disabled
     button to a throwing function adds no value).
  3. Add a one-line note to `TODO.md` under a "Deferred" section: "Magic link auth — scaffolded
     stub only, real implementation planned for v2 per AGENT.md §5.1."
- **Acceptance criteria:** `packages/auth` exports a named, documented stub function; `/auth`
  visibly communicates the planned-but-not-yet-available magic link option; `TODO.md` reflects
  the deferred status accurately (closing the documentation-drift gap noted in 3.6).
- **Estimated effort:** S
- **Dependencies:** Land after 2.2 (needs the `/auth` page to exist before adding UI to it).

### 2.4 — Only 1 of 5 documented model adapters is implemented

- **Severity:** Medium
- **Files:** `AGENT.md` §5.2-area roadmap (line 772, milestone 12) and the adapter list itself
  (re-confirmed by reading `packages/core/src/types/model.ts` in full, 29 lines — the
  `ModelAdapter` interface is provider-agnostic: `complete(payload): AsyncIterator<StreamChunk>`,
  `tokenize(text): number`, `maxContextWindow`, `supportedFeatures`); `packages/core/src/model/`
  (re-confirmed via `find` — contains only `index.ts` (1-line re-export),
  `openai-compatible.ts`, and its test file — no `anthropic.ts`, `gemini.ts`, `deepseek.ts`, or
  `ollama.ts`); `packages/core/src/pipeline/stages.ts` `ModelRouter.run()` (lines 279–360,
  re-read in full this session) — regardless of `config.tier` (`"fast"|"balanced"|"powerful"|
  "local"`), the tier only ever changes which model *name string* is passed to the **same**
  `OpenAICompatibleAdapter` (lines 338–347: `"local"` tier sets `model = "llama3"` but still
  routes through `OpenAICompatibleAdapter` with an OpenAI-compatible base URL, which is only
  correct if the user's "local" endpoint happens to speak the OpenAI-compatible protocol, e.g.
  Ollama's or LM Studio's OpenAI-compatible shim — it does not actually construct a distinct
  `OllamaAdapter`).
- **Root cause:** Only the OpenAI-compatible adapter was ever built; the other four adapters in
  AGENT.md's explicit list (`AnthropicAdapter`, `OpenAIAdapter` — note AGENT.md lists both a
  generic `OpenAIAdapter` and treats "OpenAI-compatible" as satisfying it, `GeminiAdapter`,
  `DeepseekAdapter`, `OllamaAdapter`) were never started, and `TODO.md` doesn't even list them as
  outstanding (see 3.6 documentation drift).
- **Concrete fix approach:**
  1. Create one new file per adapter under `packages/core/src/model/`: `anthropic.ts`,
     `gemini.ts`, `deepseek.ts`, `ollama.ts` — each implementing the existing `ModelAdapter`
     interface from `packages/core/src/types/model.ts` (do not change the interface; all five
     adapters must satisfy the same contract so `ModelRouter` can swap between them
     transparently).
  2. `AnthropicAdapter`: wrap the Anthropic Messages API (`POST
     https://api.anthropic.com/v1/messages` with `stream: true`), translating
     `NormalizedPayload.messages` (which uses OpenAI-style `role: "system"|"user"|"assistant"|
     "tool"`) into Anthropic's format (system prompt is a top-level field, not a message with
     role `"system"`), and translating Anthropic's SSE event stream into this project's
     `StreamChunk` union (`{type:"token"}`, `{type:"tool_call"}`, `{type:"done"}`).
  3. `GeminiAdapter`: wrap Google's Generative AI streaming endpoint, similarly translating
     message roles (Gemini uses `"user"`/`"model"` and a separate `systemInstruction` field).
  4. `DeepseekAdapter`: Deepseek's API is OpenAI-compatible, so this can likely be a thin
     subclass/wrapper around the existing `OpenAICompatibleAdapter` with a fixed `baseUrl`
     default (`https://api.deepseek.com`) rather than a full reimplementation — verify against
     Deepseek's current API docs before assuming full compatibility (e.g. tool-call schema
     nuances).
  5. `OllamaAdapter`: wrap Ollama's local `/api/chat` streaming endpoint (default
     `http://localhost:11434`) — note Ollama also offers an OpenAI-compatible shim at `/v1/*`
     which could similarly reuse `OpenAICompatibleAdapter`, but a native adapter is preferable
     for local models since it exposes Ollama-specific options (e.g. `num_ctx`) that the
     OpenAI-compatible shim may not surface.
  6. Update `packages/core/src/model/index.ts` to re-export all five adapters.
  7. Update `ModelRouter.run()` in `stages.ts` (lines 279–360) to select the adapter class based
     on `config.providerRef` (already a free-text field per `ModelConfig` in
     `packages/core/src/types/model.ts`) rather than always constructing
     `OpenAICompatibleAdapter` — e.g. `providerRef` values like `"anthropic"`, `"gemini"`,
     `"deepseek"`, `"ollama"`, `"openai-compatible"` (default/fallback) map to the corresponding
     adapter class. Keep the existing dev/test mock-streaming branch (lines 295–302) unchanged.
  8. Add a unit test file per adapter under `packages/core/src/model/__tests__/`, mirroring the
     structure of the existing `openai-compatible.test.ts` (mock `fetch`, assert the translated
     request body and the translated `StreamChunk` sequence from a canned SSE response).
- **Acceptance criteria:** each new adapter has a passing unit test with mocked HTTP; setting
  `providerRef` to each of the five values and running a query (with mocked or real credentials)
  produces a coherent token stream via the correct adapter, confirmed by asserting on outbound
  request URLs/headers in tests (no live API keys required for this to be considered done, since
  live credentials are out of scope per 2.6).
- **Estimated effort:** L (5 adapters, each is its own translation layer); can be parallelized
  one-adapter-per-task since they don't depend on each other, only on the shared
  `ModelAdapter`/`StreamChunk` types which already exist and are stable.
- **Dependencies:** None blocking; can proceed independently of Section 1 fixes. Loosely related
  to 1.2/1.9 (both touch `ModelRouter`/pipeline event emission) — if scheduled concurrently,
  land 1.2/1.9 first since this item's step 7 edits the same `ModelRouter.run()` block that 1.2
  moves `stream_start` emission into (see 1.2 step 2), to avoid a merge conflict on the same
  ~20-line region of `stages.ts`.

### 2.5 — CLI (`apps/cli`) is an empty scaffold

- **Severity:** Low
- **Files:** `apps/cli/src/index.ts` (40 lines, re-read in full this session — a `Set` of 9
  known command strings; any match just logs `"smriti <cmd> is scaffolded. API-backed
  implementation is pending."` and exits 0; unknown commands print an error + help and exit 1);
  `apps/cli/package.json` (declares a `smriti` bin pointing at `dist/index.js`, has
  build/typecheck/lint/start scripts but `"test": "echo \"No tests yet\""`); `TODO.md` (already
  explicitly notes the CLI is "Deferred for future implementation").
- **Root cause:** Intentional deferral, already tracked accurately in `TODO.md` — this is not a
  hidden gap, just a scoped-out item worth planning for a future pass since AGENT.md §16
  milestone 15 lists it ("CLI scaffold — auth + query commands working against live API").
- **Concrete fix approach (when picked up):**
  1. Implement `smriti auth login` first: prompt for/accept an API key or open a device-code-style
     flow against `POST /api/auth/session`, persist the resulting internal session token to
     `~/.config/smriti/credentials.json` (0600 permissions).
  2. Implement `smriti query "<text>"`: read the persisted token, POST to
     `/api/agent/query` on the configured API base URL (add a `smriti config` command to set/get
     the base URL, persisted alongside credentials), stream SSE tokens to stdout as they arrive
     (mirrors the same event-handling logic already written for the web UI in `page.tsx`).
  3. Implement `memory list`, `memory search`, `skills list`, `skills add`, `logs` as thin
     wrappers around the corresponding already-implemented API endpoints, formatting JSON
     responses as readable tables (e.g. via a lightweight table-printing helper, no new heavy
     dependency needed).
  4. Add a minimal test suite using Node's built-in `node:test` or `vitest` (matching the rest of
     the monorepo's test runner) that mocks `fetch` and asserts each command's request
     shape/output formatting.
- **Acceptance criteria:** `smriti auth login` + `smriti query "..."` works end-to-end against a
  locally running API instance; the previously-empty `"test": "echo \"No tests yet\""` script is
  replaced with a real (passing) test command.
- **Estimated effort:** M
- **Dependencies:** Depends on 1.1 conceptually (same "how does a client reach the API" question,
  just from a CLI instead of browser context) but is otherwise independent; lowest priority per
  BUGS-REPORT.md §4 and this plan's own recommended order (Section "Recommended execution order"
  below) — pick up only after all Section 1 items and the higher-value Section 2 items (2.1, 2.2)
  are complete.

### 2.6 — Qdrant and Upstash integrations are unit-tested only, never exercised live

- **Severity:** Low
- **Files:** `packages/memory/src/` (`QdrantMemoryClient`, verified only by
  `packages/memory/src/__tests__/qdrant.test.ts` — re-confirmed this test mocks the Qdrant HTTP
  client rather than hitting a real instance); `packages/cache/src/` (`UpstashCache`, verified by
  `keys.test.ts` and `upstash.test.ts`, same live-vs-mocked gap). Live credentials for both
  (`QDRANT_URL`/`QDRANT_API_KEY` via the "SmritiAI (qdrant)" integration, and
  `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` via the "SmritiAI Test (upstash)"
  integration) are configured as environment variables on machines running this session, per the
  account's integration installations list — **this closes the original gap noted in
  BUGS-REPORT.md §2.6** ("no `QDRANT_URL`/Upstash credentials were available"), so a future
  coding agent picking up this item should have what it needs to do a real live round-trip
  where BUGS-REPORT.md's author did not.
- **Root cause:** The mock/dev-fallback pipeline path used for local development and the
  original audit never exercises either integration for real, so a live-wiring regression
  (wrong URL format, auth header mismatch, network/firewall issue, API version drift) would not
  be caught by the existing unit tests alone.
- **Concrete fix approach:**
  1. Add an opt-in **live integration test** (not run in the default `pnpm test`/CI suite, to
     avoid requiring live credentials in CI) — e.g. `packages/memory/src/__tests__/qdrant.live.test.ts`
     and `packages/cache/src/__tests__/upstash.live.test.ts`, each gated by
     `describe.skipIf(!process.env.QDRANT_URL)`/`describe.skipIf(!process.env.UPSTASH_REDIS_REST_URL)`
     so they no-op cleanly when credentials are absent and run for real when present.
  2. `qdrant.live.test.ts`: create a real collection (or use an existing one, if the account's
     Qdrant project already has one from the deployed app), upsert a small number of test
     vectors, run a real similarity search, assert results and importance-score ordering match
     expectations, then clean up (delete the test points) so the test is idempotent/repeatable.
  3. `upstash.live.test.ts`: exercise a real `set`/`get`/`del` round-trip through `UpstashCache`
     against the live REST endpoint, verifying the rate-limiting logic in
     `packages/api/src/index.ts` (which uses `UpstashCache` — grep confirms usage there) behaves
     correctly against real Redis semantics (TTL expiry, atomic increment for rate-limit
     counters), not just the mocked behavior asserted today.
  4. Document in `README.md`/`.env.example` comments that these `*.live.test.ts` files require
     real credentials and are intentionally excluded from the default test run.
- **Acceptance criteria:** running the live tests with the account's configured credentials
  passes and exercises a real network round-trip to both Qdrant and Upstash; running the default
  `pnpm test` (no special env) still passes with the live tests skipped, not failed.
- **Estimated effort:** S–M
- **Dependencies:** None. Can be picked up any time credentials are available (they now are, per
  the integration installations note above).

### 2.7 — "CI Deploy Pipeline" workflow doesn't deploy anything

- Covered by **3.4** below (duplicate/confusingly-named CI workflows) — see that item for the
  concrete fix approach; kept as a cross-reference here only to preserve BUGS-REPORT.md's
  numbering.

---

## Section 3 — Upgrades / improvements

### 3.1 — Outdated dependencies

- **Severity:** Low (informational upgrade item, not a bug)
- **Files:** root `package.json` (`devDependencies.typescript: "^5.8.3"`,
  `devDependencies.vitest: "^3.1.1"`, `devDependencies.drizzle-kit: "^0.31.1"`); every workspace
  package's `package.json` pins the same `"vitest": "^3.1.1"` range (re-confirmed via
  `grep -rn '"typescript"\|"vitest"'` across all `package.json` files this session).
- **Re-verification note:** BUGS-REPORT.md's table (from its `pnpm outdated` run) reported
  `typescript 5.9.3 → 7.0.2` and `vitest 3.2.6 → 4.1.11`. This session independently confirmed
  the **currently-installed** versions via `node_modules/.pnpm/` (`typescript@5.9.3`,
  `vitest@3.2.6_...`, both satisfy the `^5.8.3`/`^3.1.1` ranges declared in `package.json`, so
  `pnpm install` is not drifting outside its declared ranges) but did **not** re-run
  `pnpm outdated` in this session (avoided per this task's instruction not to run any install/
  network command that could touch the lockfile or hit a registry). Treat the "Latest" column
  values as BUGS-REPORT.md's snapshot, not re-verified fresh — a coding agent picking this item
  up should re-run `pnpm outdated` themselves before deciding exact target versions, since dates
  may have moved on by the time this plan is executed.
- **Concrete fix approach:**
  1. Treat TypeScript and Vitest major bumps as **separate, dedicated PRs**, not bundled with any
     other fix in this plan — both are workspace-wide devDependency bumps that can silently change
     type-checking strictness (TypeScript) or test runner semantics/config schema (Vitest) across
     all 11 packages at once, so isolating the blast radius matters.
  2. For the TypeScript bump: read the release notes for every major version between the current
     minor (5.8/5.9 line) and the target before upgrading (BUGS-REPORT.md flagged "TS 7's
     native-port compiler changes especially" — TypeScript's native/Go-based compiler port has
     historically been discussed under a "TypeScript 7" umbrella with different CLI flag and
     performance characteristics than the 5.x line; confirm current status before assuming
     drop-in compatibility). After bumping, run `pnpm -r typecheck` across the whole workspace and
     fix any newly-surfaced strictness errors before merging.
  3. For the Vitest bump: check Vitest 4's migration guide for config-schema changes (e.g. any
     changes to `vi.mock`/`describe.skipIf` behavior referenced elsewhere in this plan, such as
     2.6's live-test gating) and re-run every package's existing test script after upgrading.
  4. `drizzle-kit` (`^0.31.1`) was not flagged as outdated in BUGS-REPORT.md's table but is worth
     a quick independent `pnpm outdated` check at the same time as this item, since it's the third
     workspace-wide devDependency and drizzle-kit ships frequent minor releases.
- **Acceptance criteria:** `pnpm -r typecheck`, `pnpm -r build`, and `pnpm -r test` all pass
  after each bump, done as two separate commits/PRs (TypeScript, then Vitest) so a regression in
  one is easy to isolate and revert independently.
- **Estimated effort:** M per bump (S to change the version, M to fix whatever it surfaces)
- **Dependencies:** None blocking other items, but do this **last** relative to everything else
  in this plan — bumping the type-checker or test runner while other structural changes (1.4's
  package split, 2.1's six new pages, 2.4's five new adapters) are landing makes it hard to tell
  which change caused a given regression.

### 3.2 — ESLint config gap is also a code-quality gap (beyond bug 1.5)

- **Severity:** Low (improvement layered on top of bug 1.5's fix)
- **Files:** same as bug **1.5** (`apps/web/eslint.config.mjs` to be created; no existing
  `.eslintrc*`/`eslint.config.*` anywhere in the repo, re-confirmed this session).
- **Root cause:** Fixing 1.5 only makes `next lint` runnable; it doesn't by itself guarantee
  useful rule coverage unless the flat config actually extends `next/core-web-vitals` (which
  bundles `eslint-plugin-react-hooks` and JSX accessibility checks). Called out separately here
  because it's easy to satisfy 1.5's acceptance criteria ("`pnpm lint` exits 0") with a
  near-empty config that doesn't actually enforce anything.
- **Concrete fix approach:** When implementing 1.5, explicitly verify the flat config includes
  `next/core-web-vitals` and `next/typescript` (not just a bare `js.configs.recommended`), then
  as a smoke test temporarily introduce a known violation (e.g. a `useEffect` with a missing
  dependency) and confirm `pnpm lint` reports it before reverting the deliberate violation — this
  proves the rule set is actually active, not just present in the config file.
- **Acceptance criteria:** `pnpm lint` fails on a deliberately-introduced `react-hooks/
  exhaustive-deps` violation (proving the plugin is active), then passes again once reverted.
- **Estimated effort:** S (incremental on top of 1.5)
- **Dependencies:** Implement together with **1.5** — this is a verification step for 1.5's
  acceptance criteria, not a separate change.

### 3.3 — Accessibility / SEO of the shipped page

- **Severity:** Low
- **Files:** `apps/web/app/page.tsx` (icon-only buttons for Settings/Copy/Regenerate already
  carry `aria-label`s — re-confirmed by reading the file, this is already good practice, not a
  gap); `apps/web/app/layout.tsx` (7 lines total, re-read in full — `metadata` only sets `title`
  and `description`; no `openGraph`, no `twitter`, no `viewport`/`themeColor`).
- **Root cause:** Minimal metadata was sufficient for a single-page prototype but will look
  incomplete once the app has multiple real routes (per 2.1) worth sharing/bookmarking
  individually.
- **Concrete fix approach:**
  1. Extend `apps/web/app/layout.tsx`'s `metadata` export with `openGraph: { title, description,
     type: "website" }`, a matching `twitter: { card: "summary", title, description }` block, and
     a `viewport`/`themeColor` entry matching the app's visual theme color (read from
     `apps/web/app/styles.css`'s existing color variables rather than inventing a new one).
  2. Once 2.1's routes exist, give each page its own `export const metadata` (Next.js supports
     per-route metadata that merges with the root layout's) with a route-specific `title` (e.g.
     `"Settings — SmritiAI"`) rather than leaving every page with the same generic title.
  3. Run an automated accessibility pass (e.g. axe-core via a Playwright/Vitest browser test, or
     even a one-off manual Lighthouse run) once the new pages from 2.1 exist, to catch anything
     beyond what's visible from reading the source (e.g. color contrast, focus order across the
     new nav shell).
- **Acceptance criteria:** `layout.tsx` metadata includes Open Graph + Twitter card fields and a
  theme color; each new route from 2.1 has a distinct page title; an axe-core (or equivalent)
  pass against the built pages reports no critical violations.
- **Estimated effort:** S for the metadata additions, M if a full accessibility audit pass is
  included once 2.1's pages exist.
- **Dependencies:** The per-route metadata and audit-pass portions depend on **2.1** (routes must
  exist first); the root layout metadata additions (step 1) have no dependency and can be done
  immediately.

### 3.4 — Duplicate/confusingly-named CI workflows

- **Severity:** Low
- **Files:** `.github/workflows/deploy.yml` (re-read in full — 24 lines, name "CI Deploy
  Pipeline", triggers on push/PR to `main`, steps: checkout → install pnpm 9.15.9 globally →
  setup Node 20 → `pnpm install --frozen-lockfile` → `pnpm build` → `pnpm typecheck` →
  `pnpm test` — **no deploy step of any kind**, confirmed by reading every line);
  `docs/ci/github-actions-ci.yml` (re-read in full — 26 lines, name "CI", same triggers, uses
  `corepack enable`/`corepack prepare pnpm@9.15.9` instead of a global npm install, Node
  `20.20.2` instead of floating `20`, steps: checkout → setup Node → enable corepack → prepare
  pnpm → install → typecheck → test — **no build step**, and it lives under `docs/ci/` so it is
  **not** picked up by GitHub Actions at all, confirmed since only files directly under
  `.github/workflows/` are executable workflows).
- **Root cause:** Two near-duplicate CI definitions exist with different names/scopes/toolchain
  setup approaches and no clear indication of which one is authoritative; `TODO.md`'s claim that
  "pushing active workflows needs a token with `workflow` scope" (implying no CI is currently
  active) is itself out of date since `deploy.yml` is demonstrably active already.
- **Concrete fix approach:**
  1. Decide `deploy.yml` is the one true active workflow (it's the one GitHub Actions actually
     runs) and rename it to accurately describe what it does today: `ci.yml` with `name: CI`
     (drop "Deploy" from the name until a real deploy step exists, to stop the name overpromising).
  2. Adopt `docs/ci/github-actions-ci.yml`'s more explicit `corepack prepare pnpm@9.15.9
     --activate` toolchain setup (matches the root `package.json`'s pinned
     `"packageManager": "pnpm@9.15.9"` more precisely than `deploy.yml`'s `npm install -g
     pnpm@9.15.9`, and pins the exact Node patch version `20.20.2` for full reproducibility)
     into the renamed workflow, merging the best parts of both rather than keeping two files.
  3. Delete `docs/ci/github-actions-ci.yml` once its useful bits (corepack setup) are merged in,
     so there is a single source of truth.
  4. If/when a real deploy step is added later (Cloudflare Workers via `wrangler deploy` for the
     API per `README.md` lines 16–28, and Cloudflare Pages for the web app — both already
     documented as the deployment target), add it as a separate job gated on the build/test job
     succeeding AND the trigger being a push to `main` (not a PR), and only then does a
     "CI Deploy Pipeline" name become accurate again. This is out of scope for this specific fix
     item — flagging as a natural follow-on, not part of this item's acceptance criteria.
  5. Update `TODO.md` to remove or correct the out-of-date "no active CI" claim, reflecting that
     CI has been active since commit `3776b57` ("ci: add github actions deploy workflow").
- **Acceptance criteria:** exactly one workflow file exists under `.github/workflows/`, its name
  accurately describes its current behavior (build+typecheck+test, no deploy), and `TODO.md` no
  longer contradicts the CI's actual active status.
- **Estimated effort:** S
- **Dependencies:** None. Fully parallelizable with everything else in this plan.

### 3.5 — Test coverage gaps

- **Severity:** Low-Medium (highest-value item in this section given surface area)
- **Files:** `apps/web/package.json`, `packages/api/package.json`, `packages/mcp/package.json`,
  `apps/cli/package.json` — all four currently have `"test": "echo \"No tests yet\""`
  (re-confirmed for `apps/cli` this session; `packages/api`/`packages/mcp`/`apps/web` were
  confirmed by the original audit and are consistent with the fact that no `__tests__` or
  `*.test.ts` files exist under any of `apps/web/`, `packages/api/src/`, or `packages/mcp/src/`
  per a repo-wide `find` for test files, which only surfaces results under `packages/core`,
  `packages/skills`, `packages/db`, `packages/auth`, `packages/memory`, `packages/cache`).
- **Root cause:** Test coverage was prioritized for the pipeline/domain packages first; the HTTP
  layer (`packages/api`, ~842 lines implementing the entire documented REST surface across 15+
  routes), the MCP server (`packages/mcp`, 264 lines), the web app, and the CLI have zero
  automated coverage.
- **Concrete fix approach (in descending priority order by surface area/risk):**
  1. **`packages/api`** (highest value): add `packages/api/src/__tests__/` covering at minimum:
     each route returns the documented status code for a valid request; auth-gated routes reject
     missing/invalid tokens (exercising `verifyIdentity()` from `packages/auth`); the rate-limit
     headers (`X-RateLimit-*`, set at `packages/api/src/index.ts` lines 367–369) appear and
     decrement correctly across repeated requests when `UpstashCache` is mocked; the new
     `isSafeMcpUrl` validation from fix **1.8** is exercised via `POST /api/tools/mcp` with both
     safe and unsafe URLs (this can share the same test file as 1.8's dedicated
     `mcp-url-safety.test.ts`, or reference it — avoid duplicating the same assertions in two
     places). Use Hono's built-in testing utilities (`app.request(...)`) rather than spinning up
     a real HTTP server, mocking `@smriti/db`/`@smriti/cache`/`@smriti/auth` similarly to the
     approach specified in fix 1.7.
  2. **`packages/mcp`**: add tests for the `query_agent` MCP tool registration and its
     invocation path through `SmritiPipeline`, mocking the pipeline itself so the MCP-protocol
     framing (via `@modelcontextprotocol/sdk`) is what's actually under test, not pipeline
     internals (which already have their own tests in `packages/core`).
  3. **`apps/web`**: once 2.1/2.2 land, add component/integration tests (e.g. via
     `@testing-library/react` + Vitest, or Playwright component tests) for the chat page's
     `submitQuery` error handling (fix 1.3), the SSE event handling loop, and at least one of the
     new pages from 2.1 (e.g. `/memory`'s list+delete flow) as a representative example other
     pages' tests can follow the same pattern for.
  4. **`apps/cli`**: covered by fix **2.5** step 4 above — no separate work needed here beyond
     what's already specified there.
- **Acceptance criteria:** each of `packages/api`, `packages/mcp`, `apps/web` has a real,
  passing, non-trivial (`"No tests yet"` placeholder removed) test script exercising at least
  the flows enumerated above; `pnpm -r test` at the workspace root picks up and runs all of them.
- **Estimated effort:** L overall (M per package if split into separate work items —
  `packages/api` alone is worth treating as its own task given its size).
- **Dependencies:** The `apps/web` portion depends on **2.1**/**2.2** (pages must exist before
  testing them) and should reuse the DB-mocking pattern from **1.7** and the MCP-URL-safety test
  from **1.8** rather than reinventing either. The `packages/api`/`packages/mcp` portions have no
  blocking dependency and can start immediately.

### 3.6 — Documentation drift

- **Severity:** Low
- **Files:** `TODO.md` (marks nearly every item `[x]` "done", including "Security audit against
  AGENT.md Section 14", while this plan's Section 1/2 findings — the SSRF gap in 1.8, the missing
  auth page in 2.2, the CI status discrepancy in 3.4 — show the codebase doesn't yet match that
  claim); `AGENT.md` (the source-of-truth spec, e.g. its §16 roadmap and §5.1 magic-link note,
  both referenced repeatedly throughout Section 2 above).
- **Root cause:** `TODO.md`'s own closing note already self-qualifies this ("the codebase
  currently matches the shape of AGENT.md, not the full behavior") — the drift is expected and
  acknowledged by the project itself, but the `[x]` checkboxes don't visually communicate that
  nuance to a reader skimming the file.
- **Concrete fix approach:**
  1. Change `TODO.md`'s checkbox convention to distinguish "shape exists" from "fully verified
     working" — e.g. `[x]` for fully verified, `[~]` (or a `(scaffold)`/`(shape only)` suffix) for
     items that exist structurally but aren't behavior-complete, keeping the existing closing
     caveat note but making it apply per-item instead of as one blanket disclaimer at the bottom.
  2. As each item in Sections 1–3 of this plan is actually implemented and verified by a future
     coding agent, that agent should flip the corresponding `TODO.md` line from `[~]`/scaffold to
     a genuine `[x]`, so `TODO.md` stays a living, trustworthy status document instead of
     drifting further.
  3. Add a short "See BUGS-REPORT.md / FIX-PLAN.md for known gaps" pointer near the top of
     `TODO.md` so future readers immediately know where the authoritative gap-tracking lives
     rather than trusting the checkboxes at face value.
- **Acceptance criteria:** `TODO.md`'s security-audit line and any other line describing a
  capability this plan identifies as incomplete no longer reads as unqualified `[x]` done; a
  pointer to this plan/BUGS-REPORT.md exists near the top of `TODO.md`.
- **Estimated effort:** S
- **Dependencies:** None structurally, but practically this should be treated as a living
  document updated incrementally as each fix item above actually lands, not a one-time edit done
  in isolation.

---

## Recommended execution order

BUGS-REPORT.md §4 already proposed a priority order (quick wins → medium → larger work). This
plan refines it with the specific shared-file and conceptual dependencies discovered during this
deep-dive, so a future coding agent (or several, in parallel) can sequence work without
rediscovering these constraints. Numbers in brackets are this plan's item IDs.

### Phase 0 — Prerequisite/unblocking (do first, unlocks manual end-to-end testing of everything else)

1. **[1.1]** Fix the frontend/backend API URL wiring. Nothing else in the frontend can be
   meaningfully tested end-to-end until the chat UI can actually reach the API.

### Phase 1 — Quick, isolated wins (any order, fully parallelizable, no shared files with each other)

2. **[1.5 + 3.2]** Add the ESLint flat config to `apps/web` (do these two together — 3.2 is a
   verification step on top of 1.5, not a separate change).
3. **[1.6]** Switch `packages/db` docs/scripts from `drizzle-kit push` to `generate`+`migrate`.
4. **[3.4]** Consolidate the two CI workflow files into one accurately-named workflow.
5. **[1.8]** Add the `isSafeMcpUrl` https+private-IP-denylist validation to
   `CreateMcpToolSchema` and to `ToolCallInterceptor` directly. Re-ranked as higher-urgency than
   BUGS-REPORT.md's original "defense-in-depth, not yet exploitable" framing suggested — this
   plan's re-verification found `ToolCallInterceptor.run()` **does** already perform a real
   `fetch()` against registered MCP URLs today, so this closes a real (if currently
   low-likelihood, since it requires a malicious/compromised MCP registration first) SSRF path,
   not a theoretical future one.

### Phase 2 — Pipeline correctness (must land together as one coordinated change; touches the same files)

6. **[1.2 + 1.9]** Fix the SSE pipeline's duplicate/hardcoded events (1.2) together with the
   `context.emittedEvents` bookkeeping bug (1.9) — these have no independent value split apart,
   as explained in both items' "Dependencies" fields above. This is the single most
   interdependent pair of items in the whole plan; implement and test as one PR.

### Phase 3 — Items that touch the same files as Phase 2, so land right after it to avoid rebase pain

7. **[1.7]** Mock the DB layer in `packages/core` pipeline unit tests (shares
   `pipeline.test.ts` with Phase 2's item 8 sub-step).
8. **[1.4]** Break the `core` ↔ `skills` cyclic workspace dependency (shares `stages.ts` with
   Phase 2's stage-emission moves — land after Phase 2 to avoid a merge conflict on the same
   regions of that file).

### Phase 4 — Frontend error handling and auth (build on Phase 0's working API connection)

9. **[1.3]** Surface fetch errors distinctly in the chat UI (depends on 1.1 already landing so
   there's a real error path to test against, e.g. temporarily stopping the API server).
10. **[2.2]** Build the Clerk-embedded `/auth` page + middleware gating.
11. **[2.3]** Add the magic-link scaffold stub (small, depends only on 2.2's `/auth` page
    existing).

### Phase 5 — The bulk of missing frontend surface (largest single body of work; parallelizable internally)

12. **[2.1]** Build the six remaining pages (`/settings`, `/memory`, `/skills`, `/tools`,
    `/logs`, plus the shared shell) — the shared shell is a hard prerequisite for the other five,
    which can then proceed in parallel across multiple coding agents/PRs.
13. **[3.3]** Add per-route metadata and an accessibility pass once 2.1's pages exist (the root
    layout metadata portion of 3.3 has no dependency and could be pulled forward into Phase 1 if
    preferred — noted as flexible).

### Phase 6 — Backend breadth (independent of frontend work, can run concurrently with Phase 4/5)

14. **[3.5]** Add test coverage for `packages/api` and `packages/mcp` (no dependency on the
    frontend phases; the `apps/web` portion of 3.5 does depend on Phase 5 and should be picked
    up alongside/after it instead).
15. **[2.4]** Implement the four remaining model adapters (Anthropic, Gemini, Deepseek, Ollama).
    Land after Phase 2 if scheduled close together, to avoid the `ModelRouter.run()` merge
    conflict noted in 2.4's "Dependencies" field.
16. **[2.6]** Exercise Qdrant/Upstash live integration tests now that credentials are available.

### Phase 7 — Lowest priority, pick up opportunistically

17. **[2.5]** Implement the CLI beyond its current scaffold.
18. **[3.6]** Tighten up `TODO.md`'s documentation-drift conventions — treat as an ongoing
    practice applied as each item above lands, not a single one-time task.

### Phase 8 — Do last, in isolation

19. **[3.1]** Bump TypeScript and Vitest (as two separate commits/PRs) only once everything else
    in this plan has landed, so any regression it surfaces is unambiguously attributable to the
    version bump rather than tangled up with concurrent structural changes elsewhere.

---

## Testing strategy

This section summarizes, in one place, how a future coding agent should verify each phase above
without needing to re-derive test approaches already specified per-item.

### Unit tests (fastest feedback loop; run on every change)

- **Pipeline (`packages/core`):** the rewritten `pipeline.test.ts` from Phase 2 is the anchor —
  assert the exact non-`token` event sequence, the `token` event count, and that `pipeline_end`
  reports non-zero `tokensOut`/`totalLatencyMs`. Mock `@smriti/db` per fix 1.7 so this suite
  never touches a real Postgres connection, and run it twice — once with a live Postgres
  reachable and once without — confirming byte-identical output and zero `console.error` noise
  (1.7's explicit acceptance criterion).
- **Model adapters (`packages/core/src/model`):** one test file per adapter (Phase 6, item 15),
  each mocking `fetch` and asserting the translated request shape and `StreamChunk` sequence.
  Never hit live provider APIs in this suite — that's what the live/manual smoke tests below are
  for.
- **API routes (`packages/api`):** Hono's `app.request(...)` in-process testing (Phase 6, item
  14), mocking `@smriti/db`/`@smriti/cache`/`@smriti/auth`. Cover the URL-safety validation from
  1.8 here (or reference its dedicated test file) and the rate-limit header behavior.
- **MCP URL safety (`packages/core/src/security/url-safety.ts` and its `packages/api` call
  site):** dedicated `mcp-url-safety.test.ts` per fix 1.8's acceptance criteria — reject
  non-https, reject the enumerated private/loopback/link-local ranges, accept a normal public
  https URL.
- **Skills cycle break (`packages/skill-types`, `packages/core`, `packages/skills`):** after fix
  1.4, run `pnpm --filter @smriti/skills build` **in isolation** (not just the root's sequenced
  `build` script) to prove the cycle is actually broken, plus a runtime curl smoke test (below)
  confirming `skills_resolved` still includes real skill IDs.

### Integration / live smoke tests (run before merging each phase, and again before any deploy)

- **Local end-to-end chat flow (validates Phase 0 + Phase 2):**
  ```bash
  pnpm --filter @smriti/api dev &   # starts on :8787 per packages/api/src/server.ts
  pnpm --filter @smriti/web dev &   # starts on :3100 (or Next.js default) per README
  curl -N -X POST http://localhost:8787/api/agent/query -d '{"message":"Hello Smriti"}'
  # then load the web UI in a browser and send a real chat message; confirm the network tab
  # shows a request to :8787 (not a same-origin 404) and the response streams token-by-token.
  ```
- **Auth flow (validates Phase 4, item 10):** sign in via the embedded Clerk widget on `/auth`,
  confirm redirect-free behavior, confirm the internal session token appears on subsequent
  `/api/*` calls (via browser dev tools network inspection), sign out, confirm the token is
  revoked (a subsequent authenticated call should fail without a fresh sign-in).
- **New pages (validates Phase 5):** for each of `/settings`, `/memory`, `/skills`, `/tools`,
  `/logs`, manually exercise at least one full read+mutate cycle (e.g. on `/memory`: list →
  search → delete one row → confirm it disappears from the list without a full reload).
- **Live Qdrant/Upstash (validates Phase 6, item 16):** run the opt-in `*.live.test.ts` suites
  from fix 2.6 with the account's configured credentials present; confirm they skip cleanly (not
  fail) when credentials are absent, by temporarily unsetting them and re-running.
- **CI (validates Phase 1, item 4):** push a throwaway branch/PR after consolidating the
  workflow files and confirm exactly one workflow run appears in the Actions tab, with the
  corrected name.

### Manual QA checklist (run once near the end, after Phase 5, before considering the plan "done")

- [ ] Sign in via `/auth`, land on `/` (chat), send a message, receive a real streamed response.
- [ ] Navigate to each of `/settings`, `/memory`, `/skills`, `/tools`, `/logs` via the shared
      nav shell; confirm each loads real (not empty-state) data assuming the backend has any
      existing data, or confirm a sensible empty state otherwise.
- [ ] Trigger a deliberate API failure (e.g. stop the API server mid-session) and confirm the
      chat UI shows a visually distinct error state (fix 1.3), not a silent hang or a
      normal-looking response bubble.
- [ ] Register an MCP tool with a disallowed URL (e.g. `https://169.254.169.254/`) via `/tools`
      and confirm it's rejected client-side (2.1 step 5) and server-side (1.8).
- [ ] Sign out and confirm `/` (or any authenticated route) redirects back to `/auth`.

---

## Risk / rollback notes

Flagging the items in this plan most likely to need careful review, staged rollout, or an easy
rollback path, beyond what's already noted per-item above.

- **[1.4] Breaking the `core`↔`skills` cycle is the riskiest single item in this plan.** Its own
  fix approach explicitly flags the final step (removing `"@smriti/skills": "workspace:^"` from
  `packages/core/package.json`) as needing verification, since pnpm's strict `node_modules`
  linking may require the declared dependency to exist for the dynamic `await import("@smriti/
  skills")` calls in `stages.ts` (lines 117, 186, 244) to resolve at runtime, even though nothing
  in `core`'s source statically imports from `skills`. **Rollback path:** if removing the
  dependency breaks runtime resolution, fall back to declaring it under `optionalDependencies`
  instead of removing it outright — this still breaks the *build-order* cycle (pnpm doesn't need
  to build an `optionalDependency` before its dependent) while keeping the package present in
  `node_modules` for the dynamic import to find. Land this fix behind its own PR, separate from
  any other Phase 3 item, so a revert is a single clean `git revert` if runtime resolution breaks
  in a way local testing didn't catch (e.g. a difference between local `pnpm install` linking and
  a clean-room CI install).
- **[1.2 + 1.9] The pipeline event rewrite touches the one piece of runtime behavior every other
  consumer (web UI, CLI once built, MCP server) depends on for live progress feedback.** Because
  this moves event emission from a single centralized `getStageEvent()` function into four
  separate stage classes (`MemoryRetriever`, `SkillResolver`, `TokenBudgetManager`, `ModelRouter`
  per the fix approach), there's real risk of a stage's `run()` returning before firing its event,
  or firing it twice if the removal of the old call site is incomplete. **Mitigation:** the
  rewritten `pipeline.test.ts` (Phase 2) must assert the exact event sequence, not just "some
  events fired," specifically to catch ordering/duplication regressions. **Rollback path:** since
  this is one coordinated PR per the execution order above, a single revert restores the old
  (duplicate-but-working) behavior if a regression surfaces after merge.
- **[3.1] TypeScript/Vitest major version bumps are explicitly sequenced last (Phase 8)** so any
  fallout is unambiguous. Even so, treat each as independently revertible — if the TypeScript
  bump surfaces a large volume of new strictness errors that isn't worth fixing immediately,
  it's acceptable to revert just that bump and leave Vitest's separately, since the two are
  intentionally split into separate commits/PRs per 3.1's fix approach.
- **[2.1] The six-page frontend build-out is the largest single item by line count/surface area
  and carries schedule risk more than technical risk.** If time-boxing is needed, the shared
  shell (step 1) plus `/settings` and `/memory` are the highest-value pages to land first (most
  directly useful for daily operation of the app); `/tools` and `/logs` are lower-traffic and can
  slip without blocking core usability.
- **[1.8] The `isSafeMcpUrl` literal-IP denylist is explicitly not DNS-rebinding-proof** (noted
  in the fix approach itself) — this is a deliberate, documented scope limit, not an oversight.
  Do not represent this fix as closing the SSRF risk entirely; it closes the cheap, obvious
  literal-IP registration-time vector. A more complete fix (e.g. re-resolving and re-checking the
  IP at actual fetch time in `ToolCallInterceptor`, immediately before the request, to catch
  rebinding) is out of scope for this plan and should be tracked as a explicit follow-on if the
  MCP tool-registration feature becomes more widely used.

---
