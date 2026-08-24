# AGENT.md — SmritiAI Runtime Specification

> This document is the single source of truth for any coding agent working on SmritiAI.
> Read this entirely before writing a single line of code.
> Every decision made in this codebase must trace back to something written here.

---

## 0. What SmritiAI Is

SmritiAI is not a chatbot product. It is an **AI runtime** — an autonomous agent layer that sits between the user and any underlying language model (Claude, Gemini, GPT, Deepseek, or any OpenAI-compatible endpoint). It handles token flow, semantic memory, skill execution, tool calls, caching, and response shaping — all transparently, all under user control.

The underlying model is never exposed by name. Smriti is the agent. The model is the engine. The user never needs to know or care which engine is running.

SmritiAI does not race to add features. It races to give control back to the user — over things every other AI product deliberately hides.

---

## 1. Repository Structure

```
smriti/
├── AGENT.md                  ← you are here
├── apps/
│   ├── web/                  ← Next.js 14+ app (App Router)
│   └── cli/                  ← Node.js CLI (future release, scaffold now)
├── packages/
│   ├── core/                 ← Agent runtime, skill engine, token manager
│   ├── memory/               ← Semantic memory, vector ops, retrieval
│   ├── cache/                ← Prompt cache, response cache, embedding cache
│   ├── mcp/                  ← MCP server + client implementation
│   ├── api/                  ← Hono-based API layer (deployed on Edge)
│   ├── db/                   ← DB clients, schema, migrations
│   ├── auth/                 ← Auth logic, session handling, encryption
│   ├── skills/               ← Built-in skills + skill loader/validator
│   ├── skill-types/           ← Shared skill/agent type declarations (no runtime code)
│   └── ui/                   ← Shared component library (shadcn base)
├── infra/                    ← Docker, deployment configs
└── docs/                     ← Additional architecture docs
```

This is a monorepo. Use `pnpm workspaces`. Every package is independently deployable but tightly typed across the boundary via shared TypeScript interfaces defined in `packages/core/types/`.

---

## 2. Tech Stack Decisions (Non-Negotiable)

### Frontend
- **Framework:** Next.js 14+ with App Router
- **Language:** TypeScript (strict mode, no `any` allowed)
- **Styling:** Tailwind CSS + shadcn/ui as base component system
- **State:** Zustand for client state, React Query (TanStack) for server state
- **Realtime:** Server-Sent Events (SSE) for streaming agent output; WebSocket for live stats panel
- **Animation:** Framer Motion for agent status transitions

### Backend / API
- **Runtime:** Hono on Cloudflare Workers (edge) or Bun (self-hosted)
- **API style:** REST for CRUD, SSE for agent stream, tRPC for typed internal calls between packages
- **Auth layer:** Clerk (embedded, no redirect — see Section 5)
- **Encryption:** All user keys, model configs, and memory payloads encrypted at rest with AES-256-GCM. Keys derived per-user via HKDF. Never stored in plaintext anywhere.

### Database Stack (Two-Layer, Mandatory)
SmritiAI uses **two separate database systems** for two separate concerns. Never collapse them into one.

#### Layer 1 — Operational + Relational (PostgreSQL via Supabase or Neon)
Stores: users, agents, sessions, skill configs, settings, audit logs, tool call history.
Use Drizzle ORM. Schema-first. Migrations tracked in `packages/db/migrations/`.

#### Layer 2 — Vector + Semantic Memory (Qdrant or Pinecone, self-hostable)
Stores: embedded memory chunks, skill-tagged vectors, user context snapshots.
Never store raw text in the vector DB — only embeddings + metadata pointers back to Layer 1.
Embedding model: `text-embedding-3-small` (OpenAI) or `embed-multilingual-v3` (Cohere) — user-configurable.

#### Caching (Redis via Upstash)
Three separate Redis namespaces:
- `prompt_cache:` — exact prompt hash → response, TTL configurable per agent
- `embedding_cache:` — text hash → embedding vector, persistent
- `session_cache:` — active session context window snapshot, TTL = session lifetime

---

## 3. Agent Architecture — The Core Runtime

The agent named **Smriti** is not a persona. It is a runtime object instantiated per user session. Every query passes through a deterministic pipeline.

### 3.1 The Query Pipeline

Every user message MUST travel through this exact pipeline in order. No shortcuts.

```
User Input
    │
    ▼
[1] InputProcessor
    - Tokenize input (tiktoken or model-native tokenizer)
    - Classify intent (question / task / memory-op / skill-trigger / settings-op)
    - Tag with session metadata

    │
    ▼
[2] MemoryRetriever
    - Query vector DB with input embedding (top-k semantic matches)
    - Fetch relevant episodic memory chunks from Layer 1
    - Score + rank retrieved memories by relevance and recency
    - Inject into context window budget

    │
    ▼
[3] SkillResolver
    - Check if any registered skills are triggered by intent
    - Load skill definitions into context (not as examples — as structured schema)
    - Resolve skill dependencies and ordering

    │
    ▼
[4] TokenBudgetManager
    - Calculate total available tokens (model max - system prompt - skills - memory)
    - Allocate remaining budget to user message + expected response
    - If over budget: invoke ContextCompressor (see 3.4)
    - Emit token budget event to UI stats panel

    │
    ▼
[5] PromptAssembler
    - Assemble final prompt: system + memory + skills + tools + user message
    - Apply cache prefix if applicable (Anthropic prompt caching / KV cache headers)
    - Serialize to model-native format

    │
    ▼
[6] ModelRouter
    - Select model based on agent config (user-defined)
    - Apply request-level settings: temperature, top_p, max_tokens, stop sequences
    - Execute API call with retry logic (exponential backoff, max 3 retries)
    - Stream response via SSE to frontend

    │
    ▼
[7] ToolCallInterceptor (if model emits tool calls)
    - Parse tool call intent from stream
    - Validate against registered tools/MCP servers
    - Execute tool, capture result
    - Re-inject result into context and continue stream
    - Emit tool call event to UI (name, input, output, latency)

    │
    ▼
[8] ResponseProcessor
    - Detect response type (text / code / structured / action)
    - Apply post-processing if skill requires it
    - Format for UI rendering

    │
    ▼
[9] MemoryWriter
    - Extract memory-worthy fragments from this exchange
    - Embed and store to vector DB with metadata (timestamp, skill tag, importance score)
    - Update episodic log in Layer 1

    │
    ▼
[10] AuditLogger
    - Log full pipeline execution: token counts in/out, skills used, tools called,
      memory retrieved count, cache hits, latency per stage, model used (internal only)
    - This log is what populates the UI stats panel
```

Every stage is independently testable. Every stage emits typed events. If a stage fails, it emits a structured error (see Section 9) and the pipeline halts cleanly — it never silently degrades.

### 3.2 The Smriti Agent Object

```typescript
interface SmritiAgent {
  id: string                    // uuid, permanent
  ownerId: string               // user who controls this agent
  name: string                  // always "Smriti" by default, owner can rename
  systemPrompt: string          // encrypted at rest, owner-controlled
  modelConfig: ModelConfig      // which model, which keys — encrypted
  skills: SkillBinding[]        // ordered list of active skills
  memoryConfig: MemoryConfig    // what to remember, how long, what to forget
  tokenPolicy: TokenPolicy      // hard limits, compression triggers, budget strategy
  toolBindings: ToolBinding[]   // registered MCP servers + tools
  visibility: 'private' | 'shared'  // shared = other users can use, not edit
  isUniversal: boolean          // true = available to all users on the platform
}
```

The universal Smriti agent (isUniversal: true) is seeded at deployment. Only the platform owner (identified by a hardcoded `OWNER_USER_ID` env variable) can edit it. All other users get read access + their own instance derived from it.

### 3.3 Model Abstraction Layer

SmritiAI must never leak which model is running. The ModelRouter speaks to a unified adapter interface:

```typescript
interface ModelAdapter {
  complete(payload: NormalizedPayload): AsyncIterator<StreamChunk>
  tokenize(text: string): number
  maxContextWindow: number
  supportedFeatures: ('tools' | 'vision' | 'json_mode' | 'prompt_cache')[]
}
```

Adapters to implement:
- `AnthropicAdapter` (Claude 3.x, streaming, tool use, prompt caching)
- `OpenAIAdapter` (GPT-4o, o1, streaming, function calling)
- `GeminiAdapter` (Gemini 1.5 Pro/Flash, streaming, function calling)
- `DeepseekAdapter` (OpenAI-compatible endpoint, streaming)
- `OllamaAdapter` (local models, OpenAI-compatible)

The user selects "which engine to use" in settings — but in the UI it is labeled as a capability tier, never a model name. Example labels: "Fast", "Balanced", "Powerful", "Local". The mapping is internal.

### 3.4 Context Compression

When TokenBudgetManager detects the assembled context will exceed the budget, it triggers ContextCompressor:

1. **Summarize oldest episodic memory** — replace last N turns with a compressed summary, store original to Layer 1 with `archived: true`
2. **Prune low-relevance memories** — drop retrieved memories below relevance threshold
3. **Compress skill definitions** — use minified schema representations instead of full definitions
4. **Hard truncate** — only as last resort, always from the oldest context forward, never from the current user message

Never silently drop context. Emit a `context_compressed` event with what was dropped and why. Show it in the UI.

---

## 4. Memory System

Memory in SmritiAI is a first-class subsystem, not a side effect of chat history.

### 4.1 Memory Types

**Episodic Memory** — What happened in past conversations. Stored as chunks in vector DB, queryable by semantic similarity. Each chunk carries: `userId`, `agentId`, `timestamp`, `skillTag`, `importanceScore (0–1)`, `text`, `embedding`.

**Semantic Memory** — Derived facts and preferences extracted from episodes. "User prefers concise responses." "User is working on a React project called Smriti." These are explicitly extracted by the MemoryWriter stage and stored separately.

**Working Memory** — The current context window. Ephemeral. Stored in Redis session cache. Flushed on session end.

**Skill Memory** — Per-skill state that persists. Example: a coding skill that remembers the user's preferred language and style. Stored in Layer 1, scoped to `(userId, skillId)`.

### 4.2 Memory Management UI Controls

Users must be able to:
- View all stored memories (paginated, searchable)
- See which memories were used in the last query and their relevance scores
- Delete individual memories or bulk-delete by date range / skill tag
- Set memory TTL per category (e.g., episodic expires in 30 days, semantic never expires)
- Toggle memory writing off entirely for a session ("incognito mode")
- Export all memories as JSON

### 4.3 Memory Importance Scoring

When MemoryWriter processes an exchange, it scores importance:
- Direct user statement about preferences → 0.9
- Factual information user provided → 0.7
- Casual context → 0.4
- Off-topic or transient → 0.1 (do not store)

Importance score affects retrieval ranking and determines whether a memory survives compression events.

---

## 5. Auth System

### 5.1 Provider

Use **Clerk** as the auth provider. Embed Clerk's `<SignIn />` component directly in the auth page using Clerk's embedded mode — no redirects, no pop-ups, no leaving the page. The auth page is `/auth` and it is the only unauthenticated route.

Clerk handles: email/password, Google OAuth, GitHub OAuth. Magic link auth is planned for v2 (scaffold the interface now, leave implementation stubbed).

### 5.2 Session Architecture

On successful auth, Clerk issues a JWT. This JWT is passed to SmritiAI's API layer, which:
1. Verifies the JWT with Clerk's public key
2. Issues its own short-lived internal session token (15 min, refreshable)
3. The internal token is what all API calls use — Clerk token is never forwarded to model APIs

This means user identity is decoupled from model API calls. Even Anthropic/OpenAI cannot correlate a SmritiAI user to a specific API call.

### 5.3 Key Storage

User-provided API keys (for BYO model setup) are:
- Encrypted with AES-256-GCM before storage
- Encryption key is derived from `HKDF(masterSecret, userId)` — unique per user
- Stored in Layer 1 DB in encrypted column
- Never logged, never included in audit logs, never sent to frontend
- Decrypted in-memory only, at the moment of a model API call, then discarded

---

## 6. Skills System

Skills are the most architecturally complex part of SmritiAI. Read this section carefully.

### 6.1 What a Skill Is

A skill is a structured, versioned behavioral module that modifies how Smriti processes a query. It is NOT a prompt template. It is NOT a plugin. It is a typed schema that affects one or more pipeline stages.

```typescript
interface Skill {
  id: string
  name: string
  version: string
  description: string           // shown to user
  triggerConditions: TriggerCondition[]  // when does this skill activate?
  contextInjection: ContextInjection     // what does it add to the prompt assembly?
  tokenCost: number             // estimated token overhead, used by TokenBudgetManager
  memoryTags: string[]          // what memory tags does this skill read/write?
  toolDependencies: string[]    // which tools/MCP servers does this skill require?
  outputSchema?: JSONSchema     // if skill expects structured output
  postProcessor?: string        // function name in skill registry to run on output
  conflictsWith: string[]       // skill IDs that cannot be active simultaneously
  author: 'system' | string     // 'system' = built-in, string = user ID
}
```

### 6.2 Built-in Skills (ship with v1)

- `skill:concise-responder` — Shapes output to be minimal. "Hi" → "Hey." Not "Hi! How can I assist you today?" This is the default tone skill.
- `skill:code-assistant` — Activates on code-related queries. Injects language detection, prefers code blocks, tracks user's stack in skill memory.
- `skill:web-search` — Triggers on queries requiring current information. Integrates with search tool.
- `skill:memory-manager` — Explicit memory operations: "remember that...", "forget...", "what do you know about me"
- `skill:task-decomposer` — Breaks complex tasks into steps, tracks progress across turns
- `skill:document-analyst` — Activates when files are attached. Handles chunking strategy and citation.

### 6.3 Token Budget for Skills

Each active skill declares `tokenCost`. TokenBudgetManager sums all active skills' costs during budget allocation. If total skill cost exceeds 20% of available budget, the skill resolver must:
1. Deactivate lowest-priority skills first
2. Emit a `skill_deactivated` event with reason
3. Never silently fail

### 6.4 Adding Custom Skills

Users can add skills via the Settings page (Section 10). A custom skill is submitted as a JSON payload matching the Skill interface. The system:
1. Validates schema completeness
2. Estimates token cost via dry-run against a test prompt
3. Checks for conflicts with existing active skills
4. Stores to Layer 1 under `(userId, agentId)`
5. Makes it available immediately in the skill panel

Custom skills cannot override system skills. Custom skills run after system skills in the pipeline.

### 6.5 BYO MCP and Tools

Users can register external MCP servers. Registered servers are added to the tool bindings of the agent. Tool calls from those servers pass through the ToolCallInterceptor identically to built-in tools. The UI shows all tool calls regardless of source.

MCP registration requires:
- Server URL (or local socket path for CLI)
- Auth token (encrypted, same treatment as model API keys)
- Capability manifest (fetched automatically via MCP handshake)

---

## 7. Token Management

Token management in SmritiAI is not a display feature. It is a control system.

### 7.1 TokenPolicy

```typescript
interface TokenPolicy {
  hardLimit: number             // never exceed this, period
  responseReserve: number       // always reserve this many tokens for model output
  memoryBudget: number          // max tokens allocated to retrieved memories
  skillBudget: number           // max tokens allocated to skill context
  compressionThreshold: number  // % of limit at which compression triggers (e.g., 0.85)
  strategy: 'aggressive' | 'balanced' | 'conservative'
  // aggressive = compress early and hard
  // balanced = compress when needed, preserve recent context
  // conservative = compress only at hard limit, warn user
}
```

### 7.2 What Users See

The UI stats panel (Section 8.2) shows:
- Live token counter: prompt tokens / total limit (visual bar)
- Breakdown: system + skills + memory + user message + reserved
- Per-query delta: tokens in, tokens out, cache hit ratio
- Compression events: when they happened, what was dropped
- Projected sessions remaining on current API key balance (if user provides key)

### 7.3 Token Optimization Rules

1. Always check embedding cache before generating a new embedding
2. Always check prompt cache before sending repeated system prompt segments
3. Re-use the Anthropic prompt cache prefix for the system prompt across turns (saves ~90% of system prompt tokens on Claude)
4. Chunk large documents before sending — never send a full file in one prompt
5. Semantic memory retrieval uses top-k=5 by default — configurable, but enforce max=15

---

## 8. UI Architecture

### 8.1 Page Structure

```
/auth               → Auth page (Clerk embedded, no redirect)
/                   → Agent chat interface (main page, authenticated)
/settings           → Settings (see Section 10)
/memory             → Memory management view
/skills             → Skill browser and manager
/tools              → MCP and tool registry
/logs               → Audit log viewer (paginated, filterable)
```

No other top-level routes in v1. No marketing page, no landing page — this is a tool.

### 8.2 Agent Chat Interface — Layout

The main interface is not a simple chat window. It is an **agent-oriented terminal** — information-dense, intentional, and transparent.

**Layout (three-panel):**

```
┌──────────────────────────────────────────────────────────────┐
│  SMRITI  [agent status indicator] [model tier]  [settings]   │
├─────────────────────────┬────────────────────────────────────┤
│                         │                                    │
│   CONVERSATION PANEL    │        AGENT STATS PANEL          │
│   (left, 65% width)     │        (right, 35% width)         │
│                         │                                    │
│   Messages render here  │  ┌─ Token Budget ───────────────┐ │
│   in markdown           │  │  ████████░░░░ 6,241 / 8,192  │ │
│                         │  │  sys ██ mem ███ skill █ msg ░ │ │
│   Tool calls render     │  └──────────────────────────────┘ │
│   inline as expandable  │                                    │
│   cards showing:        │  ┌─ Active Skills ──────────────┐ │
│   - tool name           │  │  ● concise-responder         │ │
│   - input params        │  │  ● code-assistant            │ │
│   - output / error      │  │  ○ web-search (standby)      │ │
│   - latency             │  └──────────────────────────────┘ │
│                         │                                    │
│   Memory retrievals     │  ┌─ Memory ─────────────────────┐ │
│   shown as subtle tags  │  │  Retrieved: 3 chunks         │ │
│   above assistant msg   │  │  Written: 1 chunk            │ │
│                         │  │  [view what was retrieved]   │ │
│   Web search results    │  └──────────────────────────────┘ │
│   shown as collapsible  │                                    │
│   source cards          │  ┌─ Last Tool Calls ────────────┐ │
│                         │  │  web_search → 342ms          │ │
│                         │  │  read_file → 88ms            │ │
│                         │  └──────────────────────────────┘ │
│                         │                                    │
│                         │  ┌─ Pipeline Trace ─────────────┐ │
│                         │  │  [expandable, shows each     │ │
│                         │  │   stage + latency on hover]  │ │
│                         │  └──────────────────────────────┘ │
├─────────────────────────┴────────────────────────────────────┤
│  [input area — multiline, file attach, voice placeholder]    │
└──────────────────────────────────────────────────────────────┘
```

On mobile, stats panel collapses to a bottom sheet accessible via a toggle button.

### 8.3 Streaming Behavior

- Response streams token-by-token via SSE
- Tool calls interrupt the stream, render a tool call card, then stream resumes
- Memory retrieval tags appear before the message starts rendering (populated in the 200–400ms before stream begins)
- Token counter updates every 500ms during stream
- Pipeline trace populates after stream completes

### 8.4 Message Anatomy

Each assistant message in the UI has:
- Content (markdown rendered)
- Memory context tag (which memories influenced this response, clickable to view full memory)
- Skills active badge (which skills were active for this turn)
- Token cost (small, secondary text — tokens in / tokens out)
- Latency (total pipeline time, expandable to per-stage)
- Copy button, regenerate button, feedback buttons (thumbs up/down stored to audit log)

### 8.5 Empty State

The first-time experience should feel like booting a system, not opening a chat app. Show:
- Smriti agent status (online, model tier, memory status)
- A brief plain-English explanation of what's in the stats panel
- First prompt suggestion based on onboarding (what the user said they'd use this for, asked during first login)

---

## 9. Error Handling

Every error in SmritiAI must be:
1. **Typed** — belongs to a defined error class
2. **Staged** — knows which pipeline stage it came from
3. **User-visible** — shown in UI with plain-English explanation and suggested action
4. **Logged** — written to audit log with full context (never including sensitive data)
5. **Recoverable or gracefully terminal** — either retry logic kicks in, or the pipeline halts cleanly with a clear message

### 9.1 Error Classes

```typescript
type SmritiError =
  | { code: 'TOKEN_BUDGET_EXCEEDED'; stage: 'TokenBudgetManager'; fatal: false }
  | { code: 'MODEL_API_FAILURE'; stage: 'ModelRouter'; fatal: false; retryable: true }
  | { code: 'MODEL_RATE_LIMITED'; stage: 'ModelRouter'; fatal: false; retryable: true; retryAfter: number }
  | { code: 'TOOL_CALL_FAILED'; stage: 'ToolCallInterceptor'; fatal: false; toolName: string }
  | { code: 'MEMORY_WRITE_FAILED'; stage: 'MemoryWriter'; fatal: false }
  | { code: 'MEMORY_RETRIEVAL_FAILED'; stage: 'MemoryRetriever'; fatal: false }
  | { code: 'SKILL_CONFLICT'; stage: 'SkillResolver'; fatal: false; conflictingSkills: string[] }
  | { code: 'SKILL_TOKEN_OVERFLOW'; stage: 'TokenBudgetManager'; fatal: false; deactivated: string[] }
  | { code: 'VECTOR_DB_UNREACHABLE'; stage: 'MemoryRetriever'; fatal: false }
  | { code: 'CACHE_MISS_ACCEPTABLE'; stage: 'any'; fatal: false }  // not an error, logged only
  | { code: 'AUTH_INVALID'; stage: 'API'; fatal: true }
  | { code: 'KEY_DECRYPTION_FAILED'; stage: 'ModelRouter'; fatal: true }
  | { code: 'PIPELINE_CORRUPTED'; stage: 'any'; fatal: true }
```

### 9.2 Retry Policy

For retryable errors: exponential backoff starting at 500ms, max 3 attempts, then surface to user.
For non-fatal errors: pipeline continues with degraded mode (e.g., memory retrieval failed → continue without memory, show warning in stats panel).
For fatal errors: pipeline halts, clear error card shown in chat, user prompted to take action.

### 9.3 What Never Happens

- Silent failure (errors never swallowed without logging + UI notification)
- Partial memory writes (write atomically or not at all)
- Sending a request to a model API with a corrupted or incomplete payload
- Showing a raw stack trace to the user (all user-facing errors are plain English)
- Leaking model name, API key, or internal infrastructure details in error messages

---

## 10. Settings Page

Settings is a dedicated route at `/settings`. It is sub-categorized. Each category is a sidebar section.

### Categories and Contents

**General**
- Agent name (defaults to "Smriti", owner can change)
- Language / locale
- Default response style (tied to concise-responder skill toggle)
- Timezone

**Appearance**
- Theme: Light / Dark / System / Custom (custom allows hex color overrides for accent)
- Font size: Small / Medium / Large
- Stats panel: always visible / auto-hide / collapsed
- Message density: comfortable / compact
- Syntax highlighting theme for code blocks

**Model & Engine**
- Select engine tier (maps to model internally — never shows model name)
- BYO API keys (per provider, encrypted on save)
- Temperature, top_p, max_tokens overrides (with sensible defaults and warnings)
- Fallback engine (if primary fails, fall back to this)

**Memory**
- Memory enabled toggle (per session override available in chat too)
- Memory TTL per type (episodic, semantic, skill)
- Auto-memory threshold (importance score below which nothing is stored)
- Incognito mode default (start every session without memory read/write)
- Export all memories (JSON download)
- Delete all memories (with confirmation)

**Token Management**
- Token strategy: Aggressive / Balanced / Conservative
- Hard token limit (override per-agent default)
- Response reserve size
- Memory budget allocation
- Skill budget allocation
- Show token counter in chat: always / on hover / never

**Skills**
- Browse installed skills (built-in, non-removable)
- Toggle skills on/off
- Add custom skill (JSON upload or form)
- View skill token cost, conflict map
- Reorder active skills (drag to set priority)

**Tools & MCP**
- Register MCP server (URL, auth token)
- View capability manifest per registered server
- Toggle tools on/off globally or per-agent
- View tool call history (links to /logs filtered by tool)
- BYO tools: upload OpenAPI spec → auto-generate tool binding

**Privacy & Security**
- View active sessions, revoke sessions
- View what data is stored (links to /memory and /logs)
- Data export (all user data, GDPR-compliant)
- Account deletion (wipes all data, revokes all keys)
- API key audit (last used timestamp per key, never shows key value)

**Developer**
- SmritiAI API access (generate personal API token)
- Webhook endpoints (for third-party integrations)
- CLI setup instructions + auth token
- Pipeline debug mode (adds verbose trace to every query response)
- Raw audit log access (JSON export)

---

## 11. API Layer

### 11.1 Endpoints

All endpoints require the internal session token in `Authorization: Bearer <token>`.
All request/response bodies are JSON.
All responses include `X-Request-Id` for correlation with audit logs.

```
POST   /api/agent/query          → Start a query (returns SSE stream)
GET    /api/agent/status         → Current agent status
PATCH  /api/agent/config         → Update agent configuration

GET    /api/memory               → List memories (paginated)
DELETE /api/memory/:id           → Delete a memory
GET    /api/memory/search        → Semantic search over memories
POST   /api/memory/export        → Export all memories as JSON

GET    /api/skills               → List available skills
POST   /api/skills               → Add custom skill
PATCH  /api/skills/:id/toggle    → Enable/disable a skill
DELETE /api/skills/:id           → Delete custom skill

GET    /api/tools                → List registered tools/MCP servers
POST   /api/tools/mcp            → Register MCP server
DELETE /api/tools/mcp/:id        → Remove MCP server

GET    /api/logs                 → Audit logs (paginated, filterable)
GET    /api/logs/:requestId      → Full pipeline trace for one query

GET    /api/settings             → All user settings
PATCH  /api/settings             → Update settings (partial update allowed)

POST   /api/auth/session         → Exchange Clerk JWT for internal session token
DELETE /api/auth/session         → Revoke session
```

### 11.2 SSE Stream Format

The agent query endpoint returns an SSE stream with typed events:

```
event: pipeline_start
data: { "requestId": "...", "timestamp": "..." }

event: memory_retrieved
data: { "count": 3, "chunks": [{ "id": "...", "relevance": 0.87, "preview": "..." }] }

event: skills_resolved
data: { "active": ["concise-responder", "code-assistant"], "deactivated": [] }

event: token_budget
data: { "total": 8192, "system": 412, "memory": 890, "skills": 340, "message": 48, "reserved": 1024 }

event: stream_start
data: {}

event: token
data: { "text": "Hey" }

event: tool_call_start
data: { "toolName": "web_search", "input": { "query": "..." } }

event: tool_call_end
data: { "toolName": "web_search", "output": {...}, "latencyMs": 342 }

event: memory_written
data: { "count": 1, "importanceScore": 0.72 }

event: pipeline_end
data: { "tokensIn": 1690, "tokensOut": 41, "totalLatencyMs": 1204, "cacheHit": true }

event: error
data: { "code": "TOOL_CALL_FAILED", "toolName": "...", "message": "Plain English error" }
```

The frontend subscribes to this stream and updates the stats panel reactively. Every event type has a corresponding Zustand action.

### 11.3 MCP Server

SmritiAI exposes its own MCP server so external tools and the CLI can interact with the agent runtime programmatically. The MCP server is mounted at `/mcp` and implements the full MCP protocol spec.

Exposed capabilities via MCP:
- `query_agent` — send a query, receive streamed response
- `get_memory` — retrieve memories by semantic search
- `write_memory` — explicitly write a memory
- `list_skills` — get active skills
- `get_token_budget` — get current budget state

MCP auth uses the same internal session token as the REST API.

---

## 12. CLI (Scaffold in v1, Full in v2)

The CLI lives at `apps/cli/`. It is a Node.js binary (`smriti` command).

In v1, scaffold the following commands but stub their implementations:

```bash
smriti auth login          # Opens browser for Clerk auth, stores session token locally
smriti auth logout         # Revokes session token
smriti query "..."         # Send a query, stream response to stdout
smriti memory list         # List recent memories
smriti memory search "..."  # Semantic search
smriti skills list         # List active skills
smriti skills add ./skill.json  # Add custom skill from file
smriti logs                # View recent audit log
smriti config              # Open settings in terminal UI (TUI with Ink)
```

The CLI communicates exclusively through the SmritiAI API and MCP layer — it has no direct DB or model access. This is non-negotiable.

---

## 13. What "Smriti Responds Well" Means

The quality of Smriti's response is not a model quality problem. It is a skills + system prompt problem. A response to "Hi" should be "Hey." — not "Hello! I'm Smriti, your AI assistant. How can I help you today?"

This behavior is enforced by:
1. The `concise-responder` skill being active by default
2. The system prompt (set by the owner) explicitly prohibiting filler, hedging, and corporate AI-speak
3. The token budget forcing efficient output (when output tokens are limited, models self-select brevity)
4. Tone memory — if a user writes casually, memory stores this, and future responses match it

The owner-set system prompt is the single most powerful lever. It should be treated as sacred configuration, not a placeholder. Write it to sound like a person, not a product.

---

## 14. Security Requirements (Non-Negotiable)

- All user data encrypted at rest (AES-256-GCM)
- All API traffic over TLS 1.3 minimum
- API keys never logged, never in responses, never in error messages
- Session tokens are short-lived (15 min) with silent refresh
- Audit logs never contain: API keys, raw memory content, model names, user PII beyond userId
- Rate limiting on all API endpoints (per-user, per-endpoint, Redis-backed)
- Input validation on every API endpoint (Zod schemas, reject unknown fields)
- SQL injection protection via ORM parameterization (never raw queries)
- CSRF protection on all mutating endpoints
- Content-Security-Policy headers on all web responses
- No third-party analytics scripts (no GA, no Mixpanel, no telemetry without explicit opt-in)

---

## 15. What Coding Agents Must Not Do

- Do not add a feature not described in this document without asking first
- Do not expose the underlying model name anywhere in the UI, logs, or API responses
- Do not collapse the two DB layers into one
- Do not skip the pipeline stages — every query must pass through all 10 stages
- Do not store API keys in plaintext anywhere, including logs, env dumps, or error messages
- Do not use `localStorage` or `sessionStorage` for anything sensitive
- Do not write a silent catch block — all errors must be handled or re-thrown
- Do not ship a feature with a loading state that has no error state
- Do not add third-party tracking scripts
- Do not build the CLI with direct DB access — it must go through the API layer
- Do not let any model adapter return the model's own name in a user-visible field

---

## 16. First Build Order

When starting implementation, follow this order:

1. Monorepo setup — pnpm workspaces, TypeScript config, shared types in `packages/core/types/`
2. DB schema — Layer 1 (Drizzle + Postgres), Layer 2 (Qdrant), Redis namespaces
3. Auth — Clerk embedded on `/auth`, session token exchange endpoint
4. API skeleton — all endpoints returning 501 stubs, SSE endpoint scaffolded
5. Pipeline skeleton — all 10 stages as no-op pass-throughs, events emitting correctly
6. Model adapters — start with one (OpenAI), get streaming + tool calls working end-to-end
7. Memory system — vector write, vector read, Redis working memory
8. Skills system — built-in skills, resolver, token cost tracking
9. UI — stats panel wired to SSE events, conversation panel rendering, tool call cards
10. Token management — budget allocation, compression, policy enforcement
11. Settings page — all categories, all controls wired to API
12. Remaining model adapters — Anthropic, Gemini, Deepseek, Ollama
13. Error handling — replace all 501 stubs with real error typed responses
14. MCP server — expose SmritiAI's own MCP endpoint
15. CLI scaffold — auth + query commands working against live API
16. Audit log viewer at `/logs`
17. Memory management view at `/memory`
18. Security audit — review every item in Section 14

---

*This document is version 1.0. It will evolve. Any change to this document must be deliberate and documented. Do not make architectural decisions that contradict this document — change the document first, then the code.*
