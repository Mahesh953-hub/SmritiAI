# SmritiAI - Platform Expansion Plan

This document outlines the architectural plan to add support for multiple model providers, custom/user-owned MCP servers, customized API base URLs, search providers, and dynamic provider logins.

---

## 1. Multiple Model Providers Support

Currently, SmritiAI supports an `OpenAICompatibleAdapter`. We will add native adapters for:
1. **Anthropic (Claude)**: Stream-compatible client formatting messages into System/User blocks.
2. **Google Gemini**: Support for gemini-2.0 schemas using streaming chunks.
3. **Deepseek**: Custom endpoint formatting utilizing reasoning tokens (`reasoning_content` parameter).
4. **Ollama**: Local host adapter (`http://localhost:11434`) for offline model execution.

### Implementation Blueprint
* Add classes under `packages/core/src/model/` extending the `ModelAdapter` interface:
  ```typescript
  export interface ModelAdapter {
    execute(request: CompletionRequest): Promise<CompletionResponse>;
    executeStream(request: CompletionRequest, onToken: (token: string) => Promise<void>): Promise<CompletionResponse>;
  }
  ```
* Wire `ModelRouter` to load the appropriate adapter class dynamically based on the configuration stored in `modelConfigs`.

---

## 2. OpenAI Custom `base_url` & Keys Configuration

Allow users to define custom/private endpoints for local deployments, proxies, or customized model services (e.g. OpenRouter, LocalAI, vLLM).

### Database Schema Expansion
* Extend the `model_configs` table to store:
  * `encryptedBaseUrl`: encrypted text representing the base URL endpoint.
  * `encryptedApiKey`: encrypted text of the user's provider key.

### Secure Encryption Routine
* All keys and base URLs are encrypted using `encryptForUser` and decrypted at runtime via `decryptForUser` in the API and Core controllers:
  ```typescript
  const plaintextKey = await decryptForUser({
    masterSecret: process.env.MASTER_SECRET,
    userId,
    payload: parseEncryptedPayload(modelConfig.encryptedApiKey)
  });
  ```

---

## 3. Bring Your Own MCP Server (BYO-MCP)

Allow users to register their own MCP server configurations (e.g. running over SSE HTTP transport or local subprocesses).

### Tool Bindings Schema
The database table `tool_bindings` maps tools to an agent:
```typescript
export const toolBindings = pgTable("tool_bindings", {
  id: uuid("id").primaryKey(),
  agentId: uuid("agent_id").notNull(),
  name: varchar("name").notNull(),
  source: toolSource("source").default("mcp"), // 'mcp' source
  enabled: boolean("enabled").default(true),
  capabilityManifest: jsonb("capability_manifest"), // { url: "https://your-mcp-server/sse" }
});
```

### Pipeline Integration
* During the **`ToolCallInterceptor`** stage:
  1. Read tool config schema from the database.
  2. If the tool is `source = "mcp"`, execute a POST JSON-RPC request to the registered `capabilityManifest.url`.
  3. Format the result and inject it back into the model's message history context.

---

## 4. Search Providers Integration (SearXNG, Brave, Google)

Introduce web search capabilities as built-in tools that the agent can invoke dynamically during the `MemoryRetriever` or execution stages.

### Registered Search Providers
1. **SearXNG**: Self-hosted private meta-search engine.
2. **Brave Search**: API endpoint for web and news search.
3. **Google Search**: Programmable Search Engine API.

### Integration Blueprint
* Add a built-in search tool schema in `packages/core/src/tools/search.ts`:
  ```typescript
  export const searchToolSchema = {
    name: "web_search",
    description: "Search the web in real-time for current events, documentation, and references.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" }
      },
      required: ["query"]
    }
  };
  ```
* Register this tool schema globally or activate it dynamically based on the active skills of the agent.
* When the agent triggers `web_search`, execute the API call and feed the top 3-5 results back as context.
