import type { PipelineContext, PipelineEvent, PipelineStageHandler, RetrievedMemoryPreview } from "../types/index.js";
import { OpenAICompatibleAdapter } from "../model/openai-compatible.js";
import { isSafeMcpUrl } from "../security/index.js";

abstract class PassThroughStage implements PipelineStageHandler {
  abstract readonly stage: string;

  async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    return context;
  }
}

export class InputProcessor extends PassThroughStage {
  readonly stage = "InputProcessor";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    return {
      ...context,
      intent: classifyIntent(context.message),
      inputTokens: estimateTokens(context.message)
    };
  }
}

export class MemoryRetriever extends PassThroughStage {
  readonly stage = "MemoryRetriever";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    if (!context.agent.memoryConfig.enabled) {
      return context;
    }

    const config = context.agent.modelConfig;
    const queryVector = await getQueryEmbedding(context.message, config);

    let retrievedMemories: RetrievedMemoryPreview[] = [];

    if (process.env.QDRANT_URL) {
      try {
        const { QdrantMemoryClient } = await import("@smriti/memory");
        const client = new QdrantMemoryClient({
          url: process.env.QDRANT_URL,
          collection: "smriti-memories",
          ...(process.env.QDRANT_API_KEY ? { apiKey: process.env.QDRANT_API_KEY } : {})
        });

        const matches = await client.search({
          userId: context.userId,
          agentId: context.agent.id,
          vector: queryVector,
          limit: 5,
          minScore: context.agent.memoryConfig.autoMemoryThreshold
        });

        if (matches.length > 0) {
          const { db, memories } = await import("@smriti/db");
          const { inArray } = await import("drizzle-orm");
          const memoryIds = matches.map((m) => m.memoryId);
          const dbRecords = await db.select().from(memories).where(inArray(memories.id, memoryIds));

          const { decryptForUser, parseEncryptedPayload } = await import("@smriti/auth");
          const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";

          for (const match of matches) {
            const dbRecord = dbRecords.find((r) => r.id === match.memoryId);
            if (dbRecord) {
              try {
                const decryptedPayloadText = await decryptForUser({
                  masterSecret,
                  userId: context.userId,
                  payload: parseEncryptedPayload(dbRecord.encryptedPayload)
                });
                const payload = JSON.parse(decryptedPayloadText) as { text?: string };
                retrievedMemories.push({
                  id: match.memoryId,
                  relevance: match.score,
                  preview: typeof payload.text === "string" ? payload.text : decryptedPayloadText
                });
              } catch (decErr) {
                console.error("Failed to decrypt memory record:", decErr);
              }
            }
          }
        }
      } catch (err) {
        console.error("Memory retrieval error:", err);
      }
    }

    await onEvent({
      event: "memory_retrieved",
      data: { count: retrievedMemories.length, chunks: retrievedMemories }
    });

    return {
      ...context,
      retrievedMemories
    };
  }
}

export class SkillResolver extends PassThroughStage {
  readonly stage = "SkillResolver";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    const { resolveSkills, builtInSkills } = await import("@smriti/skills");
    
    let allSkills = [...builtInSkills];
    try {
      const { db, skills: skillsTable } = await import("@smriti/db");
      const { eq, or } = await import("drizzle-orm");
      const customSkills = await db.select().from(skillsTable).where(
        or(
          eq(skillsTable.author, "system"),
          eq(skillsTable.ownerId, context.userId)
        )
      );
      for (const custom of customSkills) {
        if (!allSkills.some((s) => s.id === custom.id)) {
          allSkills.push({
            id: custom.id,
            name: custom.name,
            version: custom.version,
            description: custom.description,
            triggerConditions: (custom.schema as any).triggerConditions ?? [],
            contextInjection: (custom.schema as any).contextInjection ?? {},
            tokenCost: custom.tokenCost,
            memoryTags: (custom.schema as any).memoryTags ?? [],
            toolDependencies: (custom.schema as any).toolDependencies ?? [],
            conflictsWith: (custom.schema as any).conflictsWith ?? [],
            author: custom.author === "system" ? "system" : custom.ownerId ?? "unknown"
          });
        }
      }
    } catch {
      // Fallback to built-in skills if db queries fail
    }

    const resolution = resolveSkills({
      skills: allSkills,
      bindings: context.agent.skills,
      intent: context.intent,
      message: context.message,
      hasAttachedFiles: false,
      skillBudget: context.agent.tokenPolicy.skillBudget
    });

    const activeSkills = resolution.active.map((s: any) => s.id);
    const deactivatedSkills = resolution.deactivated.map((d: any) => d.skill.id);

    await onEvent({
      event: "skills_resolved",
      data: { active: activeSkills, deactivated: deactivatedSkills }
    });

    return {
      ...context,
      activeSkills,
      deactivatedSkills
    };
  }
}

export class TokenBudgetManager extends PassThroughStage {
  readonly stage = "TokenBudgetManager";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    const hardLimit = context.agent.tokenPolicy.hardLimit;
    const reserve = context.agent.tokenPolicy.responseReserve;
    const compressionThreshold = context.agent.tokenPolicy.compressionThreshold;

    const systemCost = estimateTokens(context.agent.systemPrompt);
    const messageCost = context.inputTokens;

    let skillsCost = 0;
    try {
      const { builtInSkills } = await import("@smriti/skills");
      for (const skillId of context.activeSkills) {
        const found = builtInSkills.find((s) => s.id === skillId);
        if (found) {
          skillsCost += found.tokenCost;
        }
      }
    } catch {
      skillsCost = context.activeSkills.length * 100;
    }

    let retrievedMemories = [...context.retrievedMemories];
    let memoryCost = retrievedMemories.reduce((sum, m) => sum + estimateTokens(m.preview), 0);

    let totalUsage = systemCost + messageCost + skillsCost + memoryCost + reserve;

    if (totalUsage > hardLimit * compressionThreshold) {
      retrievedMemories = retrievedMemories.filter((m) => m.relevance >= 0.5);
      memoryCost = retrievedMemories.reduce((sum, m) => sum + estimateTokens(m.preview), 0);
      totalUsage = systemCost + messageCost + skillsCost + memoryCost + reserve;

      if (totalUsage > hardLimit * compressionThreshold) {
        retrievedMemories = retrievedMemories.slice(0, 2);
        memoryCost = retrievedMemories.reduce((sum, m) => sum + estimateTokens(m.preview), 0);
      }
    }

    const tokenBudget = {
      total: hardLimit,
      system: systemCost,
      memory: memoryCost,
      skills: skillsCost,
      message: messageCost,
      reserved: reserve
    };

    await onEvent({ event: "token_budget", data: tokenBudget });

    return {
      ...context,
      retrievedMemories,
      tokenBudget
    };
  }
}

export class PromptAssembler extends PassThroughStage {
  readonly stage = "PromptAssembler";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    let systemPrompt = context.agent.systemPrompt;

    if (context.retrievedMemories.length > 0) {
      const memoryContext = context.retrievedMemories.map((m) => `- ${m.preview}`).join("\n");
      systemPrompt += `\n\nRelevant episodic memories/context:\n${memoryContext}`;
    }

    if (context.activeSkills.length > 0) {
      try {
        const { builtInSkills } = await import("@smriti/skills");
        const skillInstructions: string[] = [];
        for (const skillId of context.activeSkills) {
          const found = builtInSkills.find((s) => s.id === skillId);
          if (found) {
            skillInstructions.push(`- Skill: ${found.name}. Guideline: ${found.description}. Configuration: ${JSON.stringify(found.contextInjection)}`);
          }
        }
        if (skillInstructions.length > 0) {
          systemPrompt += `\n\nActive Skill guidelines to enforce during response generation:\n${skillInstructions.join("\n")}`;
        }
      } catch {
        // Fallback gracefully
      }
    }

    return {
      ...context,
      prompt: {
        requestId: context.requestId,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: context.message }
        ],
        settings: {
          temperature: context.agent.modelConfig.temperature,
          topP: context.agent.modelConfig.topP,
          maxTokens: context.agent.modelConfig.maxTokens
        },
        tools: []
      }
    };
  }
}

export class ModelRouter extends PassThroughStage {
  readonly stage = "ModelRouter";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    if (!context.prompt) {
      throw new Error("Prompt not assembled. PromptAssembler stage is required.");
    }

    await onEvent({ event: "stream_start", data: {} });

    const config = context.agent.modelConfig;
    let apiKey = process.env.OPENAI_API_KEY ?? "mock-key";
    let baseUrl = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
    let model = "gpt-4o-mini";

    if (process.env.NODE_ENV === "test" || config.providerRef === "dev" || config.providerRef === "dev-openai-compatible") {
      // Mock streaming for tests or local sandbox development
      const response = "Mock response.";
      for (const char of response.split("")) {
        await onEvent({ event: "token", data: { text: char } });
      }
      return {
        ...context,
        responseText: response
      };
    }

    try {
      const { db, modelConfigs } = await import("@smriti/db");
      const { eq } = await import("drizzle-orm");
      const records = await db.select().from(modelConfigs).where(eq(modelConfigs.agentId, context.agent.id));
      if (records.length > 0) {
        const record = records[0];
        if (record) {
          if (record.encryptedApiKeyRef) {
            const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";
            const { decryptForUser, parseEncryptedPayload } = await import("@smriti/auth");
            apiKey = await decryptForUser({
              masterSecret,
              userId: context.userId,
              payload: parseEncryptedPayload(record.encryptedApiKeyRef)
            });
          }
          if (record.encryptedProviderRef) {
            const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";
            const { decryptForUser, parseEncryptedPayload } = await import("@smriti/auth");
            baseUrl = await decryptForUser({
              masterSecret,
              userId: context.userId,
              payload: parseEncryptedPayload(record.encryptedProviderRef)
            });
          }
        }
      }
    } catch (err) {
      console.error("Failed to fetch model configs from database: ", err);
    }

    if (config.tier === "fast") {
      model = "gpt-4o-mini";
    } else if (config.tier === "balanced" || config.tier === "powerful") {
      model = "gpt-4o";
    } else if (config.tier === "local") {
      model = "llama3";
    }

    const adapter = new OpenAICompatibleAdapter({
      baseUrl,
      apiKey,
      model,
      maxContextWindow: 8192
    });

    let responseText = "";
    const iterator = adapter.complete(context.prompt);

    while (true) {
      const next = await iterator.next();
      if (next.done) {
        break;
      }
      const chunk = next.value;

      if (chunk.type === "token") {
        responseText += chunk.text ?? "";
        await onEvent({ event: "token", data: { text: chunk.text ?? "" } });
      } else if (chunk.type === "tool_call") {
        await onEvent({
          event: "tool_call_start",
          data: { toolName: chunk.name ?? "", input: chunk.input ?? {} }
        });
        if (!(context as any).toolCalls) {
          (context as any).toolCalls = [];
        }
        (context as any).toolCalls.push(chunk);
      }
    }

    return {
      ...context,
      responseText
    };
  }
}

export class ToolCallInterceptor extends PassThroughStage {
  readonly stage = "ToolCallInterceptor";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    const toolCalls = (context as any).toolCalls;
    if (!toolCalls || !Array.isArray(toolCalls) || toolCalls.length === 0) {
      return context;
    }

    const { db, toolBindings } = await import("@smriti/db");
    const { eq, and } = await import("drizzle-orm");

    const executedCalls = [];

    for (const call of toolCalls) {
      const startTime = Date.now();
      let result = "Tool execution completed.";
      
      try {
        const bindings = await db
          .select()
          .from(toolBindings)
          .where(and(eq(toolBindings.agentId, context.agent.id), eq(toolBindings.name, call.name)));
        
        if (bindings.length > 0 && bindings[0]?.source === "mcp") {
          const manifest = bindings[0].capabilityManifest as { url?: string };
          if (manifest.url) {
            if (!isSafeMcpUrl(manifest.url)) {
              throw new Error("MCP server URL is not a public HTTPS address.");
            }

            const response = await fetch(manifest.url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                jsonrpc: "2.0",
                method: `tools/${call.name}`,
                params: call.input ?? {},
                id: crypto.randomUUID()
              })
            });
            if (response.ok) {
              const resJson = await response.json();
              result = JSON.stringify(resJson.result ?? resJson);
            } else {
              result = `MCP server returned status ${response.status}`;
            }
          }
        }
      } catch (err) {
        result = `Tool execution error: ${String(err)}`;
      }

      const latencyMs = Date.now() - startTime;

      await onEvent({
        event: "tool_call_end",
        data: { toolName: call.name, output: result, latencyMs }
      });

      executedCalls.push({
        ...call,
        output: result,
        latencyMs
      });
    }

    (context as any).executedToolCalls = executedCalls;
    return context;
  }
}

export class ResponseProcessor extends PassThroughStage {
  readonly stage = "ResponseProcessor";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    const outputTokens = estimateTokens(context.responseText);

    return {
      ...context,
      tokenBudget: {
        ...context.tokenBudget,
        reserved: Math.max(0, context.tokenBudget.reserved - outputTokens)
      }
    };
  }
}

export class MemoryWriter extends PassThroughStage {
  readonly stage = "MemoryWriter";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    if (!context.agent.memoryConfig.enabled || context.responseText.length === 0) {
      return context;
    }

    const config = context.agent.modelConfig;
    const fragments = await extractMemoryText(context.message, context.responseText, config);
    let count = 0;
    let totalImportance = 0;

    try {
      const { db, memories: memoriesTable } = await import("@smriti/db");
      const { QdrantMemoryClient } = await import("@smriti/memory");
      const { encryptForUser, serializeEncryptedPayload } = await import("@smriti/auth");

      const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";

      for (const fragment of fragments) {
        if (fragment.importance >= context.agent.memoryConfig.autoMemoryThreshold) {
          const memoryId = crypto.randomUUID();
          const vector = await getQueryEmbedding(fragment.text, config);

          const encrypted = await encryptForUser({
            masterSecret,
            userId: context.userId,
            plaintext: JSON.stringify({ text: fragment.text })
          });

          await db.insert(memoriesTable).values({
            id: memoryId,
            userId: context.userId,
            agentId: context.agent.id,
            type: "episodic",
            importanceScore: fragment.importance,
            encryptedPayload: serializeEncryptedPayload(encrypted),
            vectorId: memoryId,
            archived: false,
            createdAt: new Date(),
            updatedAt: new Date()
          });

          if (process.env.QDRANT_URL) {
            const client = new QdrantMemoryClient({
              url: process.env.QDRANT_URL,
              collection: "smriti-memories",
              ...(process.env.QDRANT_API_KEY ? { apiKey: process.env.QDRANT_API_KEY } : {})
            });
            await client.upsert({
              userId: context.userId,
              agentId: context.agent.id,
              memoryId,
              type: "episodic",
              importanceScore: fragment.importance,
              createdAt: new Date().toISOString(),
              vector
            });
          }

          count++;
          totalImportance += fragment.importance;
        }
      }
    } catch (err) {
      console.error("MemoryWriter error:", err);
    }

    const avgImportance = count > 0 ? totalImportance / count : 0;
    await onEvent({
      event: "memory_written",
      data: { count, importanceScore: avgImportance }
    });

    return context;
  }
}

export class AuditLogger extends PassThroughStage {
  readonly stage = "AuditLogger";

  override async run(
    context: PipelineContext,
    onEvent: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    try {
      const { db, auditLogs } = await import("@smriti/db");
      await db.insert(auditLogs).values({
        id: crypto.randomUUID(),
        requestId: context.requestId,
        userId: context.userId,
        agentId: context.agent.id,
        severity: "info",
        stage: "AuditLogger",
        eventType: "pipeline_end",
        metadata: {
          activeSkills: context.activeSkills,
          retrievedMemoriesCount: context.retrievedMemories.length
        },
        latencyMs: 0,
        tokensIn: context.tokenBudget.system + context.tokenBudget.skills + context.tokenBudget.memory + context.tokenBudget.message,
        tokensOut: estimateTokens(context.responseText),
        createdAt: new Date()
      });
    } catch (err) {
      console.error("AuditLogger writing error:", err);
    }
    return context;
  }
}

export const defaultPipelineStages = [
  new InputProcessor(),
  new MemoryRetriever(),
  new SkillResolver(),
  new TokenBudgetManager(),
  new PromptAssembler(),
  new ModelRouter(),
  new ToolCallInterceptor(),
  new ResponseProcessor(),
  new MemoryWriter(),
  new AuditLogger()
] satisfies PipelineStageHandler[];

function classifyIntent(message: string): PipelineContext["intent"] {
  const normalized = message.trim().toLowerCase();

  if (normalized.startsWith("remember") || normalized.startsWith("forget")) {
    return "memory-op";
  }

  if (normalized.startsWith("set ") || normalized.startsWith("configure ")) {
    return "settings-op";
  }

  if (normalized.includes("build") || normalized.includes("fix") || normalized.includes("implement")) {
    return "task";
  }

  return "question";
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

async function getQueryEmbedding(text: string, config: any): Promise<number[]> {
  if (process.env.NODE_ENV === "test" || config.providerRef === "dev" || config.providerRef === "dev-openai-compatible") {
    return new Array(1536).fill(0.1);
  }
  try {
    const baseUrl = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
    const apiKey = process.env.OPENAI_API_KEY ?? "";
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        input: text,
        model: "text-embedding-3-small"
      })
    });
    if (res.ok) {
      const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      const embedding = data.data?.[0]?.embedding;
      if (Array.isArray(embedding)) {
        return embedding;
      }
    }
  } catch (err) {
    console.error("Failed to generate embedding: ", err);
  }
  return new Array(1536).fill(0.1);
}

async function extractMemoryText(message: string, response: string, config: any): Promise<Array<{ text: string; importance: number }>> {
  return [{ text: `User query: "${message}" -> Response: "${response}"`, importance: 0.7 }];
}
