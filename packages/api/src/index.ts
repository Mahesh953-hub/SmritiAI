import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { SmritiPipeline, type PipelineEvent, type SmritiAgent } from "@smriti/core";

const requestIdHeader = "X-Request-Id";

const DEV_USER_ID = "00000000-0000-0000-0000-000000000001";
const DEV_AGENT_ID = "00000000-0000-0000-0000-000000000002";

export const app = new Hono();

app.use("*", async (context, next) => {
  const requestId = crypto.randomUUID();
  context.header(requestIdHeader, requestId);
  await next();
});

app.post("/api/agent/query", async (context) => {
  const body = await readQueryBody(context);

  if (!body.ok) {
    return context.json({ error: { code: "INVALID_REQUEST", message: body.message } }, 400);
  }

  return streamSSE(context, async (stream) => {
    const requestId = context.res.headers.get(requestIdHeader) ?? crypto.randomUUID();
    await new SmritiPipeline().run(
      {
        requestId,
        userId: DEV_USER_ID,
        message: body.message,
        agent: createDevAgent(),
        timestamp: new Date().toISOString()
      },
      async (event) => {
        await stream.writeSSE({
          event: event.event,
          data: JSON.stringify(event.data)
        });
      }
    );
  });
});

app.get("/api/agent/status", (context) => {
  return context.json({
    agent: "Smriti",
    status: "active",
    memory: "online",
    skills: ["skill:concise-responder"]
  });
});

app.patch("/api/agent/config", async (context) => {
  return context.json({ success: true });
});

app.get("/api/memory", async (context) => {
  try {
    const { db, memories } = await import("@smriti/db");
    const { eq } = await import("drizzle-orm");
    const records = await db.select().from(memories).where(eq(memories.userId, DEV_USER_ID));
    const decryptedRecords = [];
    const { decryptForUser, parseEncryptedPayload } = await import("@smriti/auth");
    const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";

    for (const record of records) {
      try {
        const plaintext = await decryptForUser({
          masterSecret,
          userId: DEV_USER_ID,
          payload: parseEncryptedPayload(record.encryptedPayload)
        });
        const payload = JSON.parse(plaintext) as { text?: string };
        decryptedRecords.push({
          id: record.id,
          type: record.type,
          skillTag: record.skillTag,
          importanceScore: record.importanceScore,
          createdAt: record.createdAt,
          content: payload.text ?? plaintext
        });
      } catch {
        decryptedRecords.push({
          id: record.id,
          type: record.type,
          skillTag: record.skillTag,
          importanceScore: record.importanceScore,
          createdAt: record.createdAt,
          content: "[decryption error]"
        });
      }
    }
    return context.json({ memories: decryptedRecords });
  } catch (err) {
    return context.json({ memories: [] });
  }
});

app.delete("/api/memory/:id", async (context) => {
  try {
    const id = context.req.param("id");
    const { db, memories } = await import("@smriti/db");
    const { eq, and } = await import("drizzle-orm");
    await db.delete(memories).where(and(eq(memories.id, id), eq(memories.userId, DEV_USER_ID)));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.get("/api/memory/search", async (context) => {
  return context.json({ matches: [] });
});

app.post("/api/memory/export", async (context) => {
  try {
    const { db, memories } = await import("@smriti/db");
    const { eq } = await import("drizzle-orm");
    const records = await db.select().from(memories).where(eq(memories.userId, DEV_USER_ID));
    return context.json({ memories: records });
  } catch (err) {
    return context.json({ memories: [] });
  }
});

app.get("/api/skills", async (context) => {
  const { builtInSkills } = await import("@smriti/skills");
  const allSkills = [...builtInSkills].map((s) => ({ ...s, author: "system" as const, enabled: true }));
  try {
    const { db, skills } = await import("@smriti/db");
    const { eq, or } = await import("drizzle-orm");
    const custom = await db.select().from(skills).where(
      or(
        eq(skills.author, "system"),
        eq(skills.ownerId, DEV_USER_ID)
      )
    );
    for (const c of custom) {
      if (!allSkills.some((s) => s.id === c.id)) {
        allSkills.push({
          id: c.id,
          name: c.name,
          version: c.version,
          description: c.description,
          triggerConditions: (c.schema as any).triggerConditions ?? [],
          contextInjection: (c.schema as any).contextInjection ?? {},
          tokenCost: c.tokenCost,
          memoryTags: (c.schema as any).memoryTags ?? [],
          toolDependencies: (c.schema as any).toolDependencies ?? [],
          conflictsWith: (c.schema as any).conflictsWith ?? [],
          author: c.author === "system" ? "system" : "user",
          enabled: true
        } as any);
      }
    }
  } catch {}
  return context.json({ skills: allSkills });
});

app.post("/api/skills", async (context) => {
  try {
    const body = await context.req.json();
    const { db, skills } = await import("@smriti/db");
    const skillId = `skill:${crypto.randomUUID()}`;
    await db.insert(skills).values({
      id: skillId,
      ownerId: DEV_USER_ID,
      name: body.name ?? "Custom Skill",
      version: body.version ?? "1.0.0",
      description: body.description ?? "",
      author: "user",
      schema: {
        triggerConditions: body.triggerConditions ?? [],
        contextInjection: body.contextInjection ?? {},
        memoryTags: body.memoryTags ?? [],
        toolDependencies: body.toolDependencies ?? [],
        conflictsWith: body.conflictsWith ?? []
      },
      tokenCost: body.tokenCost ?? 100,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    return context.json({ id: skillId, success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.patch("/api/skills/:id/toggle", async (context) => {
  try {
    const id = context.req.param("id");
    const body = await context.req.json();
    const enabled = body.enabled === true;
    
    const { db, skillBindings } = await import("@smriti/db");
    const { eq, and } = await import("drizzle-orm");
    const agentId = DEV_AGENT_ID;

    const existing = await db
      .select()
      .from(skillBindings)
      .where(and(eq(skillBindings.agentId, agentId), eq(skillBindings.skillId, id)));

    if (existing.length > 0) {
      await db
        .update(skillBindings)
        .set({ enabled, updatedAt: new Date() })
        .where(and(eq(skillBindings.agentId, agentId), eq(skillBindings.skillId, id)));
    } else {
      await db.insert(skillBindings).values({
        agentId,
        skillId: id,
        enabled,
        priority: 0,
        config: {},
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }

    return context.json({ success: true, enabled });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.delete("/api/skills/:id", async (context) => {
  try {
    const id = context.req.param("id");
    const { db, skills } = await import("@smriti/db");
    const { eq, and } = await import("drizzle-orm");
    await db.delete(skills).where(and(eq(skills.id, id), eq(skills.ownerId, DEV_USER_ID)));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.get("/api/tools", async (context) => {
  try {
    const { db, toolBindings } = await import("@smriti/db");
    const { eq } = await import("drizzle-orm");
    const records = await db.select().from(toolBindings).where(eq(toolBindings.agentId, DEV_AGENT_ID));
    return context.json({ tools: records });
  } catch {
    return context.json({ tools: [] });
  }
});

app.post("/api/tools/mcp", async (context) => {
  try {
    const body = await context.req.json();
    const { db, toolBindings } = await import("@smriti/db");
    
    const id = crypto.randomUUID();
    await db.insert(toolBindings).values({
      id,
      agentId: DEV_AGENT_ID,
      name: body.name ?? "Custom MCP",
      source: "mcp",
      enabled: true,
      capabilityManifest: { url: body.url ?? "" },
      createdAt: new Date(),
      updatedAt: new Date()
    });

    return context.json({ success: true, id, mcp: body });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.delete("/api/tools/mcp/:id", async (context) => {
  try {
    const id = context.req.param("id");
    const { db, toolBindings } = await import("@smriti/db");
    const { eq, and } = await import("drizzle-orm");
    await db.delete(toolBindings).where(and(eq(toolBindings.id, id), eq(toolBindings.agentId, DEV_AGENT_ID)));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.get("/api/logs", async (context) => {
  try {
    const { db, auditLogs } = await import("@smriti/db");
    const { eq } = await import("drizzle-orm");
    const records = await db.select().from(auditLogs).where(eq(auditLogs.userId, DEV_USER_ID));
    return context.json({ logs: records });
  } catch (err) {
    return context.json({ logs: [] });
  }
});

app.get("/api/logs/:requestId", async (context) => {
  try {
    const requestId = context.req.param("requestId");
    const { db, auditLogs } = await import("@smriti/db");
    const { eq, and } = await import("drizzle-orm");
    const records = await db.select().from(auditLogs).where(
      and(
        eq(auditLogs.requestId, requestId),
        eq(auditLogs.userId, DEV_USER_ID)
      )
    );
    return context.json({ log: records[0] ?? null });
  } catch (err) {
    return context.json({ log: null });
  }
});

app.get("/api/settings", async (context) => {
  try {
    const { db, agents, modelConfigs, memoryConfigs, tokenPolicies } = await import("@smriti/db");
    const { eq } = await import("drizzle-orm");
    const agentId = DEV_AGENT_ID;
    
    const agentList = await db.select().from(agents).where(eq(agents.id, agentId));
    if (agentList.length === 0) {
      return context.json({
        agentName: "Smriti",
        tier: "balanced",
        temperature: 0.2,
        memoryEnabled: true,
        hardLimit: 8192,
        compressionStrategy: "balanced"
      });
    }

    const agent = agentList[0]!;
    const modelList = await db.select().from(modelConfigs).where(eq(modelConfigs.agentId, agentId));
    const memoryList = await db.select().from(memoryConfigs).where(eq(memoryConfigs.agentId, agentId));
    const policyList = await db.select().from(tokenPolicies).where(eq(tokenPolicies.agentId, agentId));

    const model = modelList[0];
    const memory = memoryList[0];
    const policy = policyList[0];

    return context.json({
      agentName: agent.name,
      tier: model?.tier ?? "balanced",
      temperature: model?.temperature ?? 0.2,
      memoryEnabled: memory?.enabled ?? true,
      hardLimit: policy?.hardLimit ?? 8192,
      compressionStrategy: policy?.strategy ?? "balanced"
    });
  } catch {
    return context.json({
      agentName: "Smriti",
      tier: "balanced",
      temperature: 0.2,
      memoryEnabled: true,
      hardLimit: 8192,
      compressionStrategy: "balanced"
    });
  }
});

app.patch("/api/settings", async (context) => {
  try {
    const body = await context.req.json();
    const { db, agents, modelConfigs, memoryConfigs, tokenPolicies } = await import("@smriti/db");
    const { eq } = await import("drizzle-orm");
    const agentId = DEV_AGENT_ID;

    if (typeof body.agentName === "string" && body.agentName.trim().length > 0) {
      await db.update(agents)
        .set({ name: body.agentName, updatedAt: new Date() })
        .where(eq(agents.id, agentId));
    }

    if (body.tier !== undefined || body.temperature !== undefined) {
      const updateData: any = { updatedAt: new Date() };
      if (body.tier !== undefined) updateData.tier = body.tier;
      if (body.temperature !== undefined) updateData.temperature = body.temperature;
      
      await db.update(modelConfigs)
        .set(updateData)
        .where(eq(modelConfigs.agentId, agentId));
    }

    if (body.memoryEnabled !== undefined) {
      await db.update(memoryConfigs)
        .set({ enabled: body.memoryEnabled === true, updatedAt: new Date() })
        .where(eq(memoryConfigs.agentId, agentId));
    }

    if (body.hardLimit !== undefined || body.compressionStrategy !== undefined) {
      const updateData: any = { updatedAt: new Date() };
      if (body.hardLimit !== undefined) updateData.hardLimit = body.hardLimit;
      if (body.compressionStrategy !== undefined) updateData.strategy = body.compressionStrategy;

      await db.update(tokenPolicies)
        .set(updateData)
        .where(eq(tokenPolicies.agentId, agentId));
    }

    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.post("/api/auth/session", async (context) => {
  return context.json({ token: "dev-session-token", expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() });
});

app.delete("/api/auth/session", async (context) => {
  return context.json({ success: true });
});

type QueryBodyResult = { ok: true; message: string } | { ok: false; message: string };

async function readQueryBody(context: Context): Promise<QueryBodyResult> {
  let value: unknown;

  try {
    value = await context.req.json();
  } catch {
    return { ok: false, message: "Request body must be valid JSON." };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }

  const message = (value as { message?: unknown }).message;

  if (typeof message !== "string" || message.trim().length === 0) {
    return { ok: false, message: "Request body must include a non-empty message string." };
  }

  return { ok: true, message };
}

function createDevAgent(): SmritiAgent {
  return {
    id: DEV_AGENT_ID,
    ownerId: DEV_USER_ID,
    name: "Smriti",
    systemPrompt: "Respond as Smriti. Be concise, direct, and transparent about runtime state.",
    modelConfig: {
      tier: "balanced",
      providerRef: "dev-openai-compatible",
      temperature: 0.2,
      topP: 1,
      maxTokens: 1024
    },
    skills: [{ skillId: "skill:concise-responder", enabled: true, priority: 0, config: {} }],
    memoryConfig: {
      enabled: true,
      episodicTtlDays: 30,
      semanticTtlDays: null,
      skillTtlDays: null,
      autoMemoryThreshold: 0.4,
      incognitoByDefault: false
    },
    tokenPolicy: {
      hardLimit: 8192,
      responseReserve: 1024,
      memoryBudget: 1500,
      skillBudget: 1000,
      compressionThreshold: 0.85,
      strategy: "balanced"
    },
    toolBindings: [],
    visibility: "private",
    isUniversal: false
  };
}

function notImplemented(context: Context) {
  return context.json(
    {
      error: {
        code: "NOT_IMPLEMENTED",
        message: "This endpoint is scaffolded and intentionally returns 501 until its subsystem is implemented."
      }
    },
    501
  );
}
